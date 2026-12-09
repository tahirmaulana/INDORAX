BEGIN;

CREATE TABLE crypto_payments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  dynamic_user_id text NOT NULL,
  customer_email text NOT NULL,
  idempotency_key text NOT NULL,
  merchant_qr text NOT NULL,
  fiat_amount bigint NOT NULL,
  asset_amount numeric(78, 0) NOT NULL,
  rate_numerator numeric(78, 0) NOT NULL,
  rate_denominator numeric(78, 0) NOT NULL,
  rate_expires_at bigint NOT NULL,
  funding_wallet text NOT NULL,
  authorization_signer text NOT NULL,
  checkout_id uuid,
  checkout_url text,
  dooit_payment_id text,
  dasp_terms jsonb,
  authorization_payload jsonb,
  funding_authorization jsonb,
  customer_authorization_signature text,
  lock_transaction_hash text,
  withdrawal_id uuid REFERENCES idr_withdrawals(id) ON DELETE RESTRICT,
  merchant_transaction_id uuid,
  status text NOT NULL DEFAULT 'CHECKOUT_PENDING',
  failure_reason text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  CONSTRAINT crypto_payments_pkey PRIMARY KEY (id),
  CONSTRAINT crypto_payments_account_idempotency_unique UNIQUE (account_id, idempotency_key),
  CONSTRAINT crypto_payments_amounts_positive CHECK (fiat_amount > 0 AND asset_amount > 0),
  CONSTRAINT crypto_payments_idempotency_key_length CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  CONSTRAINT crypto_payments_status_check CHECK (
    status = ANY (ARRAY[
      'CHECKOUT_PENDING'::text,
      'AWAITING_LOCK'::text,
      'LOCK_PENDING'::text,
      'CREDIT_PENDING'::text,
      'PAYOUT_PENDING'::text,
      'COMPLETED'::text,
      'FAILED'::text
    ])
  ),
  CONSTRAINT crypto_payments_completion_check
    CHECK ((status = 'COMPLETED' AND completed_at IS NOT NULL) OR (status <> 'COMPLETED' AND completed_at IS NULL)),
  CONSTRAINT crypto_payments_failure_check
    CHECK ((status = 'FAILED' AND failure_reason IS NOT NULL) OR (status <> 'FAILED' AND failure_reason IS NULL))
);

CREATE INDEX crypto_payments_account_created_idx
  ON crypto_payments(account_id, created_at DESC);

CREATE INDEX crypto_payments_pending_idx
  ON crypto_payments(status, updated_at)
  WHERE status IN ('CHECKOUT_PENDING', 'LOCK_PENDING', 'CREDIT_PENDING', 'PAYOUT_PENDING');

COMMIT;
