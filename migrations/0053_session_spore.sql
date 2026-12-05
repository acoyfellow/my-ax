CREATE TABLE IF NOT EXISTS session_spore_files (
  session_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, owner_email, path)
);

CREATE INDEX IF NOT EXISTS idx_session_spore_files_owner
  ON session_spore_files(owner_email, session_id);

CREATE TABLE IF NOT EXISTS session_spore_checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  label TEXT NOT NULL,
  files_json TEXT NOT NULL,
  canvas_json TEXT,
  ifc_mask INTEGER NOT NULL DEFAULT 0,
  receipt_head TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_session_spore_checkpoints_session
  ON session_spore_checkpoints(owner_email, session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS session_spore_receipts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  seq INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  ifc_mask INTEGER NOT NULL DEFAULT 0,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_session_spore_receipts_session
  ON session_spore_receipts(owner_email, session_id, seq ASC);
