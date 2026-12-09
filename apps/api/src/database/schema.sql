-- Schema-only snapshot generated from the current Neon database.
-- No table rows or connection details are included.
BEGIN;
CREATE SCHEMA IF NOT EXISTS public;
SET search_path = public, pg_catalog;
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE public."accounts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "dynamic_user_id" text NOT NULL,
  "email" text,
  "role" text NOT NULL,
  "embedded_wallet_address" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "accounts_dynamic_user_id_key" UNIQUE (dynamic_user_id),
  CONSTRAINT "accounts_pkey" PRIMARY KEY (id),
  CONSTRAINT "accounts_role_check" CHECK (role = ANY (ARRAY['OWNER'::text, 'USER'::text])),
  CONSTRAINT "accounts_wallet_address_format" CHECK (embedded_wallet_address ~ '^0x[0-9a-fA-F]{40}$'::text)
);

CREATE TABLE public."conversions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL,
  "origin" text DEFAULT 'INDORAX'::text NOT NULL,
  "direction" text NOT NULL,
  "idr_amount" bigint,
  "usdc_amount_atomic" numeric(78, 0),
  "rate_snapshot" bigint NOT NULL,
  "tax_amount_idr" bigint DEFAULT 0 NOT NULL,
  "tax_rate_bps" integer DEFAULT 0 NOT NULL,
  "tax_type" text,
  "status" text NOT NULL,
  "source_tx_hash" text,
  "payout_tx_hash" text,
  "idempotency_key" text NOT NULL,
  "expected_usdc_amount_atomic" numeric(78, 0),
  "sell_intent_expires_at" timestamp with time zone,
  "sell_intent_snapshot_at" text,
  "sell_intent_created_block" bigint,
  "sell_intent_scanned_block" bigint,
  "failure_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  CONSTRAINT "conversions_pkey" PRIMARY KEY (id),
  CONSTRAINT "conversions_origin_check" CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text])),
  CONSTRAINT "conversions_direction_check" CHECK (direction = ANY (ARRAY['IDR_TO_USDC'::text, 'USDC_TO_IDR'::text])),
  CONSTRAINT "conversions_idr_amount_check" CHECK (idr_amount > 0),
  CONSTRAINT "conversions_usdc_amount_atomic_check" CHECK (usdc_amount_atomic > 0),
  CONSTRAINT "conversions_rate_snapshot_check" CHECK (rate_snapshot > 0),
  CONSTRAINT "conversions_tax_amount_idr_check" CHECK (tax_amount_idr >= 0),
  CONSTRAINT "conversions_tax_rate_bps_check" CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
  CONSTRAINT "conversions_tax_type_check" CHECK (tax_type IS NULL OR tax_type = ANY (ARRAY['PPH22_FINAL'::text, 'PPN'::text])),
  CONSTRAINT "conversions_status_check" CHECK (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'COMPLETED'::text, 'FAILED'::text])),
  CONSTRAINT "conversions_source_tx_hash_format" CHECK (source_tx_hash IS NULL OR source_tx_hash ~ '^0x[0-9a-fA-F]{64}$'::text),
  CONSTRAINT "conversions_payout_tx_hash_format" CHECK (payout_tx_hash IS NULL OR payout_tx_hash ~ '^0x[0-9a-fA-F]{64}$'::text),
  CONSTRAINT "conversions_expected_usdc_amount_check" CHECK (expected_usdc_amount_atomic IS NULL OR expected_usdc_amount_atomic > 0),
  CONSTRAINT "conversions_direction_hash_check" CHECK (
    direction = 'USDC_TO_IDR'::text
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
    OR direction = 'IDR_TO_USDC'::text
    AND source_tx_hash IS NULL
    AND expected_usdc_amount_atomic IS NULL
    AND sell_intent_expires_at IS NULL
    AND sell_intent_snapshot_at IS NULL
    AND sell_intent_created_block IS NULL
    AND sell_intent_scanned_block IS NULL
  ),
  CONSTRAINT "conversions_completed_at_check" CHECK (status = 'COMPLETED'::text AND completed_at IS NOT NULL OR status <> 'COMPLETED'::text AND completed_at IS NULL),
  CONSTRAINT "conversions_completed_amounts_check" CHECK (status <> 'COMPLETED'::text OR idr_amount IS NOT NULL AND usdc_amount_atomic IS NOT NULL)
);

