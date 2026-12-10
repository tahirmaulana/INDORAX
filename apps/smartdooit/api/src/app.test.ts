import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';
import type { SmartDooitApiConfig } from './config.js';
import { createXopayConnector } from './providers/xopay.js';
import { createSessionToken } from './session.js';

const encryptionKey = Buffer.alloc(32, 3);
const config: SmartDooitApiConfig = {
  xopayApiBaseUrl: 'https://xopay.example/api',
  indoraxApiBaseUrl: 'http://localhost:4000',
  internalApiKey: 'a'.repeat(64),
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

const xopaySession = createSessionToken(providerToken(), encryptionKey);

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

test('QRIS routes proxy resolve, payment, and recovery to the isolated XoPay paths', async () => {
  const upstreamToken = providerToken();
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  const connector = createXopayConnector(config, async (input, init) => {
    requests.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    });
    return Response.json({ status: 'COMPLETED' });
  });
  const app = createApp(config, connector);
  const session = createSessionToken(upstreamToken, encryptionKey);
  const headers = {
    Authorization: `Bearer ${session}`,
    'Content-Type': 'application/json'
  };
  const paymentReference = '123e4567-e89b-42d3-a456-426614174000';

  const resolveResponse = await app.request(
    '/api/dasp/cryptopay/qris/resolve',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ qr: 'signed-qris-payload' })
    }
  );
  const paymentResponse = await app.request(
    '/api/dasp/cryptopay/qris/payments',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        qr: 'signed-qris-payload',
        amount: 25_000,
        pin: '87654321',
        paymentReference
      })
    }
  );
  const statusResponse = await app.request(
    `/api/dasp/cryptopay/qris/payments/${paymentReference}`,
    { headers: { Authorization: `Bearer ${session}` } }
  );

  assert.equal(resolveResponse.status, 200);
  assert.equal(paymentResponse.status, 200);
  assert.equal(statusResponse.status, 200);
  assert.deepEqual(requests, [
    {
      url: 'https://xopay.example/api/psp/cryptopay/qris/resolve',
      method: 'POST',
      body: { qr: 'signed-qris-payload' }
    },
    {
      url: 'https://xopay.example/api/psp/cryptopay/qris/payments',
      method: 'POST',
      body: {
        qr: 'signed-qris-payload',
        amount: 25_000,
        pin: '87654321',
        paymentReference
      }
    },
    {
      url: `https://xopay.example/api/psp/cryptopay/qris/payments/${paymentReference}`,
      method: 'GET',
      body: undefined
    }
  ]);
});

test('gpn-debit DASP routes proxy card lookup, resolve, payment, and recovery', async () => {
  const upstreamToken = providerToken();
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  const connector = createXopayConnector(config, async (input, init) => {
    requests.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    });
    return Response.json({ status: 'PENDING' });
  });
  const app = createApp(config, connector);
  const session = createSessionToken(upstreamToken, encryptionKey);
  const headers = {
    Authorization: `Bearer ${session}`,
    'Content-Type': 'application/json'
  };
  const paymentReference = '123e4567-e89b-42d3-a456-426614174000';
  const paymentIntentId = '123e4567-e89b-42d3-a456-426614174001';

  const cardResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/card',
    { headers: { Authorization: `Bearer ${session}` } }
  );
  const resolveResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/resolve',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        paymentIntentId,
        cardIdentifier: 'card-identifier'
      })
    }
  );
  const paymentResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/payments',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ paymentReference, pin: '87654321' })
    }
  );
  const statusResponse = await app.request(
    `/api/dasp/cryptopay/gpn-debit/payments/${paymentReference}`,
    { headers: { Authorization: `Bearer ${session}` } }
  );

  assert.equal(cardResponse.status, 200);
  assert.equal(resolveResponse.status, 200);
  assert.equal(paymentResponse.status, 200);
  assert.equal(statusResponse.status, 200);
  assert.deepEqual(requests, [
    {
      url: 'https://xopay.example/api/me/tap-card/gpn-debit',
      method: 'GET',
      body: undefined
    },
    {
      url: 'https://xopay.example/api/psp/cryptopay/gpn-debit/resolve',
      method: 'POST',
      body: { paymentIntentId, cardIdentifier: 'card-identifier' }
    },
    {
      url: 'https://xopay.example/api/psp/cryptopay/gpn-debit/payments',
      method: 'POST',
      body: { paymentReference, pin: '87654321' }
    },
    {
      url: `https://xopay.example/api/psp/cryptopay/gpn-debit/payments/${paymentReference}`,
      method: 'GET',
      body: undefined
    }
  ]);
});

