CREATE TABLE IF NOT EXISTS chat_policies (
  session_id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'full',
  child_model TEXT,
  child_reasoning TEXT,
  title_locked INTEGER NOT NULL DEFAULT 0,
  mission_id TEXT,
  scope_json TEXT NOT NULL DEFAULT '[]',
  open_request_id TEXT,
  noticed_request_id TEXT,
  needs_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_policies_owner ON chat_policies(owner_email, updated_at DESC);
