import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS } from '../src/config.js';
import { selectAgents, makeContextPrompt } from '../src/guards.js';
import { claimInboundUpdate } from '../src/engine.js';
import { createOrLoadRound, listRoundAgents } from '../src/rounds.js';
import { deriveWebhookSecret } from '../src/telegram.js';
import { D1TestDatabase } from '../test-support/d1.js';

test('one ordinary message activates all four distinct providers', () => {
  assert.equal(AGENTS.length, 4);
  assert.deepEqual(AGENTS.map(agent => agent.name), ['أبو أحمد', 'أبو تحسين', 'أبو جانتي', 'أبو دياب']);
  assert.deepEqual(AGENTS.map(agent => agent.tokenKey), [
    'BOT_TOKEN_ABU_AHMAD',
    'BOT_TOKEN_ABU_TAHSEEN',
    'BOT_TOKEN_ABU_JANTI',
    'BOT_TOKEN_ABU_DIAB'
  ]);
  assert.deepEqual(new Set(AGENTS.map(agent => agent.provider)), new Set(['gemini', 'groq', 'cohere', 'cloudflare']));
  assert.deepEqual(AGENTS.map(agent => [agent.name, agent.provider]), [
    ['أبو أحمد', 'gemini'],
    ['أبو تحسين', 'groq'],
    ['أبو جانتي', 'cloudflare'],
    ['أبو دياب', 'cohere']
  ]);
  assert.equal(selectAgents('hello', 1).length, 4);
});

test('opening speaker rotates without dropping anyone', () => {
  assert.deepEqual([1, 2, 3, 4].map(n => selectAgents('test', n)[0].id), ['abu-ahmad', 'abu-tahseen', 'abu-janti', 'abu-diab']);
  assert.deepEqual(selectAgents('test', 2).map(agent => agent.id), ['abu-tahseen', 'abu-janti', 'abu-diab', 'abu-ahmad']);
});

test('later agent prompt includes earlier group conversation', () => {
  const prompt = makeContextPrompt({
    ownerText: 'شو رأيكن؟',
    recentMessages: [{ sender_kind: 'agent', display_name: 'أبو أحمد', content: 'خلينا نجرّب' }],
    memories: [],
    relevantMessages: [],
    roundIndex: 2,
    roundSize: 4
  });
  assert.match(prompt, /خلينا نجرّب/);
  assert.match(prompt, /ردّ.*فعلياً|ردّ عليه.*فعلياً/);
});

test('only one Telegram bot can claim the same owner message', async () => {
  const db = new D1TestDatabase();
  assert.equal(await claimInboundUpdate(db, { botId: 'abu-ahmad', updateId: 1, chatId: '-1001', messageId: 88 }), true);
  assert.equal(await claimInboundUpdate(db, { botId: 'abu-tahseen', updateId: 2, chatId: '-1001', messageId: 88 }), false);
  db.close();
});

test('round creation is idempotent and creates four durable agent runs', async () => {
  const db = new D1TestDatabase();
  const message = { chat: { id: -1001 }, message_id: 88 };
  const args = { message, ingressAgentId: 'abu-ahmad', ownerText: 'مرحبا' };
  const first = await createOrLoadRound(db, args);
  const second = await createOrLoadRound(db, args);
  assert.equal(first.id, second.id);
  assert.deepEqual((await listRoundAgents(db, first.id)).map(run => run.agent_id), ['abu-ahmad', 'abu-tahseen', 'abu-janti', 'abu-diab']);
  db.close();
});

test('webhook HMAC secret is stable per bot and isolated across bots', async () => {
  const master = 'a'.repeat(48);
  const ahmad = await deriveWebhookSecret(master, 'abu-ahmad');
  const tahseen = await deriveWebhookSecret(master, 'abu-tahseen');
  assert.match(ahmad, /^[a-f0-9]{64}$/);
  assert.notEqual(ahmad, tahseen);
});
