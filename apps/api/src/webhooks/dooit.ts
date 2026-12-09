import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from 'hono';
import {
  DooitOperationError,
  getDooitWebhookManagementKit,
  listDaspPaymentEvents
} from '../crypto-payments/dasp-operations.js';
import { createDaspKit } from '../crypto-payments/dasp.js';
import {
  assertDooitWebhookEncryptionConfigured,
  decryptDooitWebhookSecret,
  DooitWebhookError,
  encryptDooitWebhookSecret,
  parseDooitWebhookEventTypes,
  validateDooitWebhookEvent,
  verifyDooitWebhookSignature
} from '../crypto-payments/dasp-webhook-security.js';
import { database } from '../database/client.js';

const webhookPath = '/api/webhooks/dooit';

function getPublicWebhookUrl(): string {
  const configured = process.env.DOOIT_WEBHOOK_PUBLIC_URL?.trim();
  if (!configured) {
    throw new DooitWebhookError(
      503,
      'DOOIT_WEBHOOK_PUBLIC_URL_REQUIRED',
      `DOOIT_WEBHOOK_PUBLIC_URL must be configured as a public HTTPS URL ending in ${webhookPath}`
    );
  }
  try {
    const url = new URL(configured);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      !hostname.includes('.') ||
      isIP(hostname) !== 0 ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      url.username ||
      url.password ||
      url.pathname !== webhookPath ||
      url.search ||
      url.hash
    ) {
      throw new Error('invalid URL');
    }
    return url.toString();
  } catch {
    throw new DooitWebhookError(
      503,
      'DOOIT_WEBHOOK_PUBLIC_URL_INVALID',
      `DOOIT_WEBHOOK_PUBLIC_URL must be a public HTTPS URL ending in ${webhookPath}`
    );
  }
}

export async function listDooitWebhookEndpoints() {
  const [remote, stored] = await Promise.all([
    getDooitWebhookManagementKit().listWebhookEndpoints(),
    database.query<{ endpoint_id: string }>(
      'SELECT endpoint_id FROM dooit_webhook_endpoints WHERE disabled_at IS NULL'
    )
  ]);
  const locallyManaged = new Set(stored.rows.map((row) => row.endpoint_id));
  return {
    data: remote.data.map((endpoint) => ({
      ...endpoint,
      signingSecretStored: locallyManaged.has(endpoint.endpointId)
    }))
  };
}

export async function createDooitWebhookEndpoint(
  eventTypes: string[],
  idempotencyKey: string
) {
  const url = getPublicWebhookUrl();
  assertDooitWebhookEncryptionConfigured();
  const kit = getDooitWebhookManagementKit();
  const endpoint = await kit.createWebhookEndpoint(
    {
      url,
      eventTypes: parseDooitWebhookEventTypes(eventTypes)
    },
    idempotencyKey
  );
  const encrypted = encryptDooitWebhookSecret(endpoint.signingSecret);
  try {
    await database.query(
      `
        INSERT INTO dooit_webhook_endpoints (
          endpoint_id, url, event_types, secret_ciphertext, secret_iv, secret_auth_tag
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (endpoint_id) DO UPDATE
        SET url = EXCLUDED.url,
            event_types = EXCLUDED.event_types,
            secret_ciphertext = EXCLUDED.secret_ciphertext,
            secret_iv = EXCLUDED.secret_iv,
            secret_auth_tag = EXCLUDED.secret_auth_tag,
            disabled_at = NULL
      `,
      [
        endpoint.endpointId,
        endpoint.url,
        endpoint.eventTypes,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag
      ]
    );
  } catch (error) {
    try {
      await kit.disableWebhookEndpoint(
        endpoint.endpointId,
        `indorax-webhook-cleanup:${randomBytes(16).toString('hex')}`
      );
    } catch (cleanupError) {
      console.error('[indoraxx-api] DOOIT webhook endpoint cleanup failed', {
        persistenceError: error,
        cleanupError
      });
      throw new DooitWebhookError(
        503,
        'DOOIT_WEBHOOK_CLEANUP_FAILED',
        'Webhook secret persistence failed and the remote endpoint could not be disabled'
      );
    }
    throw error;
  }
  const { signingSecret: _signingSecret, ...metadata } = endpoint;
  return { ...metadata, signingSecretStored: true };
}

export async function disableDooitWebhookEndpoint(endpointId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(endpointId)) {
    throw new DooitWebhookError(400, 'INVALID_WEBHOOK_ENDPOINT_ID', 'endpointId must be a UUID');
  }
  const endpoint = await getDooitWebhookManagementKit().disableWebhookEndpoint(
    endpointId,
    `indorax-webhook-disable:${endpointId}`
  );
  await database.query(
    'UPDATE dooit_webhook_endpoints SET disabled_at = NOW() WHERE endpoint_id = $1',
    [endpointId]
  );
  return endpoint;
}

