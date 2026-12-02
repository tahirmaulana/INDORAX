BEGIN;

CREATE TABLE conversions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  account_id uuid NOT NULL,
  direction text NOT NULL,
  idr_amount bigint NOT NULL,
  usdc_amount_atomic numeric(78, 0) NOT NULL,
  rate_snapshot bigint NOT NULL,
  status text NOT NULL,
  source_tx_hash text,
  payout_tx_hash text,
  idempotency_key text NOT NULL,
  failure_reason text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  completed_at timestamp with time zone,
  CONSTRAINT conversions_pkey PRIMARY KEY (id),
  CONSTRAINT conversions_account_id_fkey FOREIGN KEY (account_id)
    REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT conversions_direction_check CHECK (
    direction = ANY (ARRAY['IDR_TO_USDC'::text, 'USDC_TO_IDR'::text])
  ),
  CONSTRAINT conversions_idr_amount_check CHECK (idr_amount > 0),
  CONSTRAINT conversions_usdc_amount_atomic_check CHECK (
    usdc_amount_atomic > 0
  ),
  CONSTRAINT conversions_rate_snapshot_check CHECK (rate_snapshot > 0),
  CONSTRAINT conversions_status_check CHECK (
    status = ANY (
      ARRAY['PENDING'::text, 'PROCESSING'::text, 'COMPLETED'::text, 'FAILED'::text]
    )
  ),
  CONSTRAINT conversions_source_tx_hash_format CHECK (
    source_tx_hash IS NULL OR source_tx_hash ~ '^0x[0-9a-fA-F]{64}$'
  ),
  CONSTRAINT conversions_payout_tx_hash_format CHECK (
    payout_tx_hash IS NULL OR payout_tx_hash ~ '^0x[0-9a-fA-F]{64}$'
  ),
  CONSTRAINT conversions_direction_hash_check CHECK (
    (direction = 'USDC_TO_IDR'::text AND source_tx_hash IS NOT NULL AND payout_tx_hash IS NULL)
    OR (direction = 'IDR_TO_USDC'::text AND source_tx_hash IS NULL)
  ),
  CONSTRAINT conversions_completed_at_check CHECK (
    (status = 'COMPLETED'::text AND completed_at IS NOT NULL)
    OR (status <> 'COMPLETED'::text AND completed_at IS NULL)
  )
);

ALTER TABLE idr_ledger_entries
  ADD CONSTRAINT idr_ledger_entries_conversion_id_fkey
  FOREIGN KEY (conversion_id) REFERENCES conversions(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX conversions_account_idempotency_unique
  ON conversions USING btree (account_id, idempotency_key);

CREATE UNIQUE INDEX conversions_source_tx_hash_unique
  ON conversions USING btree (lower(source_tx_hash))
  WHERE source_tx_hash IS NOT NULL;

CREATE UNIQUE INDEX conversions_payout_tx_hash_unique
  ON conversions USING btree (lower(payout_tx_hash))
  WHERE payout_tx_hash IS NOT NULL;

CREATE INDEX conversions_account_created_at_idx
  ON conversions USING btree (account_id, created_at DESC);

CREATE INDEX conversions_status_created_at_idx
  ON conversions USING btree (status, created_at)
  WHERE status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text]);

COMMIT;
