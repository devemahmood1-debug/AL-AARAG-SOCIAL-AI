import { estimateTokens } from './guards.js';

export async function getSetting(db, key) {
  const row = await db.prepare('SELECT value FROM app_settings WHERE key = ?').bind(key).first();
  return row?.value ?? null;
}

export async function setSetting(db, key, value) {
  await db.prepare(`INSERT INTO app_settings(key, value, updated_at) VALUES(?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, String(value)).run();
}

export async function saveMessage(db, {
  chatId,
  telegramMessageId = null,
  senderKind,
  agentId = null,
  displayName,
  content,
  roundId = null,
  deliveryState = 'sent'
}) {
  await db.prepare(`INSERT OR IGNORE INTO messages(
      chat_id, telegram_message_id, sender_kind, agent_id, display_name, content,
      estimated_tokens, round_id, delivery_state
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      String(chatId), telegramMessageId, senderKind, agentId, displayName,
      content, estimateTokens(content), roundId, deliveryState
    ).run();
}

function extractSearchTerms(text) {
  const stop = new Set(['يعني', 'شو', 'كيف', 'ليش', 'مشان', 'عندي', 'عندك', 'اللي', 'هذا', 'هاي', 'هيك', 'بس', 'كان', 'صار', 'انا', 'انت', 'نحن', 'هم', 'من', 'على', 'عن', 'في', 'مع', 'the', 'and', 'that', 'this', 'what', 'how']);
  return [...new Set((String(text || '').toLocaleLowerCase('ar').match(/[\p{L}\p{N}]{3,}/gu) || []).filter(term => !stop.has(term)))].slice(0, 3);
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, char => `\\${char}`);
}

export async function loadConversationContext(db, chatId, ownerText, env = {}, agentId = null) {
  const maxMessages = Math.max(4, Math.min(16, Number(env.MAX_CONTEXT_MESSAGES) || 10));
  const maxChars = Math.max(1800, Math.min(9000, Number(env.MAX_CONTEXT_CHARS) || 5200));
  const recentResult = await db.prepare(`SELECT id, telegram_message_id, sender_kind, agent_id, display_name, content, created_at, delivery_state
    FROM messages
    WHERE chat_id = ? AND COALESCE(delivery_state, 'sent') IN ('sent', 'uncertain')
    ORDER BY id DESC LIMIT ?`).bind(String(chatId), maxMessages).all();
  const recentNewestFirst = recentResult.results || [];
  const recentMessages = [...recentNewestFirst].reverse();
  const latestActivityAt = recentNewestFirst[0]?.created_at || null;
  const inactivityHours = latestActivityAt ? Math.max(0, (Date.now() - new Date(latestActivityAt).getTime()) / 3_600_000) : null;

  const memoryResult = await db.prepare(`SELECT id, content, created_at FROM memory_items WHERE chat_id = ? ORDER BY id DESC LIMIT 20`).bind(String(chatId)).all();
  const memories = (memoryResult.results || []).reverse();
  const agentMemoryResult = agentId ? await db.prepare('SELECT id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 20').bind(String(chatId), String(agentId)).all() : { results: [] };
  const agentMemories = (agentMemoryResult.results || []).reverse();
  const agentMemoryResult = agentId
    ? await db.prepare(`SELECT id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 20`).bind(String(chatId), String(agentId)).all()
    : { results: [] };
  const agentMemories = (agentMemoryResult.results || []).reverse();

  const recentIds = new Set(recentMessages.map(row => row.id));
  const relevantMessages = [];
  for (const term of extractSearchTerms(ownerText)) {
    const pattern = `%${escapeLike(term)}%`;
    const result = await db.prepare(`SELECT id, telegram_message_id, display_name, content, created_at, sender_kind, delivery_state
      FROM messages
      WHERE chat_id = ? AND COALESCE(delivery_state, 'sent') IN ('sent', 'uncertain')
        AND id > (SELECT MAX(id) - 2000 FROM messages WHERE chat_id = ?)
        AND content LIKE ? ESCAPE '\\'
      ORDER BY id DESC LIMIT 2`)
      .bind(String(chatId), String(chatId), pattern).all();
    for (const row of result.results || []) {
      if (!recentIds.has(row.id) && !relevantMessages.some(item => item.id === row.id)) relevantMessages.push(row);
    }
  }

  let used = 0;
  const trimRows = rows => rows.map(row => {
    const remaining = Math.max(0, maxChars - used);
    if (!remaining) return null;
    const content = String(row.content || '').slice(0, Math.min(1100, remaining));
    used += content.length;
    return { ...row, content };
  }).filter(Boolean);

  const newestFirst = [...recentMessages].reverse();
  const trimmedNewest = trimRows(newestFirst);
  const trimmedRecent = trimmedNewest.reverse();
  const relevantNewestFirst = [...relevantMessages].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 4);
  const trimmedRelevant = trimRows(relevantNewestFirst).reverse();
  let memoryChars = 0;
  const trimmedMemories = memories.slice(-12).map(row => {
    const remaining = Math.max(0, 1600 - memoryChars);
    if (!remaining) return null;
    const content = String(row.content || '').slice(0, Math.min(250, remaining));
    memoryChars += content.length;
    return { ...row, content };
  }).filter(Boolean);
  let agentMemoryChars = 0;
  const trimmedAgentMemories = agentMemories.slice(-12).map(row => {
    const remaining = Math.max(0, 1600 - agentMemoryChars);
    if (!remaining) return null;
    const content = String(row.content || '').slice(0, Math.min(250, remaining));
    agentMemoryChars += content.length;
    return { ...row, content };
  }).filter(Boolean);
  return { recentMessages: trimmedRecent, memories: trimmedMemories, agentMemories: trimmedAgentMemories, relevantMessages: trimmedRelevant, inactivityHours };
}

