BEGIN;

UPDATE conversions
SET
  status = 'FAILED',
  failure_reason = 'Pending testnet sell was reset by operator',
  updated_at = NOW()
WHERE direction = 'USDC_TO_IDR'
  AND status = 'PENDING';

COMMIT;