interface StoredWebhookSecret {
  endpoint_id: string;
  event_types: string[];
  secret_ciphertext: string;
  secret_iv: string;
  secret_auth_tag: string;
}

export async function handleDooitWebhook(context: Context): Promise<Response> {
  context.header('Cache-Control', 'no-store');
  const rawBody = await context.req.text();
  if (Buffer.byteLength(rawBody, 'utf8') > 64 * 1024) {
    return context.json({ error: 'Webhook payload is too large' }, 413);
  }
  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return context.json({ error: 'Invalid webhook JSON' }, 400);
  }
  const eventId = context.req.header('x-dooit-event-id');
  const timestamp = context.req.header('x-dooit-timestamp');
  const signature = context.req.header('x-dooit-signature');
  if (
    !validateDooitWebhookEvent(event) ||
    !eventId ||
    eventId !== event.eventId ||
    !timestamp ||
    !signature
  ) {
    return context.json({ error: 'Invalid DOOIT webhook envelope' }, 400);
  }

  let secrets: StoredWebhookSecret[];
  try {
    const result = await database.query<StoredWebhookSecret>(
      `
        SELECT endpoint_id, event_types, secret_ciphertext, secret_iv, secret_auth_tag
        FROM dooit_webhook_endpoints
        WHERE disabled_at IS NULL
      `
    );
    secrets = result.rows;
    if (secrets.length === 0) {
      return context.json({ error: 'No active DOOIT webhook endpoint is configured' }, 503);
    }
  } catch (error) {
    console.error('[indoraxx-api] DOOIT webhook secret lookup failed', error);
    return context.json({ error: 'DOOIT webhook receiver is not configured' }, 503);
  }

  let verified = false;
  try {
    const signingSecrets = secrets
      .filter((stored) => stored.event_types.includes(event.eventType))
      .map((stored) =>
        decryptDooitWebhookSecret({
          ciphertext: stored.secret_ciphertext,
          iv: stored.secret_iv,
          authTag: stored.secret_auth_tag
        })
      );
    verified = await verifyDooitWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secrets: signingSecrets
    });
  } catch (error) {
    console.error('[indoraxx-api] DOOIT webhook verification configuration failed', error);
    return context.json({ error: 'DOOIT webhook receiver is not configured' }, 503);
  }
  if (!verified) {
    return context.json({ error: 'Invalid DOOIT webhook signature' }, 401);
  }

  const paymentId = (event as { paymentId: string }).paymentId;
  const eventType = (event as { eventType: string }).eventType;
  const dooitEventId = (event as { eventId: string }).eventId;
  try {
    const acknowledgedEvents = await listDaspPaymentEvents(
      createDaspKit(),
      paymentId
    );
    if (
      !acknowledgedEvents.some(
        (acknowledged) =>
          acknowledged.eventId === dooitEventId &&
          acknowledged.eventType === eventType &&
          acknowledged.occurredAt === event.occurredAt &&
          isDeepStrictEqual(acknowledged.payload, event.data)
      )
    ) {
      return context.json(
        { error: 'DOOIT has not acknowledged this webhook in the payment event history' },
        503
      );
    }
    const inserted = await database.query(
      `
        INSERT INTO dooit_webhook_events (
          event_id, payment_id, event_type, occurred_at, event_payload, received_at
        )
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `,
      [dooitEventId, paymentId, eventType, event.occurredAt, JSON.stringify(event.data)]
    );
    if (inserted.rowCount === 0) {
      const duplicate = await database.query<{
        payment_id: string;
        event_type: string;
        occurred_at: Date;
        event_payload: Record<string, unknown>;
      }>(
        `
          SELECT payment_id, event_type, occurred_at, event_payload
          FROM dooit_webhook_events
          WHERE event_id = $1
        `,
        [dooitEventId]
      );
      const prior = duplicate.rows[0];
      if (
        !prior ||
        prior.payment_id !== paymentId ||
        prior.event_type !== eventType ||
        prior.occurred_at.toISOString() !== event.occurredAt ||
        !isDeepStrictEqual(prior.event_payload, event.data)
      ) {
        return context.json({ error: 'DOOIT webhook event ID conflicts with a prior event' }, 409);
      }
    }
    return context.json({
      received: true,
      duplicate: inserted.rowCount === 0
    });
  } catch (error) {
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] DOOIT webhook acknowledgement failed', error);
    return context.json({ error: 'DOOIT webhook acknowledgement could not be verified' }, 503);
  }
}