test('gpn-debit DASP routes reject invalid identifiers and payment payloads', async () => {
  let upstreamCalls = 0;
  const connector = createXopayConnector(config, async () => {
    upstreamCalls += 1;
    return Response.json({});
  });
  const app = createApp(config, connector);
  const session = createSessionToken(providerToken(), encryptionKey);
  const headers = {
    Authorization: `Bearer ${session}`,
    'Content-Type': 'application/json'
  };

  const resolveResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/resolve',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ paymentIntentId: 'invalid' })
    }
  );
  const paymentResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/payments',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        paymentReference: '123e4567-e89b-42d3-a456-426614174000',
        pin: '123'
      })
    }
  );
  const statusResponse = await app.request(
    '/api/dasp/cryptopay/gpn-debit/payments/not-a-reference',
    { headers: { Authorization: `Bearer ${session}` } }
  );

  assert.equal(resolveResponse.status, 400);
  assert.equal(paymentResponse.status, 400);
  assert.equal(statusResponse.status, 400);
  assert.equal(upstreamCalls, 0);
});

test('QRIS authorization validates Indorax then XoPay without forwarding a PIN', async () => {
  const calls: string[] = [];
  const authorization = {
    authorizationId: '123e4567-e89b-42d3-a456-426614174000',
    paymentIntentId: '123e4567-e89b-42d3-a456-426614174001',
    amount: 25_000,
    payeeUsername: 'merchant',
    expectedUsdcAmountAtomic: '25000000',
    rateSnapshot: 15000,
    snapshotAt: '2026-12-10T00:00:00.000Z',
    walletAddress: '0x1234567890123456789012345678901234567890'
  };
  const xopayConnector = createXopayConnector(
    config,
    async (input, init) => {
      calls.push('xopay');
      assert.equal(
        String(input),
        'https://xopay.example/api/protocol/cryptopay/qris/authorizations'
      );
      assert.deepEqual(JSON.parse(String(init?.body)), authorization);
      return Response.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  );
  const indoraxConnector = {
    async request(path: string, init: RequestInit) {
      calls.push('indorax');
      assert.equal(
        path,
        '/api/protocol/cryptopay/qris/authorizations'
      );
      assert.deepEqual(JSON.parse(String(init.body)), authorization);
      return Response.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  };
  const app = createApp(config, xopayConnector, indoraxConnector);

  const response = await app.request(
    '/api/protocol/cryptopay/qris/authorizations',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer dynamic-access-token',
        'X-SmartDooit-Session': xopaySession,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(authorization)
    }
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authorizationId: authorization.authorizationId,
    status: 'AUTHORIZED'
  });
  assert.deepEqual(calls, ['indorax', 'xopay']);
});

