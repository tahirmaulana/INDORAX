BEGIN;

CREATE TABLE dooit_webhook_endpoints (
  endpoint_id uuid PRIMARY KEY,
  url text NOT NULL,
  event_types text[] NOT NULL,
  secret_ciphertext text NOT NULL,
  secret_iv text NOT NULL,
  secret_auth_tag text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  disabled_at timestamp with time zone
);

CREATE TABLE dooit_webhook_events (
  event_id uuid PRIMARY KEY,
  payment_id text NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamp with time zone NOT NULL,
  event_payload jsonb NOT NULL,
  received_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX dooit_webhook_events_payment_received_idx
  ON dooit_webhook_events(payment_id, received_at DESC);

COMMIT;
