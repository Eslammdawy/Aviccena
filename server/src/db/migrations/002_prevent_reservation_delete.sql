-- Step 1.6: Block DELETE on reservations (cancel instead) and lock reservation identity fields.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Relies on PRAGMA recursive_triggers = ON (enforced by openDatabase()) so conflict-driven
-- row deletions from INSERT OR REPLACE and UPDATE OR REPLACE also fire reservations_before_delete.

CREATE TRIGGER reservations_before_delete
BEFORE DELETE ON reservations
BEGIN
  SELECT RAISE(ABORT, 'Reservations cannot be deleted; cancel instead');
END;

CREATE TRIGGER reservations_lock_identity_before_update
BEFORE UPDATE ON reservations
BEGIN
  SELECT CASE
    WHEN NEW.id IS NOT OLD.id THEN
      RAISE(ABORT, 'reservations.id is immutable')
    WHEN NEW.reference IS NULL
      OR OLD.reference IS NULL
      OR NEW.reference COLLATE BINARY != OLD.reference COLLATE BINARY THEN
      RAISE(ABORT, 'reservations.reference is immutable')
  END;
END;
