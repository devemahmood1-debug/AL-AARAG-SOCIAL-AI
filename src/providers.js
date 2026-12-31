const TIMEOUT_MS = 25_000;

async function requestJson(url, options) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('provider timeout'), TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.success === false) {
      const detail = body?.error?.message || body?.errors?.[0]?.message || body?.message || `HTTP ${response.status}`;
      throw new Error(`Provider request failed (${response.status}): ${String(detail).slice(0, 240)}`);
    }
    return body;
  } finally {
    clearTimeout(timeout);
  }
}

function requireValue(value, label) {
  if (!value || String(value).startsWith('replace_') || String(value).includes('REPLACE_')) {
    throw new Error(`${label} is not configured`);
  }
  return value;
}

function extractGemini(body) {
  const parts = body?.candidates?.[0]?.content?.parts || [];
  return parts.map(part => part.text || '').join('').trim();
}

function extractCohere(body) {
  const content = body?.message?.content || [];
  return content.filter(item => item.type === 'text' || typeof item.text === 'string').map(item => item.text || '').join('').trim();
}

function extractGroq(body) {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : part?.text || '').join('').trim();
  return '';
}

export async function generateReply({ env, agent, systemPrompt, userPrompt, maxOutputTokens }) {
  const maxTokens = Math.max(64, Math.min(220, Number(maxOutputTokens) || 160));
  const configuredTemperature = Number(env.MODEL_TEMPERATURE);
  const temperature = Number.isFinite(configuredTemperature) ? Math.max(0, Math.min(1.2, configuredTemperature)) : 0.82;

  if (agent.provider === 'groq') {
    const key = requireValue(env.GROQ_API_KEY, 'GROQ_API_KEY');
    const model = requireValue(env.GROQ_MODEL, 'GROQ_MODEL');
    const body = await requestJson('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        max_completion_tokens: maxTokens,
        temperature,
        stream: false
      })
    });
    const text = extractGroq(body);
    if (!text) throw new Error('Groq returned an empty response');
    return { text, usage: body.usage || null };
  }

  if (agent.provider === 'gemini') {
    const key = requireValue(env.GEMINI_API_KEY, 'GEMINI_API_KEY');
    const model = requireValue(env.GEMINI_MODEL, 'GEMINI_MODEL');
    const body = await requestJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature }
      })
    });
    const text = extractGemini(body);
    if (!text) throw new Error('Gemini returned an empty or blocked response');
    return { text, usage: body.usageMetadata || null };
  }

  if (agent.provider === 'cohere') {
    const key = requireValue(env.COHERE_API_KEY, 'COHERE_API_KEY');
    const model = requireValue(env.COHERE_MODEL, 'COHERE_MODEL');
    const body = await requestJson('https://api.cohere.com/v2/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        max_tokens: maxTokens,
        temperature,
        stream: false
      })
    });
    const text = extractCohere(body);
    if (!text) throw new Error('Cohere returned an empty response');
    return { text, usage: body.usage?.tokens || null };
  }

  if (agent.provider === 'cloudflare') {
    const token = requireValue(env.CLOUDFLARE_API_TOKEN, 'CLOUDFLARE_API_TOKEN');
    const accountId = requireValue(env.CLOUDFLARE_ACCOUNT_ID, 'CLOUDFLARE_ACCOUNT_ID');
    const model = requireValue(env.CLOUDFLARE_MODEL, 'CLOUDFLARE_MODEL');
    if (!/^[a-zA-Z0-9@._/-]+$/.test(model)) throw new Error('CLOUDFLARE_MODEL contains invalid characters');
    const body = await requestJson(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
          max_tokens: maxTokens,
          temperature
        })
      }
    );
    const text = body?.result?.response || body?.result?.output?.[0]?.content?.[0]?.text;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Cloudflare AI returned an empty response');
    return { text: text.trim(), usage: body?.result?.usage || null };
  }

  throw new Error(`Unsupported provider: ${agent.provider}`);
}
