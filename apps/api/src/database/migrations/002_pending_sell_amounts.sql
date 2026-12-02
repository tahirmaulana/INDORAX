BEGIN;

ALTER TABLE conversions
  ALTER COLUMN idr_amount DROP NOT NULL,
  ALTER COLUMN usdc_amount_atomic DROP NOT NULL;

ALTER TABLE conversions
  ADD CONSTRAINT conversions_completed_amounts_check CHECK (
    status <> 'COMPLETED'::text
    OR (idr_amount IS NOT NULL AND usdc_amount_atomic IS NOT NULL)
  );

COMMIT;
