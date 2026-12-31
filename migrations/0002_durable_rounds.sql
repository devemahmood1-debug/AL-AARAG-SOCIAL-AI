ALTER TABLE inbound_updates ADD COLUMN status TEXT NOT NULL DEFAULT 'received';
ALTER TABLE inbound_updates ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbound_updates ADD COLUMN processed_at TEXT;
ALTER TABLE inbound_updates ADD COLUMN last_error TEXT;
ALTER TABLE inbound_updates ADD COLUMN lease_until TEXT;

ALTER TABLE messages ADD COLUMN round_id TEXT;
ALTER TABLE messages ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'sent';
ALTER TABLE memory_items ADD COLUMN source_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_owner_update
  ON messages(chat_id, telegram_message_id)
  WHERE sender_kind = 'owner' AND telegram_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_round_agent
  ON messages(round_id, agent_id)
  WHERE sender_kind = 'agent' AND round_id IS NOT NULL AND agent_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_source_key
  ON memory_items(source_key)
  WHERE source_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_status
  ON inbound_updates(status, received_at);

CREATE TABLE IF NOT EXISTS conversation_rounds (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  owner_message_id INTEGER NOT NULL,
  owner_text TEXT NOT NULL,
  ingress_agent_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  inactivity_hours REAL,
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','completed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(chat_id, owner_message_id)
);
CREATE INDEX IF NOT EXISTS idx_rounds_chat_created
  ON conversation_rounds(chat_id, created_at DESC);

CREATE TABLE IF NOT EXISTS round_agent_runs (
  round_id TEXT NOT NULL REFERENCES conversation_rounds(id) ON DELETE CASCADE,
  agent_index INTEGER NOT NULL CHECK(agent_index BETWEEN 0 AND 3),
  agent_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','generating','generated','sending','sent','failed','skipped','uncertain')),
  response_text TEXT,
  telegram_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(round_id, agent_index),
  UNIQUE(round_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_round_agent_status
  ON round_agent_runs(round_id, status, agent_index);
