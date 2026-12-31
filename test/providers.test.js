import test from 'node:test';
import assert from 'node:assert/strict';
import { generateReply } from '../src/providers.js';

const base = { systemPrompt: 'system', userPrompt: 'user', maxOutputTokens: 256 };

test('Groq disables reasoning output and returns the final assistant content', async t => {
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Groq reply', reasoning: 'private reasoning' } }],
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
  assert.equal(JSON.parse(captured.options.body).include_reasoning, false);
  assert.equal(JSON.parse(captured.options.body).reasoning_effort, 'low');
  assert.equal('max_completion_tokens' in JSON.parse(captured.options.body), false);
});

test('Cloudflare Workers AI uses the native AI binding without an API token', async () => {
  let captured;
  const result = await generateReply({
    ...base,
    agent: { provider: 'cloudflare' },
    env: {
      CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it',
      AI: { run: async (model, input) => {
        captured = { model, input };
        return { response: 'Cloudflare reply' };
      } }
    }
  });
  assert.equal(result.text, 'Cloudflare reply');
  assert.equal(captured.model, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(captured.input.messages.length, 2);
  assert.equal('max_tokens' in captured.input, false);
});

test('Cloudflare Workers AI accepts OpenAI-compatible binding output', async () => {
  const result = await generateReply({
    ...base,
    agent: { provider: 'cloudflare' },
    env: {
      CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it',
      AI: { run: async () => ({ choices: [{ message: { content: 'Cloudflare OpenAI reply' } }] }) }
    }
  });
  assert.equal(result.text, 'Cloudflare OpenAI reply');
});


test('Cloudflare Workers AI accepts generated_text output', async () => {
  const result = await generateReply({
    ...base,
    agent: { provider: 'cloudflare' },
    env: {
      CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it',
      AI: { run: async () => ({ generated_text: 'Cloudflare generated text' }) }
    }
  });
  assert.equal(result.text, 'Cloudflare generated text');
});

test('Gemini retries one transient 503 response', async t => {
  let calls = 0;
  let requestBody;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requestBody = JSON.parse(options.body);
    calls++;
    if (calls === 1) return new Response(JSON.stringify({ error: { message: 'temporarily unavailable' } }), { status: 503 });
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Gemini reply' }] } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const result = await generateReply({
    ...base,
    agent: { provider: 'gemini' },
    env: { GEMINI_API_KEY: 'test-gemini-secret', GEMINI_MODEL: 'gemini-3.5-flash' }
  });
  assert.equal(result.text, 'Gemini reply');
  assert.equal(calls, 2);
  assert.equal(requestBody.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
  assert.equal('maxOutputTokens' in requestBody.generationConfig, false);
});

test('Cohere response parsing remains unchanged', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    message: { content: [{ type: 'text', text: 'Cohere reply' }] }
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const result = await generateReply({
    ...base,
    agent: { provider: 'cohere' },
    env: { COHERE_API_KEY: 'test-cohere-secret', COHERE_MODEL: 'command-a-03-2025' }
  });
  assert.equal(result.text, 'Cohere reply');
});

test('missing provider credentials or bindings fail before network access', async t => {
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
    /CLOUDFLARE_MODEL is not configured/
  );
  await assert.rejects(
    generateReply({ ...base, agent: { provider: 'cloudflare' }, env: { CLOUDFLARE_MODEL: '@cf/google/gemma-4-26b-a4b-it' } }),
    /Workers AI binding.*not configured/
  );
  assert.equal(called, false);
});
