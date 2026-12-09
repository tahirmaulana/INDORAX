import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import {
  eventLogHash,
  logHeadDigest,
  PartnerApiError,
  signDigest,
  USER_AUTHORIZATION_TRIGGERS
} from '@smartdooit/sdk';
import type { DaspKit } from '@smartdooit/dasp-kit';
import type { UserAuthorizationInput } from '@smartdooit/dasp-kit';
import {
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type TypedDataDefinition
} from 'viem';
import {
  createDaspPaymentSigner,
  deriveCryptoDaspExpiries,
  signDaspUserAuthorization
} from './dasp.js';
import {
  daspAuthorizationAcknowledgements,
  callDooitWithScope,
  requireDaspLifecycleAcknowledgements,
  runDooitSandboxFixture,
  verifyDooitPaymentLogHead,
  validateDooitCredentialInput
} from './dasp-operations.js';
import {
  decryptDooitWebhookSecret,
  encryptDooitWebhookSecret,
  parseDooitWebhookEventTypes,
  validateDooitWebhookEvent,
  verifyDooitWebhookSignature
} from './dasp-webhook-security.js';

const privateKey = `0x${'0'.repeat(63)}1`;
const signerAddress = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';
const authorization: UserAuthorizationInput = {
  paymentId: `0x${'1'.repeat(64)}`,
  termsDigest: `0x${'2'.repeat(64)}`,
  scopes: [
    {
      scope: 'WITHDRAWAL',
      recipient: 'PSP',
      destination: 'customer@example.test',
      amount: '10000',
      trigger: USER_AUTHORIZATION_TRIGGERS.WITHDRAWAL,
      expiry: '1900000000',
      nonce: '1'
    },
    {
      scope: 'PAYOUT',
      recipient: 'QRIS',
      destination: 'merchant',
      amount: '10000',
      trigger: USER_AUTHORIZATION_TRIGGERS.PAYOUT,
      expiry: '1900000000',
      nonce: '2'
    },
    {
      scope: 'PAYBACK',
      recipient: 'SEGREGATED',
      destination: 'SEGREGATED',
      amount: '10000',
      trigger: USER_AUTHORIZATION_TRIGGERS.PAYBACK,
      expiry: '1900000300',
      nonce: '3'
    }
  ]
};

test('DASP terms are capped by actual registration and instruction expiries', () => {
  const nowSeconds = 1_900_000_000;
  const expiries = deriveCryptoDaspExpiries({
    nowSeconds,
    fundingWindowSeconds: 1800,
    paymentWindowSeconds: 3600,
    longStopSeconds: 86_400,
    registrationExpiresAt: String(nowSeconds + 300),
    instructionExpiresAt: String(nowSeconds + 900)
  });

  assert.equal(expiries.fundingExpiresAt, String(nowSeconds + 300));
  assert.equal(expiries.paymentExpiresAt, String(nowSeconds + 900));
  assert.ok(Number(expiries.fundingExpiresAt) <= nowSeconds + 300);
  assert.ok(Number(expiries.paymentExpiresAt) <= nowSeconds + 900);
});

test('DASP terms use configured windows when those deadlines are earlier', () => {
  const nowSeconds = 1_900_000_000;
  const expiries = deriveCryptoDaspExpiries({
    nowSeconds,
    fundingWindowSeconds: 120,
    paymentWindowSeconds: 500,
    longStopSeconds: 700,
    registrationExpiresAt: String(nowSeconds + 300),
    instructionExpiresAt: String(nowSeconds + 900)
  });

  assert.equal(expiries.fundingExpiresAt, String(nowSeconds + 120));
  assert.equal(expiries.paymentExpiresAt, String(nowSeconds + 500));
});

test('DASP terms reject expired deadlines and windows without time after funding', () => {
  const nowSeconds = 1_900_000_000;
  const base = {
    nowSeconds,
    fundingWindowSeconds: 1800,
    paymentWindowSeconds: 3600,
    longStopSeconds: 86_400
  };
  assert.throws(
    () => deriveCryptoDaspExpiries({
      ...base,
      registrationExpiresAt: String(nowSeconds + 300),
      instructionExpiresAt: String(nowSeconds + 300)
    }),
    /leave no valid payment window/
  );
  assert.throws(
    () => deriveCryptoDaspExpiries({
      ...base,
      registrationExpiresAt: String(nowSeconds),
      instructionExpiresAt: String(nowSeconds + 900)
    }),
    /registration expiry has expired/
  );
});

test('DASP signer key must match its configured protocol address', () => {
  assert.equal(
    createDaspPaymentSigner(privateKey, signerAddress).address.toLowerCase(),
    signerAddress
  );
  assert.throws(
    () => createDaspPaymentSigner(privateKey, `0x${'3'.repeat(40)}`),
    /does not match/
  );
});

