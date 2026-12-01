-- Multi-branch receptionist memberships, default-branch sync triggers, and backfill.
-- Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations or rebuild the users table.

CREATE TABLE user_branches (
  user_id INTEGER NOT NULL
    REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  branch_id INTEGER NOT NULL
    REFERENCES branches(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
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
  PRIMARY KEY (user_id, branch_id)
) STRICT;

CREATE INDEX idx_user_branches_branch_id ON user_branches(branch_id);

-- Backfill existing users who have a default branch_id.
INSERT INTO user_branches (user_id, branch_id, created_at)
SELECT id, branch_id, created_at
FROM users
WHERE branch_id IS NOT NULL
ON CONFLICT (user_id, branch_id) DO NOTHING;

-- Insert default-branch membership when a user is created with a non-null branch_id.
CREATE TRIGGER users_after_insert_default_branch
AFTER INSERT ON users
WHEN NEW.branch_id IS NOT NULL
BEGIN
  INSERT INTO user_branches (user_id, branch_id, created_at)
  VALUES (NEW.id, NEW.branch_id, NEW.created_at)
  ON CONFLICT (user_id, branch_id) DO NOTHING;
END;

-- Insert default-branch membership when a user's default branch_id or role changes.
CREATE TRIGGER users_after_update_default_branch
AFTER UPDATE ON users
WHEN NEW.branch_id IS NOT NULL
  AND (
    NEW.branch_id IS NOT OLD.branch_id
    OR NEW.role IS NOT OLD.role
  )
BEGIN
  INSERT INTO user_branches (user_id, branch_id, created_at)
  VALUES (NEW.id, NEW.branch_id, NEW.updated_at)
  ON CONFLICT (user_id, branch_id) DO NOTHING;
END;

-- Block removing a receptionist's default-branch membership (also fires on INSERT OR REPLACE
-- conflicts because openDatabase() sets PRAGMA recursive_triggers = ON).
CREATE TRIGGER user_branches_before_delete
BEFORE DELETE ON user_branches
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM users
      WHERE id = OLD.user_id
        AND role = 'receptionist'
        AND branch_id = OLD.branch_id
    ) THEN
      RAISE(ABORT, 'Cannot remove a receptionist''s default branch membership')
  END;
END;

-- Block moving a receptionist's default-branch membership, mutating the composite PK,
-- or changing created_at.
CREATE TRIGGER user_branches_before_update
BEFORE UPDATE ON user_branches
BEGIN
  SELECT CASE
    WHEN (NEW.user_id IS NOT OLD.user_id OR NEW.branch_id IS NOT OLD.branch_id)
      AND EXISTS (
        SELECT 1 FROM users
        WHERE id = OLD.user_id
          AND role = 'receptionist'
          AND branch_id = OLD.branch_id
      ) THEN
      RAISE(ABORT, 'Cannot move a receptionist''s default branch membership')
    WHEN NEW.user_id IS NOT OLD.user_id
      OR NEW.branch_id IS NOT OLD.branch_id THEN
      RAISE(ABORT, 'user_branches primary key cannot be modified')
    WHEN NEW.created_at IS NOT OLD.created_at THEN
      RAISE(ABORT, 'user_branches.created_at is immutable')
  END;
END;
