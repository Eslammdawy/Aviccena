-- Step 2.5: User-management DB guards and expanded session revocation reasons.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations 001-004.

-- 1. Rebuild sessions table to allow 'role_changed' and 'access_changed' in revoked_reason.
CREATE TABLE sessions_new (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL
    REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE
    CHECK (
      length(token_hash) = 64
      AND trim(token_hash, '0123456789abcdef') = ''
    ),
  created_at TEXT NOT NULL
    CHECK (
      length(created_at) = 25
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
      AND substr(created_at, 12, 2) <= '23'
      AND date(substr(created_at, 1, 10)) IS NOT NULL
      AND date(substr(created_at, 1, 10)) = substr(created_at, 1, 10)
      AND time(substr(created_at, 12, 8)) IS NOT NULL
      AND time(substr(created_at, 12, 8)) = substr(created_at, 12, 8)
      AND unixepoch(created_at) IS NOT NULL
    ),
  last_activity_at TEXT NOT NULL
    CHECK (
      length(last_activity_at) = 25
      AND last_activity_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
      AND substr(last_activity_at, 12, 2) <= '23'
      AND date(substr(last_activity_at, 1, 10)) IS NOT NULL
      AND date(substr(last_activity_at, 1, 10)) = substr(last_activity_at, 1, 10)
      AND time(substr(last_activity_at, 12, 8)) IS NOT NULL
      AND time(substr(last_activity_at, 12, 8)) = substr(last_activity_at, 12, 8)
      AND unixepoch(last_activity_at) IS NOT NULL
    ),
  idle_expires_at TEXT NOT NULL
    CHECK (
      length(idle_expires_at) = 25
      AND idle_expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
      AND substr(idle_expires_at, 12, 2) <= '23'
      AND date(substr(idle_expires_at, 1, 10)) IS NOT NULL
      AND date(substr(idle_expires_at, 1, 10)) = substr(idle_expires_at, 1, 10)
      AND time(substr(idle_expires_at, 12, 8)) IS NOT NULL
      AND time(substr(idle_expires_at, 12, 8)) = substr(idle_expires_at, 12, 8)
      AND unixepoch(idle_expires_at) IS NOT NULL
    ),
  absolute_expires_at TEXT NOT NULL
    CHECK (
      length(absolute_expires_at) = 25
      AND absolute_expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
      AND substr(absolute_expires_at, 12, 2) <= '23'
      AND date(substr(absolute_expires_at, 1, 10)) IS NOT NULL
      AND date(substr(absolute_expires_at, 1, 10)) = substr(absolute_expires_at, 1, 10)
      AND time(substr(absolute_expires_at, 12, 8)) IS NOT NULL
      AND time(substr(absolute_expires_at, 12, 8)) = substr(absolute_expires_at, 12, 8)
      AND unixepoch(absolute_expires_at) IS NOT NULL
    ),
  revoked_at TEXT
    CHECK (
      revoked_at IS NULL
      OR (
        length(revoked_at) = 25
        AND revoked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
        AND substr(revoked_at, 12, 2) <= '23'
        AND date(substr(revoked_at, 1, 10)) IS NOT NULL
        AND date(substr(revoked_at, 1, 10)) = substr(revoked_at, 1, 10)
        AND time(substr(revoked_at, 12, 8)) IS NOT NULL
        AND time(substr(revoked_at, 12, 8)) = substr(revoked_at, 12, 8)
        AND unixepoch(revoked_at) IS NOT NULL
      )
    ),
  revoked_reason TEXT
    CHECK (
      revoked_reason IS NULL
      OR revoked_reason IN (
        'logout',
        'password_changed',
        'password_change_rotated',
        'user_deactivated',
        'password_reset',
        'role_changed',
        'access_changed'
      )
    ),
  CHECK (unixepoch(last_activity_at) >= unixepoch(created_at)),
  CHECK (unixepoch(idle_expires_at) >= unixepoch(last_activity_at)),
  CHECK (unixepoch(absolute_expires_at) >= unixepoch(created_at)),
  CHECK (unixepoch(idle_expires_at) <= unixepoch(absolute_expires_at)),
  CHECK (
    (revoked_at IS NULL AND revoked_reason IS NULL)
    OR (
      revoked_at IS NOT NULL
      AND revoked_reason IS NOT NULL
      AND unixepoch(revoked_at) >= unixepoch(created_at)
    )
  )
) STRICT;

INSERT INTO sessions_new (
  id,
  user_id,
  token_hash,
  created_at,
  last_activity_at,
  idle_expires_at,
  absolute_expires_at,
  revoked_at,
  revoked_reason
)
SELECT
  id,
  user_id,
  token_hash,
  created_at,
  last_activity_at,
  idle_expires_at,
  absolute_expires_at,
  revoked_at,
  revoked_reason
FROM sessions;

DROP TABLE sessions;

ALTER TABLE sessions_new RENAME TO sessions;

CREATE TRIGGER sessions_before_update
BEFORE UPDATE ON sessions
BEGIN
  SELECT CASE
    WHEN NEW.id IS NOT OLD.id
      OR NEW.user_id IS NOT OLD.user_id
      OR NEW.token_hash IS NOT OLD.token_hash
      OR NEW.created_at IS NOT OLD.created_at
      OR NEW.absolute_expires_at IS NOT OLD.absolute_expires_at THEN
      RAISE(ABORT, 'Session identity and creation/absolute expiry fields are immutable')
    WHEN OLD.revoked_at IS NOT NULL THEN
      RAISE(ABORT, 'Revoked sessions are immutable and cannot be reactivated')
    WHEN unixepoch(NEW.last_activity_at) IS NULL
      OR unixepoch(OLD.last_activity_at) IS NULL
      OR unixepoch(NEW.last_activity_at) < unixepoch(OLD.last_activity_at) THEN
      RAISE(ABORT, 'sessions.last_activity_at cannot move backwards')
    WHEN unixepoch(NEW.idle_expires_at) IS NULL
      OR unixepoch(OLD.idle_expires_at) IS NULL
      OR unixepoch(NEW.idle_expires_at) < unixepoch(OLD.idle_expires_at) THEN
      RAISE(ABORT, 'sessions.idle_expires_at cannot move backwards')
  END;
END;

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_user_active ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_sessions_idle_expires_instant ON sessions(unixepoch(idle_expires_at));
CREATE INDEX idx_sessions_absolute_expires_instant ON sessions(unixepoch(absolute_expires_at));
CREATE INDEX idx_sessions_revoked_instant ON sessions(unixepoch(revoked_at)) WHERE revoked_at IS NOT NULL;

-- 2. Block DELETE (and conflict removals via recursive_triggers=ON) on users.
CREATE TRIGGER users_before_delete
BEFORE DELETE ON users
BEGIN
  SELECT RAISE(ABORT, 'Users cannot be deleted; deactivate instead');
END;

-- 3. Prevent removing or deactivating the last active manager.
CREATE TRIGGER users_prevent_last_active_manager_before_update
BEFORE UPDATE ON users
WHEN OLD.role = 'manager'
  AND OLD.active = 1
  AND (NEW.role != 'manager' OR NEW.active != 1)
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT 1 FROM users
      WHERE role = 'manager' AND active = 1 AND id != OLD.id
    ) THEN
      RAISE(ABORT, 'Cannot remove the last active manager')
  END;
END;
