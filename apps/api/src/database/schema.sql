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
  "entry_type" text NOT NULL,
  "amount" bigint NOT NULL,
  "available_balance_after" bigint NOT NULL,
  "reserved_balance_after" bigint NOT NULL,
  "reference_key" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "idr_ledger_entries_amount_check" CHECK (amount > 0),
  CONSTRAINT "idr_ledger_entries_available_balance_after_check" CHECK (available_balance_after >= 0),
  CONSTRAINT "idr_ledger_entries_entry_type_check" CHECK (entry_type = ANY (ARRAY['INITIAL_CREDIT'::text, 'RESERVE'::text, 'RELEASE'::text, 'DEBIT'::text, 'CREDIT'::text])),
  CONSTRAINT "idr_ledger_entries_pkey" PRIMARY KEY (id),
  CONSTRAINT "idr_ledger_entries_reference_key_key" UNIQUE (reference_key),
  CONSTRAINT "idr_ledger_entries_reserved_balance_after_check" CHECK (reserved_balance_after >= 0)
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

ALTER TABLE ONLY idr_ledger_entries ADD CONSTRAINT "idr_ledger_entries_wallet_id_fkey" FOREIGN KEY (wallet_id) REFERENCES idr_wallets(id) ON DELETE RESTRICT;
ALTER TABLE ONLY idr_wallets ADD CONSTRAINT "idr_wallets_account_id_fkey" FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_created_event_id_fkey" FOREIGN KEY (created_event_id) REFERENCES dynamic_webhook_events(event_id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_owner_account_id_fkey" FOREIGN KEY (owner_account_id) REFERENCES accounts(id) ON DELETE RESTRICT;
ALTER TABLE ONLY treasury_delegations ADD CONSTRAINT "treasury_delegations_revoked_event_id_fkey" FOREIGN KEY (revoked_event_id) REFERENCES dynamic_webhook_events(event_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX accounts_wallet_address_unique_ci ON public.accounts USING btree (lower(embedded_wallet_address));
CREATE INDEX dynamic_webhook_events_name_created_idx ON public.dynamic_webhook_events USING btree (event_name, created_at DESC);
CREATE INDEX idr_ledger_wallet_created_idx ON public.idr_ledger_entries USING btree (wallet_id, created_at DESC);
CREATE UNIQUE INDEX treasury_delegations_active_owner_unique ON public.treasury_delegations USING btree (owner_account_id) WHERE (status = 'ACTIVE'::text);
CREATE UNIQUE INDEX treasury_delegations_public_key_unique_ci ON public.treasury_delegations USING btree (lower(public_key));

COMMIT;