test('UserAuthorization is signed by the configured DASP payment signer', async () => {
  const signed = await signDaspUserAuthorization({
    authorization,
    domain: {
      chainId: 11155420n,
      verifyingContract: `0x${'4'.repeat(40)}`
    },
    privateKey,
    expectedAddress: signerAddress
  });
  const recovered = await recoverTypedDataAddress({
    ...signed.payload.typedData,
    signature: signed.signature
  } as TypedDataDefinition & { signature: `0x${string}` });
  assert.equal(recovered.toLowerCase(), signerAddress);
});

test('DOOIT lifecycle acknowledgements are read across event pages in order', async () => {
  const paymentId = `0x${'1'.repeat(64)}`;
  let previousHash = `0x${'0'.repeat(64)}`;
  const events = daspAuthorizationAcknowledgements.map((eventType, index) => {
    const event = {
      eventId: `event-${index}`,
      eventType,
      occurredAt: new Date(1_900_000_000_000 + index).toISOString(),
      actorRole: 'DASP',
      payload: {},
      seq: String(index + 1),
      prevHash: previousHash
    };
    const eventHash = eventLogHash({
      paymentId,
      seq: event.seq,
      prevHash: event.prevHash,
      eventId: event.eventId,
      eventType: event.eventType,
      occurredAt: event.occurredAt,
      actorRole: event.actorRole,
      payload: event.payload
    });
    previousHash = eventHash;
    return { ...event, eventHash };
  });
  const head = {
    paymentId,
    seq: '3',
    eventHash: events[2]!.eventHash,
    issuedAt: '1900000000',
    signature: `0x${'0'.repeat(130)}` as `0x${string}`
  };
  const cursors: (string | undefined)[] = [];
  const verifiedHeads: string[] = [];
  const client = {
    async listPaymentEvents(_paymentId: string, options?: { cursor?: string }) {
      cursors.push(options?.cursor);
      if (!options?.cursor) {
        return {
          data: events.slice(0, 2),
          nextCursor: 'next-page',
          head
        };
      }
      return {
        data: events.slice(2),
        nextCursor: null,
        head
      };
    }
  };

  const acknowledged = await requireDaspLifecycleAcknowledgements(
    client,
    paymentId,
    daspAuthorizationAcknowledgements,
    async (verifiedPaymentId, verifiedHead) => {
      assert.equal(verifiedPaymentId, paymentId);
      verifiedHeads.push(verifiedHead.seq);
    }
  );

  assert.equal(acknowledged.length, 3);
  assert.deepEqual(cursors, [undefined, 'next-page']);
  assert.deepEqual(verifiedHeads, ['3', '3']);
});

test('DOOIT lifecycle acknowledgements reject missing or out-of-order events', async () => {
  const client: Pick<DaspKit, 'listPaymentEvents'> = {
    async listPaymentEvents() {
      return {
        data: [
          { eventId: 'authorization', eventType: 'payment.user_authorized' as const, occurredAt: '', payload: {} },
          { eventId: 'created', eventType: 'payment.created' as const, occurredAt: '', payload: {} }
        ],
        nextCursor: null
      };
    }
  };

  await assert.rejects(
    requireDaspLifecycleAcknowledgements(
      client,
      `0x${'1'.repeat(64)}`,
      daspAuthorizationAcknowledgements
    ),
    /lifecycle acknowledgements are incomplete/
  );
});

test('DOOIT lifecycle acknowledgement rejects a broken event hash chain', async () => {
  const client: Pick<DaspKit, 'listPaymentEvents'> = {
    async listPaymentEvents() {
      return {
        data: [
          {
            eventId: 'event-1',
            eventType: 'payment.created' as const,
            occurredAt: '2030-03-17T17:46:40.000Z',
            payload: {},
            actorRole: 'DASP',
            seq: '1',
            prevHash: `0x${'0'.repeat(64)}`,
            eventHash: `0x${'1'.repeat(64)}`
          }
        ],
        nextCursor: null
      };
    }
  };
  await assert.rejects(
    requireDaspLifecycleAcknowledgements(
      client,
      `0x${'1'.repeat(64)}`,
      ['payment.created']
    ),
    /event history failed verification/
  );
});

