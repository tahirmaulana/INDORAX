BEGIN;

ALTER TABLE conversions
  ADD COLUMN tax_amount_idr bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_rate_bps integer NOT NULL DEFAULT 0,
  ADD COLUMN tax_type text NULL;

ALTER TABLE conversions
  ADD CONSTRAINT conversions_tax_amount_idr_check CHECK (tax_amount_idr >= 0),
  ADD CONSTRAINT conversions_tax_rate_bps_check CHECK (
    tax_rate_bps >= 0 AND tax_rate_bps <= 10000
  ),
  ADD CONSTRAINT conversions_tax_type_check CHECK (
    tax_type IS NULL OR tax_type = ANY (ARRAY['PPH22_FINAL'::text, 'PPN'::text])
  );

COMMIT;
