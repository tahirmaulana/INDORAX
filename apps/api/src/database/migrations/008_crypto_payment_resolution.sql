BEGIN;

ALTER TABLE crypto_payments
  ADD COLUMN resolution_transaction_hash text;
ALTER TABLE crypto_payments
  ADD COLUMN refund_transaction_hash text;
ALTER TABLE crypto_payments
  ADD COLUMN refund_claim_transaction_hash text;

ALTER TABLE crypto_payments
  DROP CONSTRAINT crypto_payments_status_check;

ALTER TABLE crypto_payments
  ADD CONSTRAINT crypto_payments_status_check CHECK (
    status = ANY (ARRAY[
      'CHECKOUT_PENDING'::text,
      'AWAITING_LOCK'::text,
      'LOCK_PENDING'::text,
      'CREDIT_PENDING'::text,
      'REFUND_PENDING'::text,
      'REFUND_CLAIMABLE'::text,
      'PAYOUT_PENDING'::text,
      'RESOLUTION_PENDING'::text,
      'COMPLETED'::text,
      'REFUNDED'::text,
      'FAILED'::text
    ])
  );

DROP INDEX crypto_payments_pending_idx;
CREATE INDEX crypto_payments_pending_idx
  ON crypto_payments(status, updated_at)
  WHERE status IN (
    'CHECKOUT_PENDING',
    'LOCK_PENDING',
    'CREDIT_PENDING',
    'REFUND_PENDING',
    'REFUND_CLAIMABLE',
    'PAYOUT_PENDING',
    'RESOLUTION_PENDING'
  );

COMMIT;
