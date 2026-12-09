BEGIN;

CREATE TABLE idr_withdrawals (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  account_id uuid NOT NULL,
  owner_account_id uuid NOT NULL,
  customer_email text NOT NULL,
  amount bigint NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamp with time zone NOT NULL DEFAULT now(),
  lease_until timestamp with time zone,
  last_error text,
  failure_reason text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  CONSTRAINT idr_withdrawals_pkey PRIMARY KEY (id),
  CONSTRAINT idr_withdrawals_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT idr_withdrawals_owner_account_id_fkey
    FOREIGN KEY (owner_account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT idr_withdrawals_distinct_accounts
    CHECK (account_id <> owner_account_id),
  CONSTRAINT idr_withdrawals_amount_positive CHECK (amount > 0),
  CONSTRAINT idr_withdrawals_idempotency_key_length
    CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  CONSTRAINT idr_withdrawals_status_check
    CHECK (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'COMPLETED'::text, 'FAILED'::text])),
  CONSTRAINT idr_withdrawals_attempts_nonnegative CHECK (attempts >= 0),
  CONSTRAINT idr_withdrawals_completion_check
    CHECK ((status = 'COMPLETED' AND completed_at IS NOT NULL) OR (status <> 'COMPLETED' AND completed_at IS NULL)),
  CONSTRAINT idr_withdrawals_failure_check
    CHECK ((status = 'FAILED' AND failure_reason IS NOT NULL) OR (status <> 'FAILED' AND failure_reason IS NULL))
);

ALTER TABLE idr_ledger_entries
  ADD COLUMN withdrawal_id uuid;

ALTER TABLE idr_ledger_entries
  ADD CONSTRAINT idr_ledger_entries_withdrawal_id_fkey
  FOREIGN KEY (withdrawal_id) REFERENCES idr_withdrawals(id) ON DELETE RESTRICT;

ALTER TABLE idr_ledger_entries
  ADD CONSTRAINT idr_ledger_entries_single_operation_check
  CHECK (NOT (conversion_id IS NOT NULL AND withdrawal_id IS NOT NULL));

CREATE UNIQUE INDEX idr_withdrawals_account_idempotency_unique
  ON idr_withdrawals(account_id, idempotency_key);

CREATE INDEX idr_withdrawals_ready_idx
  ON idr_withdrawals(status, next_attempt_at, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX idr_withdrawals_account_created_idx
  ON idr_withdrawals(account_id, created_at DESC);

CREATE INDEX idr_ledger_withdrawal_idx
  ON idr_ledger_entries(withdrawal_id, created_at DESC)
  WHERE withdrawal_id IS NOT NULL;

COMMIT;
