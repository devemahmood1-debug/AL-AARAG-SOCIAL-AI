import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS } from '../src/config.js';
import { selectAgents, makeContextPrompt, buildAgentSystemPrompt } from '../src/guards.js';
import { claimInboundUpdate, claimAgentInboundUpdate, handleTelegramUpdate } from '../src/engine.js';
import { createOrLoadRound, listRoundAgents } from '../src/rounds.js';
import { addAgentMemory, listAgentMemories, loadConversationContext, forgetAgentMemory, setSetting } from '../src/memory.js';
import { deriveWebhookSecret } from '../src/telegram.js';
import { D1TestDatabase } from '../test-support/d1.js';

test('all four distinct providers are configured as independent agents', () => {
  assert.equal(AGENTS.length, 4);
  assert.deepEqual(AGENTS.map(agent => agent.name), ['أبو أحمد', 'أبو تحسين', 'أبو جانتي', 'أبو دياب']);
  assert.deepEqual(AGENTS.map(agent => agent.tokenKey), [
    'BOT_TOKEN_ABU_AHMAD',
    'BOT_TOKEN_ABU_TAHSEEN',
    'BOT_TOKEN_ABU_JANTI',
    'BOT_TOKEN_ABU_DIAB'
  ]);
  assert.deepEqual(new Set(AGENTS.map(agent => agent.provider)), new Set(['gemini', 'groq', 'cohere', 'cloudflare']));
});

test('each agent has a distinct conversational identity injected into its system prompt', () => {
  const requiredTraits = ['style', 'voice', 'instinct', 'groupDynamic', 'relationship'];
  for (const agent of AGENTS) {
    for (const trait of requiredTraits) {
      assert.equal(typeof agent[trait], 'string', `${agent.id} is missing ${trait}`);
      assert.ok(agent[trait].length > 12, `${agent.id} has a weak ${trait}`);
    }
    const prompt = buildAgentSystemPrompt(agent);
    assert.ok(prompt.includes(agent.name));
    assert.ok(prompt.includes(agent.voice));
    assert.ok(prompt.includes(agent.instinct));
    assert.match(prompt, /ثبّت هالهوية/);
  }
  const voices = new Set(AGENTS.map(agent => agent.voice));
  const instincts = new Set(AGENTS.map(agent => agent.instinct));
  assert.equal(voices.size, 4, 'each agent must have a distinct voice');
  assert.equal(instincts.size, 4, 'each agent must have a distinct conversational instinct');
});

test('each agent has an isolated persistent personal memory space', async () => {
  const db = new D1TestDatabase();
  const ahmad = await addAgentMemory(db, '-1001', 'abu-ahmad', 'محمود يبني مشاريع برمجية بنفسه.');
  await addAgentMemory(db, '-1001', 'abu-diab', 'محمود يفضّل الحلول العملية.');
  assert.equal(ahmad.id > 0, true);
  assert.deepEqual((await listAgentMemories(db, '-1001', 'abu-ahmad')).map(x => x.content), ['محمود يبني مشاريع برمجية بنفسه.']);
  assert.deepEqual((await listAgentMemories(db, '-1001', 'abu-diab')).map(x => x.content), ['محمود يفضّل الحلول العملية.']);
  assert.equal((await listAgentMemories(db, '-1001', 'abu-tahseen')).length, 0);
  const context = await loadConversationContext(db, '-1001', 'مرحبا', {}, 'abu-ahmad');
  const prompt = makeContextPrompt({ ownerText: 'مرحبا', ...context });
  assert.match(prompt, /محمود يبني مشاريع برمجية بنفسه/);
  assert.doesNotMatch(prompt, /محمود يفضّل الحلول العملية/);
  assert.equal(await forgetAgentMemory(db, '-1001', 'abu-ahmad', ahmad.id), true);
  assert.equal((await listAgentMemories(db, '-1001', 'abu-ahmad')).length, 0);
  db.close();
});

test('each agent has an isolated persistent personal memory space', async () => {
  const db = new D1TestDatabase();
  const ahmad = await addAgentMemory(db, '-1001', 'abu-ahmad', 'محمود يبني مشاريع برمجية بنفسه.');
  await addAgentMemory(db, '-1001', 'abu-diab', 'محمود يفضّل الحلول العملية.');
  assert.deepEqual((await listAgentMemories(db, '-1001', 'abu-ahmad')).map(x => x.content), ['محمود يبني مشاريع برمجية بنفسه.']);
  assert.deepEqual((await listAgentMemories(db, '-1001', 'abu-diab')).map(x => x.content), ['محمود يفضّل الحلول العملية.']);
  assert.equal((await listAgentMemories(db, '-1001', 'abu-tahseen')).length, 0);
  const context = await loadConversationContext(db, '-1001', 'مرحبا', {}, 'abu-ahmad');
  const prompt = makeContextPrompt({ ownerText: 'مرحبا', ...context });
  assert.match(prompt, /محمود يبني مشاريع برمجية بنفسه/);
  assert.doesNotMatch(prompt, /محمود يفضّل الحلول العملية/);
  assert.equal(await forgetAgentMemory(db, '-1001', 'abu-ahmad', ahmad.id), true);
  assert.equal((await listAgentMemories(db, '-1001', 'abu-ahmad')).length, 0);
  db.close();
});

test('there is no rotating first speaker or enforced response order', () => {
  const expected = ['abu-ahmad', 'abu-tahseen', 'abu-janti', 'abu-diab'];
  assert.deepEqual(selectAgents('first message', 1).map(agent => agent.id), expected);
  assert.deepEqual(selectAgents('second message', 2).map(agent => agent.id), expected);
  assert.deepEqual(selectAgents('third message', 3).map(agent => agent.id), expected);
});

