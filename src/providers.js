const DEFAULT_TIMEOUT_MS = 45_000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function requestJson(url, options, { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 0 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort('provider timeout'), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body?.success === false) {
        const detail = body?.error?.message || body?.errors?.[0]?.message || body?.message || `HTTP ${response.status}`;
        const error = new Error(`Provider request failed (${response.status}): ${String(detail).slice(0, 240)}`);
        error.status = response.status;
        throw error;
      }
      return body;
    } catch (error) {
      lastError = error;
      const status = Number(error?.status);
      const transient = error?.name === 'AbortError' ||
        /timeout|network|fetch failed|socket|ECONNRESET/i.test(String(error?.message || '')) ||
        [429, 500, 502, 503, 504].includes(status);
      if (!transient || attempt >= retries) throw error;
      await sleep(700 * (attempt + 1));
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError || new Error('Provider request failed');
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

function extractCloudflare(body) {
  const result = body?.result ?? body;
  const candidates = [
    result?.response,
    result?.output_text,
    result?.generated_text,
    result?.text,
    result?.choices?.[0]?.message?.content,
    result?.output?.[0]?.content?.[0]?.text,
    result?.result?.response,
    result?.data?.response
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (Array.isArray(candidate)) {
      const joined = candidate.map(part => typeof part === 'string' ? part : part?.text || '').join('').trim();
      if (joined) return joined;
    }
  }
  return '';
}

export async function generateReply({ env, agent, systemPrompt, userPrompt, maxOutputTokens }) {
  const maxTokens = Math.max(180, Math.min(512, Number(maxOutputTokens) || 256));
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
        include_reasoning: false,
        reasoning_effort: 'low',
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
    }, { timeoutMs: 45_000, retries: 1 });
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
    const model = requireValue(env.CLOUDFLARE_MODEL, 'CLOUDFLARE_MODEL');
    if (!/^[a-zA-Z0-9@._/-]+$/.test(model)) throw new Error('CLOUDFLARE_MODEL contains invalid characters');
    if (!env.AI || typeof env.AI.run !== 'function') {
      throw new Error('Cloudflare Workers AI binding (AI) is not configured');
    }
    const result = await env.AI.run(model, {
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
      max_tokens: maxTokens,
      temperature
    });
    const text = extractCloudflare(result);
    if (!text) throw new Error('Cloudflare AI returned an empty response');
    return { text, usage: result?.usage || null };
  }

  throw new Error(`Unsupported provider: ${agent.provider}`);
}
