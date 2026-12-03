-- Step 3.1: Doctor DB guards (unique branch-scoped case-insensitive name, no DELETE, immutable id/branch_id).
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations 001-005.
-- Relies on PRAGMA recursive_triggers = ON (enforced by openDatabase()) so conflict-driven
-- row deletions from INSERT OR REPLACE and UPDATE OR REPLACE also fire doctors_before_delete.

-- 1. Abort before creating the unique index if any branch already has duplicate doctor names (case-insensitive).
CREATE TEMP TABLE _m006_dup_check (
  dummy INTEGER
);

CREATE TEMP TRIGGER _m006_dup_check_trg
BEFORE INSERT ON _m006_dup_check
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1
      FROM doctors
      GROUP BY branch_id, name COLLATE NOCASE
      HAVING COUNT(*) > 1
    ) THEN
      RAISE(
        ABORT,
        'Migration 006 aborted: duplicate doctor names within a branch found (ids: ' ||
        (
          SELECT group_concat(dup_ids, '; ')
          FROM (
            SELECT 'branch ' || branch_id || ': [' || group_concat(id, ', ') || ']' AS dup_ids
            FROM (
              SELECT id, branch_id, name
              FROM doctors
              ORDER BY branch_id ASC, id ASC
            )
            GROUP BY branch_id, name COLLATE NOCASE
            HAVING COUNT(*) > 1
            ORDER BY branch_id ASC, MIN(id) ASC
          )
        ) || '). Resolve duplicate doctors before applying 006_doctor_guards.sql.'
      )
  END;
END;

INSERT INTO _m006_dup_check (dummy) VALUES (1);
DROP TABLE _m006_dup_check;

-- 2. Enforce unique doctor names per branch ignoring letter case.
CREATE UNIQUE INDEX idx_doctors_branch_name_nocase
  ON doctors(branch_id, name COLLATE NOCASE);

-- 3. Block DELETE (and conflict-driven REPLACE removals via recursive_triggers=ON) on doctors.
CREATE TRIGGER doctors_before_delete
BEFORE DELETE ON doctors
BEGIN
  SELECT RAISE(ABORT, 'Doctors cannot be deleted; deactivate instead');
END;

-- 4. Lock doctors.id and doctors.branch_id on UPDATE.
CREATE TRIGGER doctors_lock_identity_before_update
BEFORE UPDATE ON doctors
BEGIN
  SELECT CASE
    WHEN NEW.id IS NOT OLD.id THEN
      RAISE(ABORT, 'doctors.id is immutable')
    WHEN NEW.branch_id IS NOT OLD.branch_id THEN
      RAISE(ABORT, 'doctors.branch_id is immutable')
  END;
END;