test('gpn-debit authorization validates Indorax then XoPay through isolated paths', async () => {
  const calls: string[] = [];
  const authorization = {
    authorizationId: '123e4567-e89b-42d3-a456-426614174000',
    paymentIntentId: '123e4567-e89b-42d3-a456-426614174001',
    amount: 25_000,
    payeeUsername: 'merchant',
    expectedUsdcAmountAtomic: '25000000',
    rateSnapshot: 15000,
    snapshotAt: '2026-12-10T00:00:00.000Z',
    walletAddress: '0x1234567890123456789012345678901234567890'
  };
  const xopayConnector = createXopayConnector(
    config,
    async (input, init) => {
      calls.push('xopay');
      assert.equal(
        String(input),
        'https://xopay.example/api/protocol/cryptopay/gpn-debit/authorizations'
      );
      assert.deepEqual(JSON.parse(String(init?.body)), authorization);
      return Response.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  );
  const indoraxConnector = {
    async request(path: string, init: RequestInit) {
      calls.push('indorax');
      assert.equal(
        path,
        '/api/protocol/cryptopay/gpn-debit/authorizations'
      );
      assert.deepEqual(JSON.parse(String(init.body)), authorization);
      return Response.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  };
  const app = createApp(config, xopayConnector, indoraxConnector);

  const response = await app.request(
    '/api/protocol/cryptopay/gpn-debit/authorizations',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer dynamic-access-token',
        'X-SmartDooit-Session': xopaySession,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(authorization)
    }
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authorizationId: authorization.authorizationId,
    status: 'AUTHORIZED'
  });
  assert.deepEqual(calls, ['indorax', 'xopay']);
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

test('proxies conversion history to Indorax using the Dynamic access token', async () => {
  let upstreamPath: string | null = null;
  let upstreamAuthorization: string | null = null;
  const indoraxConnector = {
    async request(path: string, init: RequestInit) {
      upstreamPath = path;
      upstreamAuthorization = new Headers(init.headers).get('Authorization');
      return Response.json({ conversions: [] });
    }
  };
  const app = createApp(
    config,
    createXopayConnector(config, async () => Response.json({})),
    indoraxConnector
  );

  const response = await app.request('/api/conversions?limit=25', {
    headers: {
      Authorization: 'Bearer dynamic-access-token',
      'X-SmartDooit-Session': xopaySession
    }
  });

  assert.equal(response.status, 200);
  assert.equal(upstreamPath, '/api/conversions?limit=25');
  assert.equal(upstreamAuthorization, 'Bearer dynamic-access-token');
});

test('proxies pending CryptoPay conversions with the CryptoPay origin', async () => {
  const upstreamRequest: { init?: RequestInit } = {};
  const indoraxConnector = {
    async request(path: string, init: RequestInit) {
      assert.equal(path, '/api/conversions/pending');
      upstreamRequest.init = init;
      return Response.json({ conversions: [] });
    }
  };
  const app = createApp(
    config,
    createXopayConnector(config, async () => Response.json({})),
    indoraxConnector
  );

  const response = await app.request('/api/conversions/pending', {
    headers: {
      Authorization: 'Bearer dynamic-access-token',
      'X-SmartDooit-Session': xopaySession
    }
  });
  const headers = new Headers(upstreamRequest.init?.headers);

  assert.equal(response.status, 200);
  assert.equal(
    headers.get('X-SmartDooit-Transaction-Origin'),
    'CRYPTOPAY'
  );
  assert.equal(headers.get('X-SmartDooit-Internal-Key'), config.internalApiKey);
});

for (const [smartDooitPath, indoraxPath] of [
  ['/api/psp/deposits/pending', '/api/deposits/pending'],
  ['/api/psp/deposits/deposit-1', '/api/deposits/deposit-1'],
  ['/api/psp/withdrawals/pending', '/api/withdrawals/pending'],
  [
    '/api/psp/withdrawals/withdrawal-1',
    '/api/withdrawals/withdrawal-1'
  ]
] as const) {
  test(`${smartDooitPath} proxies a CryptoPay PSP read`, async () => {
    let upstreamPath: string | null = null;
    const upstreamRequest: { init?: RequestInit } = {};
    const indoraxConnector = {
      async request(path: string, init: RequestInit) {
        upstreamPath = path;
        upstreamRequest.init = init;
        return Response.json({ withdrawals: [] });
      }
    };
    const app = createApp(
      config,
      createXopayConnector(config, async () => Response.json({})),
      indoraxConnector
    );

    const response = await app.request(smartDooitPath, {
      headers: {
        Authorization: 'Bearer dynamic-access-token',
        'X-SmartDooit-Session': xopaySession
      }
    });
    const headers = new Headers(upstreamRequest.init?.headers);

    assert.equal(response.status, 200);
    assert.equal(upstreamPath, indoraxPath);
    assert.equal(upstreamRequest.init?.method, 'GET');
    assert.equal(
      headers.get('X-SmartDooit-Transaction-Origin'),
      'CRYPTOPAY'
    );
    assert.equal(
      headers.get('X-SmartDooit-Internal-Key'),
      config.internalApiKey
    );
  });
}

for (const [smartDooitPath, indoraxPath] of [
  ['/api/conversions/buy', '/api/conversions/buy'],
  ['/api/conversions/sell', '/api/conversions/sell'],
  ['/api/conversions/sell/intents', '/api/conversions/sell/intents'],
  [
    '/api/conversions/intent-1/sell-transaction',
    '/api/conversions/intent-1/sell-transaction'
  ],
  ['/api/psp/deposit', '/api/deposits'],
  ['/api/psp/withdrawal', '/api/withdrawals']
] as const) {
  test(`${smartDooitPath} marks and forwards CryptoPay transactions`, async () => {
    let upstreamPath: string | null = null;
    const upstreamRequest: { init?: RequestInit } = {};
    const indoraxConnector = {
      async request(path: string, init: RequestInit) {
        upstreamPath = path;
        upstreamRequest.init = init;
        return Response.json({ ok: true }, { status: 202 });
      }
    };
    const app = createApp(
      config,
      createXopayConnector(config, async () => Response.json({})),
      indoraxConnector
    );

    const response = await app.request(smartDooitPath, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer dynamic-access-token',
        'X-SmartDooit-Session': xopaySession,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'cryptopay-request-1'
      },
      body: JSON.stringify({ amount: 1_000 })
    });
    const headers = new Headers(upstreamRequest.init?.headers);

    assert.equal(response.status, 202);
    assert.equal(upstreamPath, indoraxPath);
    assert.equal(
      headers.get('Authorization'),
      'Bearer dynamic-access-token'
    );
    assert.equal(
      headers.get('X-SmartDooit-Transaction-Origin'),
      'CRYPTOPAY'
    );
    assert.equal(
      headers.get('X-SmartDooit-Internal-Key'),
      config.internalApiKey
    );
    assert.equal(headers.get('Idempotency-Key'), 'cryptopay-request-1');
  });
}

