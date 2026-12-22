-- Track per-session unread message state synced across devices.
-- Existing rows stay NULL (read) so historical conversations do not light up as unread.
ALTER TABLE sessions ADD COLUMN last_read_at TEXT;
ALTER TABLE sessions ADD COLUMN last_unread_at TEXT;
