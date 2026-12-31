import { AGENTS } from './config.js';

const API = 'https://api.telegram.org';

export function getBotToken(env, agentId) {
  const agent = AGENTS.find(item => item.id === agentId);
  return agent ? env[agent.tokenKey] : null;
}

export async function telegramCall(token, method, payload) {
  if (!token || String(token).startsWith('replace_')) throw new Error('Telegram bot token is not configured');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('Telegram API timeout'), 6500);
  let response;
  try {
    response = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch {
    // Never expose the token embedded in Telegram's URL through an exception or log.
    throw new Error(`Telegram ${method} network request failed or timed out`);
  } finally {
    clearTimeout(timeout);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok !== true) {
    throw new Error(`Telegram ${method} failed: ${String(data.description || response.status).slice(0, 180)}`);
  }
  return data.result;
}

export async function sendTyping(env, agentId, chatId) {
  return telegramCall(getBotToken(env, agentId), 'sendChatAction', { chat_id: chatId, action: 'typing' });
}

export async function sendText(env, agentId, chatId, text, replyToMessageId = null) {
  const token = getBotToken(env, agentId);
  const chunks = splitTelegramText(text, 3900);
  let lastMessage = null;
  for (let index = 0; index < chunks.length; index += 1) {
    const payload = {
      chat_id: chatId,
      text: chunks[index],
      disable_web_page_preview: true
    };
    if (index === 0 && replyToMessageId != null) {
      payload.reply_parameters = { message_id: replyToMessageId, allow_sending_without_reply: true };
    }
    lastMessage = await telegramCall(token, 'sendMessage', payload);
  }
  return lastMessage;
}

export function splitTelegramText(text, maxLength = 3900) {
  const clean = String(text || '').trim();
  if (clean.length <= maxLength) return [clean || '…'];
  const chunks = [];
  let rest = clean;
  while (rest.length > maxLength) {
    let hardLimit = maxLength;
    const previousUnit = rest.charCodeAt(hardLimit - 1);
    const nextUnit = rest.charCodeAt(hardLimit);
    if (previousUnit >= 0xD800 && previousUnit <= 0xDBFF && nextUnit >= 0xDC00 && nextUnit <= 0xDFFF) {
      hardLimit -= 1;
    }
    let splitAt = rest.lastIndexOf('\n', hardLimit);
    if (splitAt < maxLength * 0.55) splitAt = rest.lastIndexOf(' ', hardLimit);
    if (splitAt < maxLength * 0.55) splitAt = hardLimit;
    chunks.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export async function registerAllWebhooks(env) {
  let publicUrl;
  try { publicUrl = new URL(env.PUBLIC_BASE_URL); } catch { throw new Error('PUBLIC_BASE_URL must be a valid HTTPS URL'); }
  if (publicUrl.protocol !== 'https:' || publicUrl.hostname.includes('replace-me') || publicUrl.pathname !== '/' || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) {
    throw new Error('PUBLIC_BASE_URL must be the deployed HTTPS Worker origin only (no path or credentials)');
  }
  const missing = AGENTS.filter(agent => { const token = getBotToken(env, agent.id); return !token || String(token).startsWith('replace_'); });
  if (missing.length) throw new Error(`Missing Telegram tokens: ${missing.map(agent => agent.tokenKey).join(', ')}`);
  if (!env.WEBHOOK_MASTER_SECRET || String(env.WEBHOOK_MASTER_SECRET).length < 32) {
    throw new Error('WEBHOOK_MASTER_SECRET must contain at least 32 characters');
  }
  const registrations = await Promise.all(AGENTS.map(async agent => {
    const token = getBotToken(env, agent.id);
    const secret = await deriveWebhookSecret(env.WEBHOOK_MASTER_SECRET, agent.id);
    const result = await telegramCall(token, 'setWebhook', {
      url: `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/telegram/${agent.id}`,
      secret_token: secret,
      allowed_updates: ['message'],
      max_connections: 5
    });
    return { agent: agent.name, webhook: result === true };
  }));
  return registrations;
}

export async function deriveWebhookSecret(master, agentId) {
  if (!master || String(master).length < 32 || String(master).startsWith('replace_') || String(master).includes('REPLACE_')) throw new Error('WEBHOOK_MASTER_SECRET must be a real secret of at least 32 characters');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(master), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`telegram-webhook:${agentId}`));
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
