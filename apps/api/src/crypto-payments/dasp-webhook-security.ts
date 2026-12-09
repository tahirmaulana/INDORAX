import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { verifyWebhookSignature, type WebhookEventType } from '@smartdooit/sdk';

const allowedEventTypes = new Set<WebhookEventType>([
  'payment.created',
  'payment.asset_terms_completed',
  'payment.user_authorized',
  'payment.locked',
  'payment.fiat_held',
  'payment.fact.accepted',
  'payment.resolved',
  'payment.claimable',
  'payment.reconciliation_required'
]);
const defaultEventTypes: WebhookEventType[] = [
  'payment.created',
  'payment.asset_terms_completed',
  'payment.user_authorized',
  'payment.locked'
];

export class DooitWebhookError extends Error {
  constructor(
    public readonly statusCode: 400 | 403 | 404 | 503,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function getEncryptionKey(): Buffer {
  const configured = process.env.DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY?.trim();
  if (!configured || !/^[0-9a-fA-F]{64}$/.test(configured)) {
    throw new DooitWebhookError(
      503,
      'DOOIT_WEBHOOK_ENCRYPTION_KEY_REQUIRED',
      'DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY must be configured as 32 bytes of hex'
    );
  }
  return Buffer.from(configured, 'hex');
}

export function assertDooitWebhookEncryptionConfigured(): void {
  getEncryptionKey();
}

export function encryptDooitWebhookSecret(secret: string): {
  ciphertext: string;
  iv: string;
  authTag: string;
} {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final()
  ]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64')
  };
}

export function decryptDooitWebhookSecret(input: {
  ciphertext: string;
  iv: string;
  authTag: string;
}): string {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    getEncryptionKey(),
    Buffer.from(input.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(input.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(input.ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

export function parseDooitWebhookEventTypes(value: unknown): WebhookEventType[] {
  const eventTypes = value === undefined ? defaultEventTypes : value;
  if (
    !Array.isArray(eventTypes) ||
    eventTypes.length === 0 ||
    eventTypes.some(
      (eventType) => typeof eventType !== 'string' || !allowedEventTypes.has(eventType as WebhookEventType)
    ) ||
    new Set(eventTypes).size !== eventTypes.length
  ) {
    throw new DooitWebhookError(
      400,
      'INVALID_WEBHOOK_EVENT_TYPES',
      'eventTypes must be a non-empty list of unique supported DOOIT events'
    );
  }
  return eventTypes as WebhookEventType[];
}

export function validateDooitWebhookEvent(value: unknown): value is {
  eventId: string;
  eventType: WebhookEventType;
  occurredAt: string;
  paymentId: string;
  data: Record<string, unknown>;
} {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const event = value as Record<string, unknown>;
  return (
    typeof event.eventId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.eventId) &&
    typeof event.eventType === 'string' &&
    allowedEventTypes.has(event.eventType as WebhookEventType) &&
    typeof event.occurredAt === 'string' &&
    Number.isFinite(Date.parse(event.occurredAt)) &&
    typeof event.paymentId === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(event.paymentId) &&
    event.data !== null &&
    typeof event.data === 'object' &&
    !Array.isArray(event.data)
  );
}

export async function verifyDooitWebhookSignature(input: {
  rawBody: string;
  timestamp: string;
  signature: string;
  secrets: readonly string[];
  now?: number;
}): Promise<boolean> {
  for (const secret of input.secrets) {
    if (
      await verifyWebhookSignature({
        secret,
        timestamp: input.timestamp,
        signature: input.signature,
        rawBody: input.rawBody,
        ...(input.now === undefined ? {} : { now: input.now })
      })
    ) {
      return true;
    }
  }
  return false;
}
