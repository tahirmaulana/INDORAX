import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';
import type { SmartDooitApiConfig } from './config.js';
import { createXopayConnector } from './providers/xopay.js';
import { createSessionToken } from './session.js';

const encryptionKey = Buffer.alloc(32, 3);
const config: SmartDooitApiConfig = {
  xopayApiBaseUrl: 'https://xopay.example/api',
  sessionEncryptionKey: encryptionKey,
  corsOrigins: ['http://localhost:5173'],
  host: '127.0.0.1',
  port: 3001
};
const wallet = {
  id: 'wallet-1',
  username: 'payer',
  name: 'Payer',
  displayName: 'Payer',
  balance: 100_000,
  currency: 'IDR'
};

function providerToken(): string {
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60;
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt }))
    .toString('base64url');
  return `header.${payload}.signature`;
}

test('login returns an opaque session and forwards credentials to XoPay', async () => {
  const upstreamToken = providerToken();
  let upstreamBody: unknown;
  const connector = createXopayConnector(config, async (input, init) => {
    assert.equal(String(input), 'https://xopay.example/api/auth/login');
    upstreamBody = JSON.parse(String(init?.body));
    return Response.json({ token: upstreamToken, wallet });
  });
  const app = createApp(config, connector);

  const response = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ' payer ', password: '12345678' })
  });
  const result = await response.json() as { token: string; wallet: unknown };

  assert.equal(response.status, 200);
  assert.notEqual(result.token, upstreamToken);
  assert.deepEqual(result.wallet, wallet);
  assert.deepEqual(upstreamBody, {
    username: 'payer',
    password: '12345678'
  });
});

test('QR resolution forwards the provider token and QR payload', async () => {
  const upstreamToken = providerToken();
  let authorization: string | null = null;
  let upstreamBody: unknown;
  const connector = createXopayConnector(config, async (_input, init) => {
    authorization = new Headers(init?.headers).get('Authorization');
    upstreamBody = JSON.parse(String(init?.body));
    return Response.json({
      paymentIntent: {
        id: 'intent-1',
        payee: { username: 'payee', displayName: 'Payee' },
        amount: 25_000,
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
  });
  const app = createApp(config, connector);
  const session = createSessionToken(upstreamToken, encryptionKey);

  const response = await app.request('/api/qr/resolve', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ qr: 'signed-qr-payload' })
  });

  assert.equal(response.status, 200);
  assert.equal(authorization, `Bearer ${upstreamToken}`);
  assert.deepEqual(upstreamBody, { qr: 'signed-qr-payload' });
});

test('payment forwards amount and PIN only to the XoPay provider', async () => {
  const upstreamToken = providerToken();
  let authorization: string | null = null;
  let upstreamBody: unknown;
  const connector = createXopayConnector(config, async (_input, init) => {
    authorization = new Headers(init?.headers).get('Authorization');
    upstreamBody = JSON.parse(String(init?.body));
    return Response.json({
      ok: true,
      transaction: {
        id: 'transaction-1',
        amount: 25_000,
        status: 'COMPLETED',
        createdAt: new Date().toISOString()
      },
      payer: wallet,
      payee: { ...wallet, id: 'wallet-2', username: 'payee' }
    });
  });
  const app = createApp(config, connector);
  const session = createSessionToken(upstreamToken, encryptionKey);

  const response = await app.request('/api/payments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      qr: 'signed-qr-payload',
      amount: 25_000,
      pin: '87654321'
    })
  });

  assert.equal(response.status, 200);
  assert.equal(authorization, `Bearer ${upstreamToken}`);
  assert.deepEqual(upstreamBody, {
    qr: 'signed-qr-payload',
    amount: 25_000,
    pin: '87654321'
  });
});

test('requires a valid SmartDooit session before forwarding protected calls', async () => {
  let requestCount = 0;
  const connector = createXopayConnector(config, async () => {
    requestCount += 1;
    return Response.json({});
  });
  const app = createApp(config, connector);

  const response = await app.request('/api/me');

  assert.equal(response.status, 401);
  assert.equal(requestCount, 0);
});

test('allows the configured web origin to call the API', async () => {
  const connector = createXopayConnector(config, async () =>
    Response.json({})
  );
  const app = createApp(config, connector);

  const response = await app.request('/api/health', {
    headers: { Origin: 'http://localhost:5173' }
  });

  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
});