CREATE TABLE public."usdc_rate_snapshots" (
  "snapshot_at" text NOT NULL,
  "rate" bigint NOT NULL,
  "source_open_time" bigint NOT NULL,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "usdc_rate_snapshots_pkey" PRIMARY KEY (snapshot_at, rate),
  CONSTRAINT "usdc_rate_snapshots_rate_check" CHECK (rate > 0),
  CONSTRAINT "usdc_rate_snapshots_source_open_time_check" CHECK (source_open_time > 0)
);

CREATE TABLE public."idr_withdrawals" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL,
  "owner_account_id" uuid NOT NULL,
  "origin" text DEFAULT 'INDORAX'::text NOT NULL,
  "customer_email" text NOT NULL,
  "amount" bigint NOT NULL,
  "owner_debited_at" timestamp with time zone,
  "idempotency_key" text NOT NULL,
  "status" text DEFAULT 'PENDING'::text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_until" timestamp with time zone,
  "last_error" text,
  "failure_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  CONSTRAINT "idr_withdrawals_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT "idr_withdrawals_origin_check" CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text])),
  CONSTRAINT "idr_withdrawals_amount_positive" CHECK (amount > 0),
  CONSTRAINT "idr_withdrawals_attempts_nonnegative" CHECK (attempts >= 0),
  CONSTRAINT "idr_withdrawals_completion_check" CHECK (status = 'COMPLETED'::text AND completed_at IS NOT NULL OR status <> 'COMPLETED'::text AND completed_at IS NULL),
  CONSTRAINT "idr_withdrawals_distinct_accounts" CHECK (account_id <> owner_account_id),
  CONSTRAINT "idr_withdrawals_failure_check" CHECK (status = 'FAILED'::text AND failure_reason IS NOT NULL OR status <> 'FAILED'::text AND failure_reason IS NULL),
  CONSTRAINT "idr_withdrawals_idempotency_key_length" CHECK (length(idempotency_key) >= 1 AND length(idempotency_key) <= 128),
  CONSTRAINT "idr_withdrawals_owner_account_id_fkey" FOREIGN KEY (owner_account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT "idr_withdrawals_pkey" PRIMARY KEY (id),
  CONSTRAINT "idr_withdrawals_status_check" CHECK (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'COMPLETED'::text, 'FAILED'::text]))
);

CREATE TABLE public."dynamic_webhook_events" (
  "event_id" text NOT NULL,
  "message_id" text NOT NULL,
  "webhook_id" text NOT NULL,
  "event_name" text NOT NULL,
  "environment_id" text NOT NULL,
  "dynamic_user_id" text NOT NULL,
  "event_timestamp" timestamp with time zone NOT NULL,
  "processing_status" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "dynamic_webhook_events_message_id_key" UNIQUE (message_id),
  CONSTRAINT "dynamic_webhook_events_pkey" PRIMARY KEY (event_id),
  CONSTRAINT "dynamic_webhook_events_processing_status_check" CHECK (processing_status = ANY (ARRAY['PROCESSED'::text, 'IGNORED'::text]))
);

CREATE TABLE public."idr_ledger_entries" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "wallet_id" uuid NOT NULL,
  "conversion_id" uuid,
  "withdrawal_id" uuid,
  "deposit_id" uuid,
  "entry_type" text NOT NULL,
  "amount" bigint NOT NULL,
  "available_balance_after" bigint NOT NULL,
  "reserved_balance_after" bigint NOT NULL,
  "reference_key" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "idr_ledger_entries_amount_check" CHECK (amount > 0),
  CONSTRAINT "idr_ledger_entries_available_balance_after_check" CHECK (available_balance_after >= 0),
  CONSTRAINT "idr_ledger_entries_entry_type_check" CHECK (entry_type = ANY (ARRAY['INITIAL_CREDIT'::text, 'RESERVE'::text, 'RELEASE'::text, 'DEBIT'::text, 'CREDIT'::text])),
  CONSTRAINT "idr_ledger_entries_single_operation_check" CHECK (num_nonnulls(conversion_id, withdrawal_id, deposit_id) <= 1),
  CONSTRAINT "idr_ledger_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "idr_ledger_entries_reference_key_key" UNIQUE (reference_key),
  CONSTRAINT "idr_ledger_entries_reserved_balance_after_check" CHECK (reserved_balance_after >= 0),
  CONSTRAINT "idr_ledger_entries_withdrawal_id_fkey" FOREIGN KEY (withdrawal_id) REFERENCES idr_withdrawals(id) ON DELETE RESTRICT
);

