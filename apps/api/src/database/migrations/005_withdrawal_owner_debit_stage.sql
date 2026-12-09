BEGIN;

ALTER TABLE idr_withdrawals
  ADD COLUMN owner_debited_at timestamp with time zone;

COMMIT;
