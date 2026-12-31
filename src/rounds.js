import { selectAgents } from './guards.js';
import { nextTurnCounter, saveMessage } from './memory.js';

export function makeRoundId(chatId, messageId) {
  return `tg_${String(chatId)}_${String(messageId)}`;
}

export async function createOrLoadRound(db, { message, ingressAgentId, ownerText, inactivityHours = null }) {
  const chatId = String(message.chat.id);
  const messageId = Number(message.message_id);
  const existing = await db.prepare(`SELECT * FROM conversation_rounds
    WHERE chat_id = ? AND owner_message_id = ?`).bind(chatId, messageId).first();
  if (existing) return existing;

  const turnNumber = await nextTurnCounter(db, chatId);
  const roundId = makeRoundId(chatId, messageId);
  const agents = selectAgents(ownerText, turnNumber);
  const statements = [
    db.prepare(`INSERT OR IGNORE INTO conversation_rounds(
      id, chat_id, owner_message_id, owner_text, ingress_agent_id, turn_number,
      inactivity_hours, status
    ) VALUES(?, ?, ?, ?, ?, ?, ?, 'running')`)
      .bind(roundId, chatId, messageId, ownerText, ingressAgentId, turnNumber, inactivityHours),
    db.prepare(`INSERT OR IGNORE INTO messages(
      chat_id, telegram_message_id, sender_kind, agent_id, display_name, content,
      estimated_tokens, round_id, delivery_state
    ) VALUES(?, ?, 'owner', NULL, 'محمود', ?, ?, ?, 'sent')`)
      .bind(chatId, messageId, ownerText, Math.max(1, Math.ceil(ownerText.length / 2)), roundId)
  ];
  agents.forEach((agent, index) => {
    statements.push(db.prepare(`INSERT OR IGNORE INTO round_agent_runs(
      round_id, agent_index, agent_id, provider, status
    ) VALUES(?, ?, ?, ?, 'pending')`).bind(roundId, index, agent.id, agent.provider));
  });
  await db.batch(statements);

  const created = await db.prepare('SELECT * FROM conversation_rounds WHERE id = ?').bind(roundId).first();
  if (!created) throw new Error('Round could not be created in D1');
  return created;
}

export async function listRoundAgents(db, roundId) {
  const result = await db.prepare(`SELECT * FROM round_agent_runs WHERE round_id = ? ORDER BY agent_index ASC`).bind(roundId).all();
  return result.results || [];
}

export async function getRoundAgent(db, roundId, agentIndex) {
  return db.prepare(`SELECT * FROM round_agent_runs WHERE round_id = ? AND agent_index = ?`).bind(roundId, agentIndex).first();
}

export async function setRoundAgentState(db, roundId, agentIndex, status, error = null) {
  await db.prepare(`UPDATE round_agent_runs
    SET status = ?, last_error = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE round_id = ? AND agent_index = ?`)
    .bind(status, error ? String(error).slice(0, 220) : null, roundId, agentIndex).run();
}

export async function markRoundAgentGenerating(db, roundId, agentIndex) {
  const result = await db.prepare(`UPDATE round_agent_runs
    SET status = 'generating', attempts = attempts + 1, last_error = NULL,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE round_id = ? AND agent_index = ? AND status = 'pending'`)
    .bind(roundId, agentIndex).run();
  return Number(result.meta?.changes || 0) === 1;
}

export async function saveGeneratedReply(db, roundId, agentIndex, text) {
  await db.prepare(`UPDATE round_agent_runs
    SET status = 'generated', response_text = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE round_id = ? AND agent_index = ? AND status = 'generating'`)
    .bind(text, roundId, agentIndex).run();
}

export async function markRoundAgentSending(db, roundId, agentIndex) {
  await db.prepare(`UPDATE round_agent_runs
    SET status = 'sending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE round_id = ? AND agent_index = ? AND status = 'generated'`)
    .bind(roundId, agentIndex).run();
}

export async function persistRoundAgentDelivery(db, {
  roundId,
  chatId,
  agentIndex,
  agentId,
  displayName,
  text,
  telegramMessageId = null,
  deliveryState = 'sent'
}) {
  const status = deliveryState === 'sent' ? 'sent' : 'uncertain';
  await db.batch([
    db.prepare(`UPDATE round_agent_runs
      SET status = ?, telegram_message_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE round_id = ? AND agent_index = ? AND status IN ('sending', 'uncertain')`)
      .bind(status, telegramMessageId == null ? null : String(telegramMessageId), roundId, agentIndex),
    db.prepare(`INSERT OR IGNORE INTO messages(
      chat_id, telegram_message_id, sender_kind, agent_id, display_name, content,
      estimated_tokens, round_id, delivery_state
    ) VALUES(?, ?, 'agent', ?, ?, ?, ?, ?, ?)`)
      .bind(String(chatId), telegramMessageId, agentId, displayName, text,
        Math.max(1, Math.ceil(String(text).length / 2)), roundId, deliveryState)
  ]);
}

export async function getPreviousTelegramMessageId(db, roundId, beforeIndex, ownerMessageId) {
  const row = await db.prepare(`SELECT telegram_message_id FROM round_agent_runs
    WHERE round_id = ? AND agent_index < ? AND status = 'sent' AND telegram_message_id IS NOT NULL
    ORDER BY agent_index DESC LIMIT 1`).bind(roundId, beforeIndex).first();
  const previousId = Number(row?.telegram_message_id);
  return Number.isSafeInteger(previousId) && previousId > 0 ? previousId : Number(ownerMessageId);
}

export async function completeRoundIfReady(db, roundId) {
  const row = await db.prepare(`SELECT COUNT(*) AS remaining FROM round_agent_runs
    WHERE round_id = ? AND status IN ('pending', 'generating', 'generated', 'sending')`).bind(roundId).first();
  if (Number(row?.remaining || 0) === 0) {
    await db.prepare(`UPDATE conversation_rounds SET status = 'completed',
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(roundId).run();
    return true;
  }
  return false;
}

export async function makeRoundOwnerMessageVisible(db, round) {
  // Idempotent safety repair for a round created immediately before a database interruption.
  await saveMessage(db, {
    chatId: round.chat_id,
    telegramMessageId: round.owner_message_id,
    senderKind: 'owner',
    displayName: 'محمود',
    content: round.owner_text,
    roundId: round.id,
    deliveryState: 'sent'
  });
}
