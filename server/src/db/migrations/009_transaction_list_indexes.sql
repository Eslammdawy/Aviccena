-- Step 4.3: Covering and filter indexes for GET /api/transactions list and summary queries.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).

CREATE INDEX idx_transactions_branch_date_summary
  ON transactions(
    branch_id,
    business_date,
    doctor_id,
    payment_method,
    voided_at,
    amount,
    clinic_amount,
    platform_amount,
    doctor_amount
  );

CREATE INDEX idx_transactions_branch_method_date
  ON transactions(branch_id, payment_method, business_date);