test('DOOIT signed event heads must recover to the expected policy signer', async () => {
  const domain = {
    chainId: 31_337n,
    verifyingContract: `0x${'a'.repeat(40)}` as Address
  };
  const unsignedHead = {
    paymentId: `0x${'1'.repeat(64)}`,
    seq: '3',
    eventHash: `0x${'2'.repeat(64)}`,
    issuedAt: '1900000000'
  };
  const head = {
    ...unsignedHead,
    signature: await signDigest(
      privateKey as Hex,
      logHeadDigest(unsignedHead, domain)
    )
  };
  await verifyDooitPaymentLogHead(
    unsignedHead.paymentId,
    head,
    domain,
    signerAddress as Address
  );
  await assert.rejects(
    verifyDooitPaymentLogHead(
      unsignedHead.paymentId,
      head,
      domain,
      '0x1111111111111111111111111111111111111111' as Address
    ),
    /not signed by the configured policy signer/
  );
});

test('DOOIT capability failures are surfaced without bypassing protocol checks', async () => {
  await assert.rejects(
    callDooitWithScope('payments:create', async () => {
      throw new PartnerApiError(403, {
        code: 'capability_not_granted'
      });
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('active partner capability') &&
      error.message.includes('cannot be bypassed')
  );
});

test('DOOIT sandbox fixtures stay disabled outside an explicit operator test environment', async () => {
  const priorValue = process.env.DOOIT_ENABLE_SANDBOX_FIXTURES;
  delete process.env.DOOIT_ENABLE_SANDBOX_FIXTURES;
  try {
    await assert.rejects(
      runDooitSandboxFixture(`0x${'1'.repeat(64)}`, 'SUCCESS'),
      /disabled/
    );
  } finally {
    if (priorValue === undefined) {
      delete process.env.DOOIT_ENABLE_SANDBOX_FIXTURES;
    } else {
      process.env.DOOIT_ENABLE_SANDBOX_FIXTURES = priorValue;
    }
  }
});

test('DOOIT webhook signing secrets are encrypted at rest and authenticated on decrypt', () => {
  const priorKey = process.env.DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY;
  process.env.DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY = 'ab'.repeat(32);
  try {
    const secret = 'dooit-webhook-signing-secret-with-adequate-entropy';
    const encrypted = encryptDooitWebhookSecret(secret);
    assert.notEqual(encrypted.ciphertext, secret);
    assert.equal(decryptDooitWebhookSecret(encrypted), secret);
    assert.throws(
      () => decryptDooitWebhookSecret({ ...encrypted, authTag: 'AA==' }),
      /Unsupported state|auth/
    );
  } finally {
    if (priorKey === undefined) {
      delete process.env.DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY;
    } else {
      process.env.DOOIT_WEBHOOK_SECRET_ENCRYPTION_KEY = priorKey;
    }
  }
});

test('DOOIT webhook event validation accepts only supported signed event shapes', () => {
  const event = {
    eventId: '11111111-1111-4111-8111-111111111111',
    eventType: 'payment.locked',
    occurredAt: '2030-03-17T17:46:40.000Z',
    paymentId: `0x${'1'.repeat(64)}`,
    data: { custodyState: 'LOCKED' }
  };
  assert.equal(validateDooitWebhookEvent(event), true);
  assert.equal(
    validateDooitWebhookEvent({ ...event, eventType: 'payment.admin_operation' }),
    false
  );
  assert.deepEqual(
    parseDooitWebhookEventTypes(undefined),
    ['payment.created', 'payment.asset_terms_completed', 'payment.user_authorized', 'payment.locked']
  );
  assert.throws(
    () => parseDooitWebhookEventTypes(['payment.locked', 'payment.locked']),
    /unique supported/
  );
});

test('DOOIT webhook signature rejects tampering and stale timestamps', async () => {
  const secret = 'dooit-webhook-signing-secret-with-adequate-entropy';
  const timestamp = '1900000000';
  const rawBody = '{"eventId":"test"}';
  const signature = `v1=${createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;

  assert.equal(
    await verifyDooitWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secrets: [secret],
      now: Number(timestamp)
    }),
    true
  );
  assert.equal(
    await verifyDooitWebhookSignature({
      rawBody: `${rawBody} `,
      timestamp,
      signature,
      secrets: [secret],
      now: Number(timestamp)
    }),
    false
  );
  assert.equal(
    await verifyDooitWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secrets: [secret],
      now: Number(timestamp) + 301
    }),
    false
  );
});

test('DOOIT credential management accepts only supported DASP scopes', () => {
  assert.deepEqual(
    validateDooitCredentialInput({
      label: 'Indorax operator',
      scopes: ['payments:read', 'payments:create']
    }),
    { label: 'Indorax operator', scopes: ['payments:read', 'payments:create'] }
  );
  assert.throws(
    () => validateDooitCredentialInput({
      label: 'PSP credential',
      scopes: ['facts:submit']
    }),
    /unique supported DASP scopes/
  );
});