CREATE TABLE public."idr_deposits" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL,
  "owner_account_id" uuid NOT NULL,
  "origin" text DEFAULT 'INDORAX'::text NOT NULL,
  "customer_email" text NOT NULL,
  "amount" bigint NOT NULL,
  "idempotency_key" text NOT NULL,
  "status" text DEFAULT 'PENDING'::text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_until" timestamp with time zone,
  "last_error" text,
  "failure_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone,
  CONSTRAINT "idr_deposits_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT "idr_deposits_origin_check" CHECK (origin = ANY (ARRAY['INDORAX'::text, 'CRYPTOPAY'::text])),
  CONSTRAINT "idr_deposits_amount_positive" CHECK (amount > 0),
  CONSTRAINT "idr_deposits_attempts_nonnegative" CHECK (attempts >= 0),
  CONSTRAINT "idr_deposits_completion_check" CHECK (status = 'COMPLETED'::text AND completed_at IS NOT NULL OR status <> 'COMPLETED'::text AND completed_at IS NULL),
  CONSTRAINT "idr_deposits_distinct_accounts" CHECK (account_id <> owner_account_id),
  CONSTRAINT "idr_deposits_failure_check" CHECK (status = 'FAILED'::text AND failure_reason IS NOT NULL OR status <> 'FAILED'::text AND failure_reason IS NULL),
  CONSTRAINT "idr_deposits_idempotency_key_length" CHECK (length(idempotency_key) >= 1 AND length(idempotency_key) <= 128),
  CONSTRAINT "idr_deposits_owner_account_id_fkey" FOREIGN KEY (owner_account_id) REFERENCES accounts(id) ON DELETE RESTRICT,
  CONSTRAINT "idr_deposits_pkey" PRIMARY KEY (id),
  CONSTRAINT "idr_deposits_status_check" CHECK (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'COMPLETED'::text, 'FAILED'::text]))
);

CREATE TABLE public."idr_wallets" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL,
  "available_balance" bigint DEFAULT 0 NOT NULL,
  "reserved_balance" bigint DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "idr_wallets_account_id_key" UNIQUE (account_id),
  CONSTRAINT "idr_wallets_available_balance_check" CHECK (available_balance >= 0),
  CONSTRAINT "idr_wallets_pkey" PRIMARY KEY (id),
  CONSTRAINT "idr_wallets_reserved_balance_check" CHECK (reserved_balance >= 0)
);

CREATE TABLE public."treasury_delegations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "owner_account_id" uuid NOT NULL,
  "dynamic_user_id" text NOT NULL,
  "wallet_id" text NOT NULL,
  "public_key" text NOT NULL,
  "chain" text NOT NULL,
  "status" text NOT NULL,
  "delegated_share_envelope" jsonb,
  "wallet_api_key_envelope" jsonb,
  "created_event_id" text NOT NULL,
  "revoked_event_id" text,
  "delegated_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "treasury_delegations_active_material_check" CHECK (status = 'ACTIVE'::text AND delegated_share_envelope IS NOT NULL AND wallet_api_key_envelope IS NOT NULL AND revoked_event_id IS NULL AND revoked_at IS NULL OR status = 'REVOKED'::text AND revoked_event_id IS NOT NULL AND revoked_at IS NOT NULL),
  CONSTRAINT "treasury_delegations_created_event_id_key" UNIQUE (created_event_id),
  CONSTRAINT "treasury_delegations_pkey" PRIMARY KEY (id),
  CONSTRAINT "treasury_delegations_public_key_format" CHECK (public_key ~ '^0x[0-9a-fA-F]{40}$'::text),
  CONSTRAINT "treasury_delegations_revoked_event_id_key" UNIQUE (revoked_event_id),
  CONSTRAINT "treasury_delegations_status_check" CHECK (status = ANY (ARRAY['ACTIVE'::text, 'REVOKED'::text])),
  CONSTRAINT "treasury_delegations_wallet_id_key" UNIQUE (wallet_id)
);

