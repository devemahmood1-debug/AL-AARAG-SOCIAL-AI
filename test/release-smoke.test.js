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
  assert.deepEqual(new Set(AGENTS.map(agent => agent.provider)), new Set(['gemini', 'groq', 'cohere', 'cloudflare']));
  assert.equal(selectAgents('hello', 1).length, 4);
});

test('opening speaker rotates without dropping anyone', () => {
  assert.deepEqual([1, 2, 3, 4].map(n => selectAgents('test', n)[0].id), ['adam', 'joker', 'layan', 'raven']);
  assert.deepEqual(selectAgents('test', 2).map(agent => agent.id), ['joker', 'layan', 'raven', 'adam']);
});

test('later agent prompt includes earlier group conversation', () => {
  const prompt = makeContextPrompt({
    ownerText: 'شو رأيكن؟',
    recentMessages: [{ sender_kind: 'agent', display_name: 'آدم', content: 'خلينا نجرّب' }],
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
  assert.equal(await claimInboundUpdate(db, { botId: 'adam', updateId: 1, chatId: '-1001', messageId: 88 }), true);
  assert.equal(await claimInboundUpdate(db, { botId: 'joker', updateId: 2, chatId: '-1001', messageId: 88 }), false);
  db.close();
});

test('round creation is idempotent and creates four durable agent runs', async () => {
  const db = new D1TestDatabase();
  const message = { chat: { id: -1001 }, message_id: 88 };
  const args = { message, ingressAgentId: 'adam', ownerText: 'مرحبا' };
  const first = await createOrLoadRound(db, args);
  const second = await createOrLoadRound(db, args);
  assert.equal(first.id, second.id);
  assert.equal((await listRoundAgents(db, first.id)).length, 4);
  db.close();
});

test('webhook HMAC secret is stable per bot and isolated across bots', async () => {
  const master = 'a'.repeat(48);
  const adam = await deriveWebhookSecret(master, 'adam');
  const joker = await deriveWebhookSecret(master, 'joker');
  assert.match(adam, /^[a-f0-9]{64}$/);
  assert.notEqual(adam, joker);
});
