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
