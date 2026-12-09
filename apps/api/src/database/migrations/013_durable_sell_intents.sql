BEGIN;

CREATE TABLE usdc_rate_snapshots (
  snapshot_at text NOT NULL,
  rate bigint NOT NULL CHECK (rate > 0),
  source_open_time bigint NOT NULL CHECK (source_open_time > 0),
  published_at timestamp with time zone NOT NULL DEFAULT NOW(),
  PRIMARY KEY (snapshot_at, rate)
);

CREATE INDEX usdc_rate_snapshots_published_at_idx
  ON usdc_rate_snapshots (published_at);

ALTER TABLE conversions
  ADD COLUMN expected_usdc_amount_atomic numeric(78, 0),
  ADD COLUMN sell_intent_expires_at timestamp with time zone,
  ADD COLUMN sell_intent_snapshot_at text,
  ADD COLUMN sell_intent_created_block bigint,
  ADD COLUMN sell_intent_scanned_block bigint;

ALTER TABLE conversions
  ADD CONSTRAINT conversions_expected_usdc_amount_check
    CHECK (
      expected_usdc_amount_atomic IS NULL OR
      expected_usdc_amount_atomic > 0
    );

ALTER TABLE conversions
  DROP CONSTRAINT conversions_direction_hash_check,
  ADD CONSTRAINT conversions_direction_hash_check CHECK (
    (
      direction = 'USDC_TO_IDR'
      AND payout_tx_hash IS NULL
      AND (
        source_tx_hash IS NOT NULL
        OR (
          source_tx_hash IS NULL
          AND expected_usdc_amount_atomic IS NOT NULL
          AND sell_intent_expires_at IS NOT NULL
          AND sell_intent_snapshot_at IS NOT NULL
          AND sell_intent_created_block IS NOT NULL
          AND sell_intent_scanned_block IS NOT NULL
        )
      )
    )
    OR (
      direction = 'IDR_TO_USDC'
      AND source_tx_hash IS NULL
      AND expected_usdc_amount_atomic IS NULL
      AND sell_intent_expires_at IS NULL
      AND sell_intent_created_block IS NULL
      AND sell_intent_scanned_block IS NULL
    )
  );

CREATE INDEX conversions_unlinked_sell_intents_idx
  ON conversions (created_at)
  WHERE direction = 'USDC_TO_IDR'
    AND source_tx_hash IS NULL
    AND status IN ('PENDING', 'FAILED')
    AND sell_intent_expires_at IS NOT NULL;

COMMIT;
