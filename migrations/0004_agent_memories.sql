CREATE TABLE IF NOT EXISTS agent_memory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL CHECK(agent_id IN ('abu-ahmad','abu-tahseen','abu-janti','abu-diab')),
  content TEXT NOT NULL,
  source_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_memory_chat_agent_created ON agent_memory_items(chat_id, agent_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_memory_source_key ON agent_memory_items(agent_id, source_key) WHERE source_key IS NOT NULL;
