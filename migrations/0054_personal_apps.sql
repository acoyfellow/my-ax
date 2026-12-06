CREATE TABLE IF NOT EXISTS personal_apps (
  owner_email TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  source_session_id TEXT,
  files_json TEXT NOT NULL,
  entry_mode TEXT NOT NULL DEFAULT 'worker-js',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_email, slug)
);

CREATE INDEX IF NOT EXISTS idx_personal_apps_owner_updated
  ON personal_apps (owner_email, updated_at DESC);

CREATE TABLE IF NOT EXISTS personal_app_kv (
  owner_email TEXT NOT NULL,
  app_slug TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_email, app_slug, key)
);

CREATE INDEX IF NOT EXISTS idx_personal_app_kv_lookup
  ON personal_app_kv (owner_email, app_slug);
