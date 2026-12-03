-- Step 3.2: Branch code format guards and immutability once referenced by reservations or transactions.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations 001-006.

-- 1. Abort before creating triggers if any existing branch code violates ^[A-Za-z0-9]{2,10}$ (ASCII only).
CREATE TEMP TABLE _m007_branch_code_check (
  dummy INTEGER
);

CREATE TEMP TRIGGER _m007_branch_code_check_trg
BEFORE INSERT ON _m007_branch_code_check
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1
      FROM branches
      WHERE length(code) < 2
        OR length(code) > 10
        OR code GLOB '*[^A-Za-z0-9]*'
    ) THEN
      RAISE(
        ABORT,
        'Migration 007 aborted: invalid branch code(s) found (branch ids: ' ||
        (
          SELECT group_concat(id, ', ')
          FROM (
            SELECT id
            FROM branches
            WHERE length(code) < 2
              OR length(code) > 10
              OR code GLOB '*[^A-Za-z0-9]*'
            ORDER BY id ASC
          )
        ) || '). Branch codes must be 2-10 ASCII alphanumeric characters before applying 007_branch_code_guards.sql.'
      )
  END;
END;

INSERT INTO _m007_branch_code_check (dummy) VALUES (1);
DROP TABLE _m007_branch_code_check;

-- 2. Enforce ^[A-Za-z0-9]{2,10}$ on INSERT.
CREATE TRIGGER branches_validate_code_before_insert
BEFORE INSERT ON branches
BEGIN
  SELECT CASE
    WHEN length(NEW.code) < 2
      OR length(NEW.code) > 10
      OR NEW.code GLOB '*[^A-Za-z0-9]*' THEN
      RAISE(ABORT, 'branches.code must be 2-10 ASCII alphanumeric characters')
  END;
END;

-- 3. Enforce ^[A-Za-z0-9]{2,10}$ on UPDATE and lock branches.code (case-sensitive) once referenced.
CREATE TRIGGER branches_guard_code_before_update
BEFORE UPDATE ON branches
BEGIN
  SELECT CASE
    WHEN length(NEW.code) < 2
      OR length(NEW.code) > 10
      OR NEW.code GLOB '*[^A-Za-z0-9]*' THEN
      RAISE(ABORT, 'branches.code must be 2-10 ASCII alphanumeric characters')
    WHEN NEW.code COLLATE BINARY IS NOT OLD.code
      AND (
        EXISTS (SELECT 1 FROM reservations WHERE branch_id = OLD.id)
        OR EXISTS (SELECT 1 FROM transactions WHERE branch_id = OLD.id)
      ) THEN
      RAISE(ABORT, 'branches.code is immutable once reservations or transactions reference the branch')
  END;
END;
