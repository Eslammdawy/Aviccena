-- Step 5.2: Covering index for GET /api/reports/payout-balances date-range queries across all branches.
-- Note: Executed inside a transaction by the migration runner (no BEGIN/COMMIT here).

CREATE INDEX idx_doctor_payouts_for_date_report
  ON doctor_payouts(
    for_date,
    branch_id,
    doctor_id,
    reversed_at,
    amount
  );
