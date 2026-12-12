-- Only Google subject identifiers, hashed app session tokens and study data.
-- No Google access/refresh tokens, passwords, names or email addresses.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sessions_user_expiry ON sessions(user_id, expires_at);

-- Account-local sequence numbers: each user's cursor is independent.
-- Immutable events allow retries without counting the answer twice.
CREATE TABLE IF NOT EXISTS study_events (
  user_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq > 0),
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('answer', 'legacy-progress', 'legacy-daily')),
  position_key TEXT NOT NULL,
  study_day TEXT NOT NULL,
  correct INTEGER NOT NULL CHECK(correct BETWEEN 0 AND 1000000000),
  wrong INTEGER NOT NULL CHECK(wrong BETWEEN 0 AND 1000000000),
  PRIMARY KEY(user_id, seq),
  UNIQUE(user_id, event_id),
  CHECK(
    (kind = 'answer' AND length(position_key)>0 AND length(study_day)=10 AND correct+wrong=1)
    OR (kind = 'legacy-progress' AND length(position_key)>0 AND study_day='')
    OR (kind = 'legacy-daily' AND position_key='' AND length(study_day)=10)
  )
) WITHOUT ROWID;

-- Reusing an ID with a different payload is a conflict, not an update.
-- Abort the entire D1 batch rather than silently acknowledging bad data.
CREATE TRIGGER IF NOT EXISTS reject_event_id_conflict
BEFORE INSERT ON study_events
WHEN EXISTS (
  SELECT 1 FROM study_events
  WHERE user_id=NEW.user_id AND event_id=NEW.event_id
    AND (kind<>NEW.kind OR position_key<>NEW.position_key
      OR study_day<>NEW.study_day OR correct<>NEW.correct OR wrong<>NEW.wrong)
)
BEGIN
  SELECT RAISE(ABORT, 'EVENT_ID_CONFLICT');
END;