export async function addMemory(db, chatId, content, sourceKey = null) {
  await db.prepare(`INSERT OR IGNORE INTO memory_items(chat_id, content, source_key) VALUES(?, ?, ?)`)
    .bind(String(chatId), String(content).slice(0, 600), sourceKey).run();
  if (sourceKey) {
    return db.prepare('SELECT id, content, created_at FROM memory_items WHERE source_key = ?').bind(sourceKey).first();
  }
  return db.prepare('SELECT id, content, created_at FROM memory_items WHERE chat_id = ? ORDER BY id DESC LIMIT 1').bind(String(chatId)).first();
}

export async function listMemories(db, chatId) {
  const result = await db.prepare('SELECT id, content, created_at FROM memory_items WHERE chat_id = ? ORDER BY id DESC LIMIT 30').bind(String(chatId)).all();
  return result.results || [];
}

export async function forgetMemory(db, chatId, id) {
  const result = await db.prepare('DELETE FROM memory_items WHERE chat_id = ? AND id = ?').bind(String(chatId), Number(id)).run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function forgetAllMemories(db, chatId) {
  const result = await db.prepare('DELETE FROM memory_items WHERE chat_id = ?').bind(String(chatId)).run();
  return Number(result.meta?.changes || 0);
}


export async function addAgentMemory(db, chatId, agentId, content, sourceKey = null) {
  await db.prepare(`INSERT OR IGNORE INTO agent_memory_items(chat_id, agent_id, content, source_key) VALUES(?, ?, ?, ?)`)
    .bind(String(chatId), String(agentId), String(content).slice(0, 600), sourceKey).run();
  if (sourceKey) return db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE agent_id = ? AND source_key = ?')
    .bind(String(agentId), sourceKey).first();
  return db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 1')
    .bind(String(chatId), String(agentId)).first();
}
export async function listAgentMemories(db, chatId, agentId) {
  const result = await db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 30')
    .bind(String(chatId), String(agentId)).all();
  return result.results || [];
}
export async function forgetAgentMemory(db, chatId, agentId, id) {
  const result = await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? AND id = ?')
    .bind(String(chatId), String(agentId), Number(id)).run();
  return Number(result.meta?.changes || 0) > 0;
}
export async function forgetAllAgentMemories(db, chatId, agentId = null) {
  const result = agentId
    ? await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ? AND agent_id = ?').bind(String(chatId), String(agentId)).run()
    : await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ?').bind(String(chatId)).run();
  return Number(result.meta?.changes || 0);
}


export async function addAgentMemory(db, chatId, agentId, content, sourceKey = null) {
  await db.prepare('INSERT OR IGNORE INTO agent_memory_items(chat_id, agent_id, content, source_key) VALUES(?, ?, ?, ?)')
    .bind(String(chatId), String(agentId), String(content).slice(0, 600), sourceKey).run();
  if (sourceKey) return db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE agent_id = ? AND source_key = ?').bind(String(agentId), sourceKey).first();
  return db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 1').bind(String(chatId), String(agentId)).first();
}
export async function listAgentMemories(db, chatId, agentId) {
  const result = await db.prepare('SELECT id, agent_id, content, created_at FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 30').bind(String(chatId), String(agentId)).all();
  return result.results || [];
}
export async function forgetAgentMemory(db, chatId, agentId, id) {
  const result = await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ? AND agent_id = ? AND id = ?').bind(String(chatId), String(agentId), Number(id)).run();
  return Number(result.meta?.changes || 0) > 0;
}
export async function forgetAllAgentMemories(db, chatId, agentId = null) {
  const result = agentId
    ? await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ? AND agent_id = ?').bind(String(chatId), String(agentId)).run()
    : await db.prepare('DELETE FROM agent_memory_items WHERE chat_id = ?').bind(String(chatId)).run();
  return Number(result.meta?.changes || 0);
}

export async function nextTurnCounter(db, chatId) {
  await db.prepare(`INSERT INTO turn_counters(chat_id, value) VALUES(?, 0)
    ON CONFLICT(chat_id) DO NOTHING`).bind(String(chatId)).run();
  await db.prepare('UPDATE turn_counters SET value = value + 1 WHERE chat_id = ?').bind(String(chatId)).run();
  const row = await db.prepare('SELECT value FROM turn_counters WHERE chat_id = ?').bind(String(chatId)).first();
  return Number(row?.value || 0);
}

export async function recordDailyUsage(db, provider, estimatedTokens) {
  const day = new Date().toISOString().slice(0, 10);
  const estimated = Math.max(1, Math.min(5000, Number(estimatedTokens) || 1));
  await db.prepare(`INSERT INTO daily_usage(day_utc, provider, requests, estimated_tokens)
    VALUES(?, ?, 1, ?)
    ON CONFLICT(day_utc, provider) DO UPDATE SET
      requests = requests + 1,
      estimated_tokens = estimated_tokens + excluded.estimated_tokens`)
    .bind(day, provider, estimated).run();
}

export async function getDailyUsage(db) {
  const day = new Date().toISOString().slice(0, 10);
  const result = await db.prepare('SELECT provider, requests, estimated_tokens FROM daily_usage WHERE day_utc = ? ORDER BY provider').bind(day).all();
  return result.results || [];
}
