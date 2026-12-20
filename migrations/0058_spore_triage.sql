CREATE TABLE spore_triage (
  owner_email TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('saved','dismissed')),
  PRIMARY KEY(owner_email, session_id)
);
