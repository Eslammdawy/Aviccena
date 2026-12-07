-- Step 5.1: Covering index for GET /api/reports/revenue date-range queries across all branches.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).

CREATE INDEX idx_transactions_business_date_report
  ON transactions(
    business_date,
    branch_id,
    doctor_id,
    payment_method,
    patient_source,
    voided_at,
    amount,
    clinic_amount,
    platform_amount,
    doctor_amount
  );
