export async function setSporeTriage(db: D1Database, owner: string, id: string, state: 'inbox' | 'saved' | 'dismissed') {
  if (state === 'inbox') {
    await db.prepare('DELETE FROM spore_triage WHERE owner_email=? AND session_id=?').bind(owner,id).run();
    return;
  }
  await db.prepare(`INSERT INTO spore_triage(owner_email,session_id,state)
    SELECT owner_email,id,? FROM sessions WHERE owner_email=? AND id=?
    ON CONFLICT(owner_email,session_id) DO UPDATE SET state=excluded.state`).bind(state,owner,id).run();
}