for (const [path, method, body] of [
  ['/api/conversions/config', 'GET', undefined],
  ['/api/conversions', 'GET', undefined],
  ['/api/conversions/pending', 'GET', undefined],
  ['/api/psp/deposits/pending', 'GET', undefined],
  ['/api/psp/deposits/deposit-1', 'GET', undefined],
  ['/api/psp/withdrawals/pending', 'GET', undefined],
  ['/api/psp/withdrawals/withdrawal-1', 'GET', undefined],
  ['/api/dasp/cryptopay/qris/resolve', 'POST', { qr: 'signed' }],
  [
    '/api/dasp/cryptopay/qris/payments',
    'POST',
    {
      qr: 'signed',
      pin: '12345678',
      paymentReference: '123e4567-e89b-42d3-a456-426614174000'
    }
  ],
  [
    '/api/dasp/cryptopay/qris/payments/123e4567-e89b-42d3-a456-426614174000',
    'GET',
    undefined
  ],
  ['/api/dasp/cryptopay/gpn-debit/card', 'GET', undefined],
  ['/api/dasp/cryptopay/gpn-debit/resolve', 'POST', {}],
  [
    '/api/dasp/cryptopay/gpn-debit/payments',
    'POST',
    {
      paymentReference: '123e4567-e89b-42d3-a456-426614174000',
      pin: '12345678'
    }
  ],
  [
    '/api/dasp/cryptopay/gpn-debit/payments/123e4567-e89b-42d3-a456-426614174000',
    'GET',
    undefined
  ],
  ['/api/conversions/conversion-1', 'GET', undefined],
  ['/api/wallet/onchain', 'GET', undefined],
  ['/api/account/synchronize', 'POST', { walletAddress: '0xabc' }],
  ['/api/conversions/buy', 'POST', { idrAmount: '1000' }],
  ['/api/conversions/sell', 'POST', { transactionHash: '0xabc' }],
  ['/api/psp/deposit', 'POST', { amount: 1_000 }],
  ['/api/psp/withdrawal', 'POST', { amount: 1_000 }]
] as const) {
  test(`${path} rejects missing or invalid XoPay sessions before proxying`, async () => {
    let requestCount = 0;
    const indoraxConnector = {
      async request() {
        requestCount += 1;
        return Response.json({ conversions: [] });
      }
    };
    const app = createApp(
      config,
      createXopayConnector(config, async () => Response.json({})),
      indoraxConnector
    );

    for (const session of [undefined, 'invalid-session']) {
      const response = await app.request(path, {
        method,
        headers: {
          Authorization: 'Bearer dynamic-access-token',
          ...(session
            ? { 'X-SmartDooit-Session': session }
            : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });

      assert.equal(response.status, 401);
    }

    assert.equal(requestCount, 0);
  });
}

test('requires Dynamic authentication even with a valid XoPay session', async () => {
  let requestCount = 0;
  const indoraxConnector = {
    async request() {
      requestCount += 1;
      return Response.json({ conversions: [] });
    }
  };
  const app = createApp(
    config,
    createXopayConnector(config, async () => Response.json({})),
    indoraxConnector
  );

  const response = await app.request('/api/conversions', {
    headers: { 'X-SmartDooit-Session': xopaySession }
  });

  assert.equal(response.status, 401);
  assert.equal(requestCount, 0);
});

for (const [smartDooitPath, indoraxPath, method, body] of [
  ['/api/conversions/config', '/api/config', 'GET', undefined],
  ['/api/wallet/onchain?refresh=1', '/api/wallet/onchain?refresh=1', 'GET', undefined],
  ['/api/conversions/conversion-1', '/api/conversions/conversion-1', 'GET', undefined],
  ['/api/account/synchronize', '/api/auth/synchronize', 'POST', { walletAddress: '0xabc' }]
] as const) {
  test(`${smartDooitPath} proxies to the matching Indorax route after XoPay login`, async () => {
    let upstreamPath: string | null = null;
    const upstreamRequest: { init?: RequestInit } = {};
    const indoraxConnector = {
      async request(path: string, init: RequestInit) {
        upstreamPath = path;
        upstreamRequest.init = init;
        return Response.json({ ok: true });
      }
    };
    const app = createApp(
      config,
      createXopayConnector(config, async () => Response.json({})),
      indoraxConnector
    );
    const response = await app.request(smartDooitPath, {
      method,
      headers: {
        Authorization: 'Bearer dynamic-access-token',
        'X-SmartDooit-Session': xopaySession,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });

    assert.equal(response.status, 200);
    assert.equal(upstreamPath, indoraxPath);
    assert.equal(
      new Headers(upstreamRequest.init?.headers).get('Authorization'),
      'Bearer dynamic-access-token'
    );
    if (body) {
      assert.deepEqual(
        JSON.parse(String(upstreamRequest.init?.body)),
        body
      );
    }
  });
}

test('allows the configured web origin to send the XoPay session header', async () => {
  const app = createApp(
    config,
    createXopayConnector(config, async () => Response.json({}))
  );
  const response = await app.request('/api/conversions', {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers':
        'authorization,x-smartdooit-session'
    }
  });

  assert.equal(response.status, 204);
  assert.match(
    response.headers.get('Access-Control-Allow-Headers') ?? '',
    /X-SmartDooit-Session/i
  );
});
