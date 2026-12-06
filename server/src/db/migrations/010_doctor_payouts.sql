-- Step 4.5: Doctor payouts table, protection triggers, counters rebuild, and branch code lock extension.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations 001-009.

-- 1. Create STRICT doctor_payouts table.
CREATE TABLE doctor_payouts (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL COLLATE NOCASE UNIQUE
    CHECK (length(trim(reference)) > 0 AND reference = trim(reference)),
  idempotency_key TEXT NOT NULL UNIQUE
    CHECK (length(trim(idempotency_key)) > 0 AND idempotency_key = trim(idempotency_key)),
  branch_id INTEGER NOT NULL
    REFERENCES branches(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  doctor_id INTEGER NOT NULL,
  for_date TEXT NOT NULL
    CHECK (
      for_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND date(for_date) IS NOT NULL
      AND date(for_date) = for_date
    ),
  amount INTEGER NOT NULL
    CHECK (amount > 0),
  method TEXT NOT NULL
    CHECK (method IN ('cash', 'bank_transfer')),
  created_by INTEGER NOT NULL
    REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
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
  reversed_at TEXT
    CHECK (
      reversed_at IS NULL
      OR (
        length(reversed_at) = 25
        AND reversed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]+0[23]:00'
        AND substr(reversed_at, 12, 2) <= '23'
        AND date(substr(reversed_at, 1, 10)) IS NOT NULL
        AND date(substr(reversed_at, 1, 10)) = substr(reversed_at, 1, 10)
        AND time(substr(reversed_at, 12, 8)) IS NOT NULL
        AND time(substr(reversed_at, 12, 8)) = substr(reversed_at, 12, 8)
        AND unixepoch(reversed_at) IS NOT NULL
      )
    ),
  reversed_by INTEGER
    REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  reversal_reason TEXT
    CHECK (reversal_reason IS NULL OR length(trim(reversal_reason)) > 0),
  CHECK (
    (reversed_at IS NULL AND reversed_by IS NULL AND reversal_reason IS NULL)
    OR (
      reversed_at IS NOT NULL
      AND reversed_by IS NOT NULL
      AND reversal_reason IS NOT NULL
      AND unixepoch(reversed_at) IS NOT NULL
      AND unixepoch(created_at) IS NOT NULL
      AND unixepoch(reversed_at) >= unixepoch(created_at)
    )
  ),
  FOREIGN KEY (doctor_id, branch_id)
    REFERENCES doctors(id, branch_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_doctor_payouts_branch_for_date
  ON doctor_payouts(branch_id, for_date);
CREATE INDEX idx_doctor_payouts_doctor_for_date
  ON doctor_payouts(doctor_id, for_date);

-- 2. Protection triggers on doctor_payouts (relying on PRAGMA recursive_triggers = ON).
CREATE TRIGGER doctor_payouts_before_insert
BEFORE INSERT ON doctor_payouts
BEGIN
  SELECT CASE
    WHEN NEW.reversed_at IS NOT NULL
      OR NEW.reversed_by IS NOT NULL
      OR NEW.reversal_reason IS NOT NULL THEN
      RAISE(ABORT, 'New payouts must be inserted unreversed')
    WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM doctor_payouts WHERE id = NEW.id))
      OR EXISTS (SELECT 1 FROM doctor_payouts WHERE reference = NEW.reference)
      OR EXISTS (SELECT 1 FROM doctor_payouts WHERE idempotency_key = NEW.idempotency_key) THEN
      RAISE(ABORT, 'Replacing existing payouts is forbidden')
  END;
END;

CREATE TRIGGER doctor_payouts_before_update
BEFORE UPDATE ON doctor_payouts
BEGIN
  SELECT CASE
    WHEN NEW.id IS NOT OLD.id
      OR NEW.reference COLLATE BINARY IS NOT OLD.reference
      OR NEW.idempotency_key IS NOT OLD.idempotency_key
      OR NEW.branch_id IS NOT OLD.branch_id
      OR NEW.doctor_id IS NOT OLD.doctor_id
      OR NEW.for_date IS NOT OLD.for_date
      OR NEW.amount IS NOT OLD.amount
      OR NEW.method IS NOT OLD.method
      OR NEW.created_by IS NOT OLD.created_by
      OR NEW.created_at IS NOT OLD.created_at THEN
      RAISE(ABORT, 'Payout financial and identity fields are immutable')
    WHEN OLD.reversed_at IS NOT NULL THEN
      RAISE(ABORT, 'Reversed payouts cannot be modified')
    WHEN NEW.reversed_at IS NULL
      OR NEW.reversed_by IS NULL
      OR NEW.reversal_reason IS NULL
      OR length(trim(NEW.reversal_reason)) = 0 THEN
      RAISE(ABORT, 'Reversing a payout requires reversed_at, reversed_by, and non-blank reversal_reason')
    WHEN unixepoch(NEW.reversed_at) IS NULL
      OR unixepoch(OLD.created_at) IS NULL
      OR unixepoch(NEW.reversed_at) < unixepoch(OLD.created_at) THEN
      RAISE(ABORT, 'Payout reversed_at cannot be earlier than created_at')
  END;
END;

CREATE TRIGGER doctor_payouts_before_delete
BEFORE DELETE ON doctor_payouts
BEGIN
  SELECT RAISE(ABORT, 'Payouts cannot be deleted');
END;

-- 3. Rebuild counters table to allow 'payout' while preserving existing rows and triggers.
CREATE TABLE counters_new (
  branch_id INTEGER NOT NULL
    REFERENCES branches(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  entity TEXT NOT NULL
    CHECK (entity IN ('reservation', 'transaction', 'payout')),
  year INTEGER NOT NULL
    CHECK (year >= 2000 AND year <= 9999),
  last_number INTEGER NOT NULL
    CHECK (last_number >= 0),
  PRIMARY KEY (branch_id, entity, year)
) STRICT;

INSERT INTO counters_new (branch_id, entity, year, last_number)
SELECT branch_id, entity, year, last_number
FROM counters;

DROP TABLE counters;

ALTER TABLE counters_new RENAME TO counters;

CREATE TRIGGER counters_before_update
BEFORE UPDATE ON counters
BEGIN
  SELECT CASE
    WHEN NEW.branch_id IS NOT OLD.branch_id
      OR NEW.entity IS NOT OLD.entity
      OR NEW.year IS NOT OLD.year THEN
      RAISE(ABORT, 'Counter primary key cannot be modified')
    WHEN NEW.last_number < OLD.last_number THEN
      RAISE(ABORT, 'counters.last_number cannot decrease')
  END;
END;

CREATE TRIGGER counters_before_delete
BEFORE DELETE ON counters
BEGIN
  SELECT RAISE(ABORT, 'Counters cannot be deleted');
END;

-- 4. Extend branches.code immutability lock to cover doctor_payouts (single trigger).
DROP TRIGGER branches_guard_code_before_update;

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
        OR EXISTS (SELECT 1 FROM doctor_payouts WHERE branch_id = OLD.id)
      ) THEN
      RAISE(ABORT, 'branches.code is immutable once reservations, transactions, or payouts reference the branch')
  END;
END;