test('independent prompt includes shared history and allows natural silence', () => {
  const prompt = makeContextPrompt({
    ownerText: 'شو رأيكن؟',
    recentMessages: [{ sender_kind: 'agent', display_name: 'أبو أحمد', content: 'خلينا نجرّب' }],
    memories: [],
    relevantMessages: []
  });
  assert.match(prompt, /أبو أحمد: خلينا نجرّب/);
  assert.match(prompt, /لا يوجد ترتيب للردود/);
  assert.match(prompt, /\[NO_REPLY\]/);
  assert.doesNotMatch(prompt, /أنت الرفيق رقم|الجولة الحالية/);
});

test('commands retain one shared idempotency claim across all bot webhooks', async () => {
  const db = new D1TestDatabase();
  assert.equal(await claimInboundUpdate(db, { botId: 'abu-ahmad', updateId: 1, chatId: '-1001', messageId: 88 }), true);
  assert.equal(await claimInboundUpdate(db, { botId: 'abu-tahseen', updateId: 2, chatId: '-1001', messageId: 88 }), false);
  db.close();
});

test('each agent independently claims the same ordinary group message exactly once', async () => {
  const db = new D1TestDatabase();
  for (const agent of AGENTS) {
    assert.equal(await claimAgentInboundUpdate(db, {
      botId: agent.id, updateId: 900, chatId: '-1001', messageId: 88
    }), true);
  }
  assert.equal(await claimAgentInboundUpdate(db, {
    botId: AGENTS[0].id, updateId: 900, chatId: '-1001', messageId: 88
  }), false);
  db.close();
});

test('round storage remains idempotent and creates one record per independent agent', async () => {
  const db = new D1TestDatabase();
  const message = { chat: { id: -1001 }, message_id: 88 };
  const args = { message, ingressAgentId: 'abu-ahmad', ownerText: 'مرحبا' };
  const first = await createOrLoadRound(db, args);
  const second = await createOrLoadRound(db, args);
  assert.equal(first.id, second.id);
  assert.deepEqual((await listRoundAgents(db, first.id)).map(run => run.agent_id), AGENTS.map(agent => agent.id));
  db.close();
});

test('four agent listeners generate and send independently in parallel', async t => {
  const db = new D1TestDatabase();
  await setSetting(db, 'owner_user_id', '42');
  await setSetting(db, 'bound_chat_id', '-1001');

  let providerActive = 0;
  let maxProviderActive = 0;
  let telegramMessageId = 1000;
  const providerResponse = async url => {
    providerActive += 1;
    maxProviderActive = Math.max(maxProviderActive, providerActive);
    await new Promise(resolve => setTimeout(resolve, 35));
    providerActive -= 1;
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'رد أبو أحمد' }] } }] }), { status: 200 });
    }
    if (url.includes('api.groq.com')) {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'رد أبو تحسين' } }] }), { status: 200 });
    }
    if (url.includes('api.cohere.com')) {
      return new Response(JSON.stringify({ message: { content: [{ type: 'text', text: 'رد أبو دياب' }] } }), { status: 200 });
    }
    throw new Error('Unexpected provider URL');
  };

  t.mock.method(globalThis, 'fetch', async input => {
    const url = String(input);
    if (url.includes('api.telegram.org')) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++telegramMessageId } }), { status: 200 });
    }
    return providerResponse(url);
  });

  const env = {
    BOT_TOKEN_ABU_AHMAD: 'test-ahmad',
    BOT_TOKEN_ABU_TAHSEEN: 'test-tahseen',
    BOT_TOKEN_ABU_JANTI: 'test-janti',
    BOT_TOKEN_ABU_DIAB: 'test-diab',
    GEMINI_API_KEY: 'test-gemini',
    GEMINI_MODEL: 'gemini-3.8-flash',
    GROQ_API_KEY: 'test-groq',
    GROQ_MODEL: 'openai/gpt-oss-120b',
    COHERE_API_KEY: 'test-cohere',
    COHERE_MODEL: 'command-a-03-2025',
    CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it',
    AI: {
      run: async () => {
        providerActive += 1;
        maxProviderActive = Math.max(maxProviderActive, providerActive);
        await new Promise(resolve => setTimeout(resolve, 35));
        providerActive -= 1;
        return { response: 'رد أبو جانتي' };
      }
    }
  };
  const update = {
    update_id: 900,
    message: {
      message_id: 88,
      text: 'مرحبا يا شباب',
      from: { id: 42, is_bot: false },
      chat: { id: -1001, type: 'supergroup' }
    }
  };

  const outcomes = await Promise.all(AGENTS.map(agent => handleTelegramUpdate({
    db, env, update, ingressAgentId: agent.id
  })));
  assert.ok(maxProviderActive >= 4, `Expected four concurrent provider calls, observed ${maxProviderActive}`);
  assert.equal(outcomes.filter(item => item?.status === 'processed').length, 4);
  const saved = await db.prepare(`SELECT agent_id, delivery_state FROM messages
    WHERE sender_kind = 'agent' ORDER BY agent_id`).all();
  assert.equal(saved.results.length, 4);
  assert.deepEqual(new Set(saved.results.map(row => row.agent_id)), new Set(AGENTS.map(agent => agent.id)));
  assert.ok(saved.results.every(row => row.delivery_state === 'sent'));
  db.close();
});

test('webhook HMAC secret is stable per bot and isolated across bots', async () => {
  const master = 'a'.repeat(48);
  const ahmad = await deriveWebhookSecret(master, 'abu-ahmad');
  const tahseen = await deriveWebhookSecret(master, 'abu-tahseen');
  assert.match(ahmad, /^[a-f0-9]{64}$/);
  assert.notEqual(ahmad, tahseen);
});
