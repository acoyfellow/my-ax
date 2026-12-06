CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  title TEXT NOT NULL,
  north_star TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  gate TEXT NOT NULL DEFAULT '',
  proof TEXT NOT NULL DEFAULT '',
  scope_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft',
  cadence_secs INTEGER NOT NULL DEFAULT 180,
  max_ticks INTEGER NOT NULL DEFAULT 40,
  ticks_used INTEGER NOT NULL DEFAULT 0,
  budget_usd REAL NOT NULL DEFAULT 5.0,
  spent_usd REAL NOT NULL DEFAULT 0.0,
  session_id TEXT,
  schedule_id TEXT,
  last_decision_id TEXT,
  last_receipt TEXT NOT NULL DEFAULT '',
  last_error TEXT,
  next_tick_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_missions_owner_status
  ON missions(owner_email, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS mission_ticks (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  tick_number INTEGER NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'alarm',
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '',
  proof_output TEXT NOT NULL DEFAULT '',
  cost_usd REAL NOT NULL DEFAULT 0.0,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mission_ticks_mission
  ON mission_ticks(mission_id, tick_number DESC);
