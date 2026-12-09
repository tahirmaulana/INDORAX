BEGIN;

ALTER TABLE crypto_payments
  ALTER COLUMN authorization_signer DROP NOT NULL;

UPDATE crypto_payments
SET status = 'FAILED',
  failure_reason = 'DASP_USER_AUTHORIZATION_PROTOCOL_CHANGE',
  updated_at = NOW()
WHERE status = 'AWAITING_LOCK'
  AND funding_authorization IS NULL;

COMMIT;
