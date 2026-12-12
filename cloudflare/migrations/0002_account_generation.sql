-- A new generation after erasure prevents an old device from replaying erased history.
CREATE TABLE IF NOT EXISTS account_generations (
  user_id TEXT PRIMARY KEY,
  generation TEXT NOT NULL
) WITHOUT ROWID;
INSERT OR IGNORE INTO account_generations(user_id,generation)
SELECT user_id,'legacy' FROM sessions
UNION SELECT user_id,'legacy' FROM study_events;
