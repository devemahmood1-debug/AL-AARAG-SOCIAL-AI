import test from 'node:test';
import assert from 'node:assert/strict';
import { generateReply } from '../src/providers.js';

const base = { systemPrompt: 'system', userPrompt: 'user', maxOutputTokens: 90 };

test('Groq uses its OpenAI-compatible Chat Completions endpoint', async t => {
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Groq reply' } }],
      usage: { total_tokens: 12 }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const result = await generateReply({
    ...base,
    agent: { provider: 'groq' },
    env: { GROQ_API_KEY: 'test-groq-secret', GROQ_MODEL: 'openai/gpt-oss-120b' }
  });
  assert.equal(result.text, 'Groq reply');
  assert.equal(captured.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(captured.options.headers.Authorization, 'Bearer test-groq-secret');
  assert.equal(JSON.parse(captured.options.body).model, 'openai/gpt-oss-120b');
});

test('Cloudflare Workers AI uses account-scoped REST API and token auth', async t => {
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({ success: true, result: { response: 'Cloudflare reply' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  });
  const result = await generateReply({
    ...base,
    agent: { provider: 'cloudflare' },
    env: {
      CLOUDFLARE_API_TOKEN: 'test-cloudflare-token',
      CLOUDFLARE_ACCOUNT_ID: 'account-123',
      CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it'
    }
  });
  assert.equal(result.text, 'Cloudflare reply');
  assert.equal(
    captured.url,
    'https://api.cloudflare.com/client/v4/accounts/account-123/ai/run/@cf/google/gemma-4-26b-a4b-it'
  );
  assert.equal(captured.options.headers.Authorization, 'Bearer test-cloudflare-token');
});

test('missing provider credentials fail before network access', async t => {
  let called = false;
  t.mock.method(globalThis, 'fetch', async () => {
    called = true;
    throw new Error('unexpected network request');
  });
  await assert.rejects(
    generateReply({ ...base, agent: { provider: 'groq' }, env: { GROQ_MODEL: 'openai/gpt-oss-120b' } }),
    /GROQ_API_KEY is not configured/
  );
  await assert.rejects(
    generateReply({ ...base, agent: { provider: 'cloudflare' }, env: {} }),
    /CLOUDFLARE_API_TOKEN is not configured/
  );
  assert.equal(called, false);
});