ALTER TABLE ONLY conversions ADD CONSTRAINT "conversions_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE ONLY idr_ledger_entries ADD CONSTRAINT "idr_ledger_entries_conversion_id_fkey" FOREIGN KEY (conversion_id) REFERENCES conversions(id) ON DELETE RESTRICT;
ALTER TABLE ONLY idr_ledger_entries ADD CONSTRAINT "idr_ledger_entries_deposit_id_fkey" FOREIGN KEY (deposit_id) REFERENCES idr_deposits(id) ON DELETE RESTRICT;
ALTER TABLE ONLY idr_ledger_entries ADD CONSTRAINT "idr_ledger_entries_wallet_id_fkey" FOREIGN KEY (wallet_id) REFERENCES idr_wallets(id) ON DELETE RESTRICT;
ALTER TABLE ONLY idr_wallets ADD CONSTRAINT "idr_wallets_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_created_event_id_fkey" FOREIGN KEY (created_event_id) REFERENCES dynamic_webhook_events(event_id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_owner_account_id_fkey" FOREIGN KEY (owner_account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_revoked_event_id_fkey" FOREIGN KEY (revoked_event_id) REFERENCES dynamic_webhook_events(event_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX accounts_wallet_address_unique_ci ON public.accounts USING btree (lower(embedded_wallet_address));
CREATE UNIQUE INDEX conversions_account_idempotency_unique ON public.conversions USING btree (account_id, idempotency_key);
CREATE INDEX conversions_account_created_at_idx ON public.conversions USING btree (account_id, created_at DESC);
CREATE UNIQUE INDEX conversions_payout_tx_hash_unique ON public.conversions USING btree (lower(payout_tx_hash)) WHERE (payout_tx_hash IS NOT NULL);
CREATE UNIQUE INDEX conversions_source_tx_hash_unique ON public.conversions USING btree (lower(source_tx_hash)) WHERE (source_tx_hash IS NOT NULL);
CREATE INDEX conversions_status_created_at_idx ON public.conversions USING btree (status, created_at) WHERE (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text]));
CREATE INDEX conversions_unlinked_sell_intents_idx ON public.conversions USING btree (created_at) WHERE (direction = 'USDC_TO_IDR'::text AND source_tx_hash IS NULL AND status = ANY (ARRAY['PENDING'::text, 'FAILED'::text]) AND sell_intent_expires_at IS NOT NULL);
CREATE INDEX usdc_rate_snapshots_published_at_idx ON public.usdc_rate_snapshots USING btree (published_at);
CREATE INDEX dynamic_webhook_events_name_created_idx ON public.dynamic_webhook_events USING btree (event_name, created_at DESC);
CREATE INDEX idr_ledger_wallet_created_idx ON public.idr_ledger_entries USING btree (wallet_id, created_at DESC);
CREATE INDEX idr_ledger_withdrawal_idx ON public.idr_ledger_entries USING btree (withdrawal_id, created_at DESC) WHERE (withdrawal_id IS NOT NULL);
CREATE INDEX idr_ledger_deposit_idx ON public.idr_ledger_entries USING btree (deposit_id, created_at DESC) WHERE (deposit_id IS NOT NULL);
CREATE INDEX idr_deposits_account_created_idx ON public.idr_deposits USING btree (account_id, created_at DESC);
CREATE UNIQUE INDEX idr_deposits_account_idempotency_unique ON public.idr_deposits USING btree (account_id, idempotency_key);
CREATE INDEX idr_deposits_ready_idx ON public.idr_deposits USING btree (status, next_attempt_at, created_at) WHERE (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text]));
CREATE INDEX idr_withdrawals_account_created_idx ON public.idr_withdrawals USING btree (account_id, created_at DESC);
CREATE UNIQUE INDEX idr_withdrawals_account_idempotency_unique ON public.idr_withdrawals USING btree (account_id, idempotency_key);
CREATE INDEX idr_withdrawals_ready_idx ON public.idr_withdrawals USING btree (status, next_attempt_at, created_at) WHERE (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text]));
CREATE UNIQUE INDEX treasury_delegations_active_owner_unique ON public.treasury_delegations USING btree (owner_account_id) WHERE (status = 'ACTIVE'::text);
CREATE UNIQUE INDEX treasury_delegations_public_key_unique_ci ON public.treasury_delegations USING btree (lower(public_key));

COMMIT;
