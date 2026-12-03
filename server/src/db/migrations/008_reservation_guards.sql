-- Step 3.3: Reservation & transaction DB guards (immutable branch/doctor/created_by,
-- final cancelled status, prevent cancelling with active payment, prevent billing cancelled reservation).
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).
-- Does not edit applied migrations 001-007 and does not rewrite existing data.
-- Relies on PRAGMA recursive_triggers = ON (enforced by openDatabase()) so conflict-driven
-- row deletions from INSERT OR REPLACE and UPDATE OR REPLACE continue firing BEFORE DELETE triggers.
-- Existing triggers already lock reservations.id, reservations.reference, created_at, and updated_at.
-- Intentionally leaves patient_name, phone, date, time, and room editable for future steps.

-- 1. Lock reservations.branch_id, reservations.doctor_id, and reservations.created_by on UPDATE.
CREATE TRIGGER reservations_lock_immutable_fields_before_update
BEFORE UPDATE ON reservations
BEGIN
  SELECT CASE
    WHEN NEW.branch_id IS NOT OLD.branch_id THEN
      RAISE(ABORT, 'reservations.branch_id is immutable')
    WHEN NEW.doctor_id IS NOT OLD.doctor_id THEN
      RAISE(ABORT, 'reservations.doctor_id is immutable')
    WHEN NEW.created_by IS NOT OLD.created_by THEN
      RAISE(ABORT, 'reservations.created_by is immutable')
  END;
END;

-- 2. Cancelled reservations are final: block any status change out of 'cancelled'.
CREATE TRIGGER reservations_cancelled_final_before_update
BEFORE UPDATE ON reservations
BEGIN
  SELECT CASE
    WHEN OLD.status = 'cancelled' AND NEW.status IS NOT OLD.status THEN
      RAISE(ABORT, 'Cancelled reservations are final')
  END;
END;

-- 3. Block cancelling a reservation while any non-voided transaction references it.
CREATE TRIGGER reservations_prevent_cancel_with_payment_before_update
BEFORE UPDATE ON reservations
BEGIN
  SELECT CASE
    WHEN NEW.status = 'cancelled'
      AND OLD.status IS NOT 'cancelled'
      AND EXISTS (
        SELECT 1
        FROM transactions
        WHERE reservation_id = OLD.id
          AND voided_at IS NULL
      ) THEN
      RAISE(ABORT, 'Cannot cancel a reservation with an active payment')
  END;
END;

-- 4. Block inserting a transaction whose reservation_id refers to a cancelled reservation.
CREATE TRIGGER transactions_prevent_cancelled_reservation_before_insert
BEFORE INSERT ON transactions
BEGIN
  SELECT CASE
    WHEN NEW.reservation_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM reservations
        WHERE id = NEW.reservation_id
          AND status = 'cancelled'
      ) THEN
      RAISE(ABORT, 'Cannot create a transaction for a cancelled reservation')
  END;
END;
