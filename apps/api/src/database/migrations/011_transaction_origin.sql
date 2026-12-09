BEGIN;

ALTER TABLE conversions
  ADD COLUMN origin text NOT NULL DEFAULT 'INDORAX',
  ADD CONSTRAINT conversions_origin_check
    CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text]));

ALTER TABLE idr_deposits
  ADD COLUMN origin text NOT NULL DEFAULT 'INDORAX',
  ADD CONSTRAINT idr_deposits_origin_check
    CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text]));

ALTER TABLE idr_withdrawals
  ADD COLUMN origin text NOT NULL DEFAULT 'INDORAX',
  ADD CONSTRAINT idr_withdrawals_origin_check
    CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text]));

COMMIT;
