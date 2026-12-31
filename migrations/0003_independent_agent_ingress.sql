CREATE TABLE IF NOT EXISTS agent_inbound_updates (
  bot_id TEXT NOT NULL,
  update_id INTEGER NOT NULL,
  chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK(status IN ('received','processing','processed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT,
  last_error TEXT,
  lease_until TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(bot_id, chat_id, message_id),
  UNIQUE(bot_id, update_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_inbound_status
  ON agent_inbound_updates(bot_id, status, received_at);

-- Carry over old global deduplication records so Telegram redeliveries from
-- before this migration cannot cause already-handled agents to speak twice.
WITH bots(bot_id) AS (
  VALUES ('abu-ahmad'), ('abu-tahseen'), ('abu-janti'), ('abu-diab')
)
INSERT OR IGNORE INTO agent_inbound_updates(
  bot_id, update_id, chat_id, message_id, status, attempts, processed_at, last_error, lease_until
)
SELECT
  bots.bot_id,
  inbound.update_id,
  inbound.chat_id,
  inbound.message_id,
  CASE
    WHEN inbound.status = 'processed'
      OR runs.status IN ('sent', 'failed', 'skipped', 'uncertain')
    THEN 'processed'
    ELSE 'received'
  END,
  inbound.attempts,
  inbound.processed_at,
  inbound.last_error,
  inbound.lease_until
FROM inbound_updates AS inbound
CROSS JOIN bots
LEFT JOIN conversation_rounds AS conversations
  ON conversations.chat_id = inbound.chat_id
  AND conversations.owner_message_id = inbound.message_id
LEFT JOIN round_agent_runs AS runs
  ON runs.round_id = conversations.id
  AND runs.agent_id = bots.bot_id;
