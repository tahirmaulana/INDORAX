import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { Hono, type Context } from 'hono';
import type { SmartDooitApiConfig } from './config.js';
import {
  createXopayConnector,
  type QrisAuthorizationRequest,
  type PaymentProviderConnector
} from './providers/xopay.js';
import {
  createIndoraxApiConnector,
  type IndoraxApiConnector
} from './providers/indorax.js';
import { createSessionToken, readSessionToken } from './session.js';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

async function readJson(response: Response): Promise<{
  valid: boolean;
  value: unknown;
}> {
  const text = await response.text();
  try {
    return { valid: true, value: JSON.parse(text) as unknown };
  } catch {
    return { valid: false, value: null };
  }
}

async function parseRequestBody(
  request: Request
): Promise<JsonObject | null> {
  try {
    const body: unknown = await request.json();
    return isObject(body) ? body : null;
  } catch {
    return null;
  }
}

function getSessionProviderToken(
  authorization: string | undefined,
  config: SmartDooitApiConfig
): string | null {
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization ?? '');
  if (!match) {
    return null;
  }
  return readSessionToken(match[1], config.sessionEncryptionKey);
}

function forwardJson(
  body: unknown,
  status: number
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function getDynamicAccessToken(
  authorization: string | undefined
): string | null {
  return /^Bearer\s+([^\s]+)$/i.exec(authorization ?? '')?.[1] ?? null;
}

function parseQrisAuthorizationRequest(
  body: JsonObject
): QrisAuthorizationRequest | null {
  if (
    typeof body.authorizationId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      body.authorizationId
    ) ||
    typeof body.paymentIntentId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      body.paymentIntentId
    ) ||
    typeof body.amount !== 'number' ||
    !Number.isSafeInteger(body.amount) ||
    body.amount <= 0 ||
    typeof body.payeeUsername !== 'string' ||
    !/^[a-z0-9_]{3,32}$/i.test(body.payeeUsername) ||
    typeof body.expectedUsdcAmountAtomic !== 'string' ||
    !/^[1-9]\d*$/.test(body.expectedUsdcAmountAtomic) ||
    typeof body.rateSnapshot !== 'number' ||
    !Number.isSafeInteger(body.rateSnapshot) ||
    body.rateSnapshot <= 0 ||
    typeof body.snapshotAt !== 'string' ||
    !Number.isFinite(Date.parse(body.snapshotAt)) ||
    typeof body.walletAddress !== 'string' ||
    !/^0x[0-9a-f]{40}$/i.test(body.walletAddress)
  ) {
    return null;
  }

  return {
    authorizationId: body.authorizationId,
    paymentIntentId: body.paymentIntentId,
    amount: body.amount,
    payeeUsername: body.payeeUsername,
    expectedUsdcAmountAtomic: body.expectedUsdcAmountAtomic,
    rateSnapshot: body.rateSnapshot,
    snapshotAt: body.snapshotAt,
    walletAddress: body.walletAddress
  };
}

function getCryptoPayAccess(
  context: Context,
  config: SmartDooitApiConfig
): { token: string } | { response: Response } {
  const sessionToken = context.req.header('X-SmartDooit-Session');
  if (
    !sessionToken ||
    !readSessionToken(sessionToken, config.sessionEncryptionKey)
  ) {
    return {
      response: context.json(
        { error: 'An active XoPay session is required. Log in to XoPay again.' },
        401
      )
    };
  }

  const token = getDynamicAccessToken(
    context.req.header('Authorization')
  );
  if (!token) {
    return {
      response: context.json({ error: 'Dynamic authentication is required.' }, 401)
    };
  }

  return { token };
}

function createIndoraxHeaders(
  token: string,
  config: SmartDooitApiConfig,
  markCryptoPay = false,
  idempotencyKey?: string
): Headers {
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  });
  if (markCryptoPay) {
    headers.set('X-SmartDooit-Transaction-Origin', 'CRYPTOPAY');
    headers.set('X-SmartDooit-Internal-Key', config.internalApiKey);
  }
  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }
  return headers;
}

async function proxyIndorax(
  context: Context,
  responsePromise: Promise<Response | null>
): Promise<Response> {
  const response = await responsePromise;
  if (!response) {
    return context.json({ error: 'Indorax API could not be reached.' }, 502);
  }

  const result = await readJson(response);
  if (!result.valid) {
    return context.json(
      { error: 'Indorax API returned an invalid JSON response.' },
      502
    );
  }
  return forwardJson(result.value, response.status);
}

async function forwardCryptoPayPost(
  context: Context,
  config: SmartDooitApiConfig,
  connector: IndoraxApiConnector,
  path: string
): Promise<Response> {
  const access = getCryptoPayAccess(context, config);
  if ('response' in access) {
    return access.response;
  }

  const body = await parseRequestBody(context.req.raw);
  if (!body) {
    return context.json({ error: 'Invalid JSON body.' }, 400);
  }

  const headers = createIndoraxHeaders(
    access.token,
    config,
    true,
    context.req.header('Idempotency-Key')
  );
  return proxyIndorax(
    context,
    connector.request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    })
  );
}

export function createApp(
  config: SmartDooitApiConfig,
  connector: PaymentProviderConnector = createXopayConnector(config),
  indoraxConnector: IndoraxApiConnector =
    createIndoraxApiConnector(config)
): Hono {
  const app = new Hono();

  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }));
  app.use(
    '/api/*',
    cors({
      origin: (origin) =>
        config.corsOrigins.includes(origin) ? origin : '',
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'Idempotency-Key',
        'X-SmartDooit-Session'
      ],
      allowMethods: ['GET', 'POST', 'OPTIONS']
    })
  );

  app.get('/api/health', (context) =>
    context.json({ status: 'ok', service: 'smartdooit-api' })
  );

  app.get('/api/conversions/config', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request('/api/config', {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config)
      })
    );
  });

  app.post('/api/account/synchronize', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    const body = await parseRequestBody(context.req.raw);
    if (!body) {
      return context.json({ error: 'Invalid JSON body.' }, 400);
    }

    return proxyIndorax(
      context,
      indoraxConnector.request('/api/auth/synchronize', {
        method: 'POST',
        headers: createIndoraxHeaders(access.token, config),
        body: JSON.stringify(body)
      })
    );
  });

  app.post(
    '/api/protocol/cryptopay/qris/authorizations',
    async (context) => {
      const access = getCryptoPayAccess(context, config);
      if ('response' in access) {
        return access.response;
      }

      const body = await parseRequestBody(context.req.raw);
      const authorization = body
        ? parseQrisAuthorizationRequest(body)
        : null;
      if (!authorization) {
        return context.json(
          { error: 'The QRIS authorization request is invalid.' },
          400
        );
      }

      const xopaySession = context.req.header('X-SmartDooit-Session');
      const providerToken = xopaySession
        ? readSessionToken(xopaySession, config.sessionEncryptionKey)
        : null;
      if (!providerToken) {
        return context.json(
          { error: 'An active XoPay session is required. Log in again.' },
          401
        );
      }

      const indoraxResponse = await indoraxConnector.request(
        '/api/protocol/cryptopay/qris/authorizations',
        {
          method: 'POST',
          headers: createIndoraxHeaders(access.token, config, true),
          body: JSON.stringify(authorization)
        }
      );
      if (!indoraxResponse) {
        return context.json(
          { error: 'Indorax API could not be reached.' },
          502
        );
      }
      const indoraxResult = await readJson(indoraxResponse);
      if (!indoraxResult.valid) {
        return context.json(
          { error: 'Indorax API returned an invalid JSON response.' },
          502
        );
      }
      if (!indoraxResponse.ok) {
        return forwardJson(indoraxResult.value, indoraxResponse.status);
      }

      const xopayResponse = await connector.authorizeQris(
        providerToken,
        authorization
      );
      if (!xopayResponse) {
        return context.json(
          { error: 'XoPay API could not be reached.' },
          502
        );
      }
      const xopayResult = await readJson(xopayResponse);
      if (!xopayResult.valid) {
        return context.json(
          { error: 'XoPay API returned an invalid JSON response.' },
          502
        );
      }
      if (!xopayResponse.ok) {
        return forwardJson(xopayResult.value, xopayResponse.status);
      }

      return context.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  );

  app.post(
    '/api/protocol/cryptopay/gpn-debit/authorizations',
    async (context) => {
      const access = getCryptoPayAccess(context, config);
      if ('response' in access) {
        return access.response;
      }

      const body = await parseRequestBody(context.req.raw);
      const authorization = body
        ? parseQrisAuthorizationRequest(body)
        : null;
      if (!authorization) {
        return context.json(
          { error: 'The gpn-debit authorization request is invalid.' },
          400
        );
      }

      const xopaySession = context.req.header('X-SmartDooit-Session');
      const providerToken = xopaySession
        ? readSessionToken(xopaySession, config.sessionEncryptionKey)
        : null;
      if (!providerToken) {
        return context.json(
          { error: 'An active XoPay session is required. Log in again.' },
          401
        );
      }

      const indoraxResponse = await indoraxConnector.request(
        '/api/protocol/cryptopay/gpn-debit/authorizations',
        {
          method: 'POST',
          headers: createIndoraxHeaders(access.token, config, true),
          body: JSON.stringify(authorization)
        }
      );
      if (!indoraxResponse) {
        return context.json(
          { error: 'Indorax API could not be reached.' },
          502
        );
      }
      const indoraxResult = await readJson(indoraxResponse);
      if (!indoraxResult.valid) {
        return context.json(
          { error: 'Indorax API returned an invalid JSON response.' },
          502
        );
      }
      if (!indoraxResponse.ok) {
        return forwardJson(indoraxResult.value, indoraxResponse.status);
      }

      const xopayResponse = await connector.authorizeGpnDebit(
        providerToken,
        authorization
      );
      if (!xopayResponse) {
        return context.json(
          { error: 'XoPay API could not be reached.' },
          502
        );
      }
      const xopayResult = await readJson(xopayResponse);
      if (!xopayResult.valid) {
        return context.json(
          { error: 'XoPay API returned an invalid JSON response.' },
          502
        );
      }
      if (!xopayResponse.ok) {
        return forwardJson(xopayResult.value, xopayResponse.status);
      }

      return context.json({
        authorizationId: authorization.authorizationId,
        status: 'AUTHORIZED'
      });
    }
  );

  app.get('/api/wallet/onchain', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    const refresh = context.req.query('refresh');
    const path = refresh === '1'
      ? '/api/wallet/onchain?refresh=1'
      : '/api/wallet/onchain';
    return proxyIndorax(
      context,
      indoraxConnector.request(path, {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config)
      })
    );
  });

  app.get('/api/conversions', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    const limit = context.req.query('limit');
    const path = limit
      ? `/api/conversions?limit=${encodeURIComponent(limit)}`
      : '/api/conversions';
    return proxyIndorax(
      context,
      indoraxConnector.request(path, {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config)
      })
    );
  });

  app.get('/api/conversions/pending', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request('/api/conversions/pending', {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config, true)
      })
    );
  });

  app.get('/api/conversions/:conversionId', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    const conversionId = context.req.param('conversionId');
    return proxyIndorax(
      context,
      indoraxConnector.request(
        `/api/conversions/${encodeURIComponent(conversionId)}`,
        {
          method: 'GET',
          headers: createIndoraxHeaders(access.token, config, true)
        }
      )
    );
  });

  app.post('/api/conversions/buy', (context) =>
    forwardCryptoPayPost(
      context,
      config,
      indoraxConnector,
      '/api/conversions/buy'
    )
  );

  app.post('/api/conversions/sell', (context) =>
    forwardCryptoPayPost(
      context,
      config,
      indoraxConnector,
      '/api/conversions/sell'
    )
  );

  app.post('/api/conversions/sell/intents', (context) =>
    forwardCryptoPayPost(
      context,
      config,
      indoraxConnector,
      '/api/conversions/sell/intents'
    )
  );

  app.post(
    '/api/conversions/:conversionId/sell-transaction',
    (context) =>
      forwardCryptoPayPost(
        context,
        config,
        indoraxConnector,
        `/api/conversions/${encodeURIComponent(
          context.req.param('conversionId')
        )}/sell-transaction`
      )
  );

  app.post('/api/psp/deposit', (context) =>
    forwardCryptoPayPost(
      context,
      config,
      indoraxConnector,
      '/api/deposits'
    )
  );

  app.get('/api/psp/deposits/pending', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request('/api/deposits/pending', {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config, true)
      })
    );
  });

  app.get('/api/psp/deposits/:depositId', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request(
        `/api/deposits/${encodeURIComponent(
          context.req.param('depositId')
        )}`,
        {
          method: 'GET',
          headers: createIndoraxHeaders(access.token, config, true)
        }
      )
    );
  });

  app.post('/api/psp/withdrawal', (context) =>
    forwardCryptoPayPost(
      context,
      config,
      indoraxConnector,
      '/api/withdrawals'
    )
  );

  app.get('/api/psp/withdrawals/pending', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request('/api/withdrawals/pending', {
        method: 'GET',
        headers: createIndoraxHeaders(access.token, config, true)
      })
    );
  });

  app.get('/api/psp/withdrawals/:withdrawalId', async (context) => {
    const access = getCryptoPayAccess(context, config);
    if ('response' in access) {
      return access.response;
    }

    return proxyIndorax(
      context,
      indoraxConnector.request(
        `/api/withdrawals/${encodeURIComponent(
          context.req.param('withdrawalId')
        )}`,
        {
          method: 'GET',
          headers: createIndoraxHeaders(access.token, config, true)
        }
      )
    );
  });

  app.post('/api/auth/login', async (context) => {
    const body = await parseRequestBody(context.req.raw);
    if (
      !body ||
      typeof body.username !== 'string' ||
      !body.username.trim() ||
      body.username.trim().length > 32 ||
      typeof body.password !== 'string' ||
      !/^\d{8}$/.test(body.password)
    ) {
      return context.json(
        { error: 'Enter a username and an 8-digit password.' },
        400
      );
    }

    const response = await connector.login(
      body.username.trim().toLowerCase(),
      body.password
    );
    if (!response) {
      return context.json(
        { error: 'XoPay could not be reached.' },
        502
      );
    }

    const result = await readJson(response);
    if (!result.valid) {
      return forwardJson(
        { error: 'XoPay returned an invalid JSON response.' },
        response.ok ? 502 : response.status
      );
    }
    if (!response.ok) {
      return forwardJson(result.value, response.status);
    }
    if (
      !isObject(result.value) ||
      typeof result.value.token !== 'string' ||
      !isObject(result.value.wallet)
    ) {
      return context.json(
        { error: 'XoPay returned an invalid login response.' },
        502
      );
    }

    try {
      const sessionToken = createSessionToken(
        result.value.token,
        config.sessionEncryptionKey
      );
      return context.json({
        token: sessionToken,
        wallet: result.value.wallet
      });
    } catch {
      return context.json(
        { error: 'XoPay returned an invalid session token.' },
        502
      );
    }
  });

  app.get('/api/me', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    return proxyXopay(context, connector.getWallet(providerToken));
  });

  app.post('/api/qr/resolve', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (!body || typeof body.qr !== 'string' || !body.qr.trim()) {
      return context.json({ error: 'A QR payload is required.' }, 400);
    }

    return proxyXopay(
      context,
      connector.resolveQr(providerToken, body.qr)
    );
  });

  app.post('/api/dasp/cryptopay/qris/resolve', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (!body || typeof body.qr !== 'string' || !body.qr.trim()) {
      return context.json({ error: 'A QR payload is required.' }, 400);
    }

    return proxyXopay(
      context,
      connector.resolveQrisQr(providerToken, body.qr)
    );
  });

  app.post('/api/payments', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (
      !body ||
      typeof body.qr !== 'string' ||
      !body.qr.trim() ||
      typeof body.pin !== 'string' ||
      !/^\d{8}$/.test(body.pin) ||
      (body.amount !== undefined &&
        (typeof body.amount !== 'number' ||
          !Number.isSafeInteger(body.amount) ||
          body.amount <= 0))
    ) {
      return context.json(
        { error: 'The payment request is invalid.' },
        400
      );
    }

    return proxyXopay(
      context,
      connector.pay(providerToken, {
        qr: body.qr,
        pin: body.pin,
        ...(body.amount === undefined ? {} : { amount: body.amount })
      })
    );
  });

  app.post('/api/dasp/cryptopay/qris/payments', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (
      !body ||
      typeof body.qr !== 'string' ||
      !body.qr.trim() ||
      typeof body.pin !== 'string' ||
      !/^\d{8}$/.test(body.pin) ||
      typeof body.paymentReference !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        body.paymentReference
      ) ||
      (body.amount !== undefined &&
        (typeof body.amount !== 'number' ||
          !Number.isSafeInteger(body.amount) ||
          body.amount <= 0))
    ) {
      return context.json(
        { error: 'The QRIS payment request is invalid.' },
        400
      );
    }

    return proxyXopay(
      context,
      connector.payQris(providerToken, {
        qr: body.qr,
        pin: body.pin,
        paymentReference: body.paymentReference,
        ...(body.amount === undefined ? {} : { amount: body.amount })
      })
    );
  });

  app.get(
    '/api/dasp/cryptopay/qris/payments/:paymentReference',
    async (context) => {
      const providerToken = getSessionProviderToken(
        context.req.header('Authorization'),
        config
      );
      if (!providerToken) {
        return context.json({ error: 'Session expired. Log in again.' }, 401);
      }

      const paymentReference = context.req.param('paymentReference');
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          paymentReference
        )
      ) {
        return context.json(
          { error: 'The payment reference is invalid.' },
          400
        );
      }

      return proxyXopay(
        context,
        connector.getQrisPayment(providerToken, paymentReference)
      );
    }
  );

  app.get('/api/dasp/cryptopay/gpn-debit/card', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    return proxyXopay(context, connector.getGpnDebitCard(providerToken));
  });

  app.post('/api/dasp/cryptopay/gpn-debit/resolve', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (!body) {
      return context.json({ error: 'Invalid JSON body.' }, 400);
    }
    const hasPaymentIntentId = 'paymentIntentId' in body;
    const hasCardIdentifier = 'cardIdentifier' in body;
    if (
      hasPaymentIntentId !== hasCardIdentifier ||
      (hasPaymentIntentId &&
        (typeof body.paymentIntentId !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            body.paymentIntentId
          ) ||
          typeof body.cardIdentifier !== 'string' ||
          body.cardIdentifier.trim().length < 4 ||
          body.cardIdentifier.trim().length > 512)) ||
      (!hasPaymentIntentId && Object.keys(body).length > 0)
    ) {
      return context.json(
        { error: 'The gpn-debit resolve request is invalid.' },
        400
      );
    }

    return proxyXopay(
      context,
      connector.resolveGpnDebitRequest(providerToken, body)
    );
  });

  app.post('/api/dasp/cryptopay/gpn-debit/payments', async (context) => {
    const providerToken = getSessionProviderToken(
      context.req.header('Authorization'),
      config
    );
    if (!providerToken) {
      return context.json({ error: 'Session expired. Log in again.' }, 401);
    }

    const body = await parseRequestBody(context.req.raw);
    if (
      !body ||
      typeof body.paymentReference !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        body.paymentReference
      ) ||
      typeof body.pin !== 'string' ||
      !/^\d{8}$/.test(body.pin)
    ) {
      return context.json(
        { error: 'The gpn-debit payment request is invalid.' },
        400
      );
    }

    return proxyXopay(
      context,
      connector.payGpnDebit(providerToken, {
        paymentReference: body.paymentReference,
        pin: body.pin
      })
    );
  });

  app.get(
    '/api/dasp/cryptopay/gpn-debit/payments/:paymentReference',
    async (context) => {
      const providerToken = getSessionProviderToken(
        context.req.header('Authorization'),
        config
      );
      if (!providerToken) {
        return context.json({ error: 'Session expired. Log in again.' }, 401);
      }

      const paymentReference = context.req.param('paymentReference');
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          paymentReference
        )
      ) {
        return context.json(
          { error: 'The payment reference is invalid.' },
          400
        );
      }

      return proxyXopay(
        context,
        connector.getGpnDebitPayment(providerToken, paymentReference)
      );
    }
  );

  return app;
}

async function proxyXopay(
  context: Context,
  responsePromise: Promise<Response | null>
): Promise<Response> {
  const response = await responsePromise;
  if (!response) {
    return context.json({ error: 'XoPay could not be reached.' }, 502);
  }

  const result = await readJson(response);
  if (!result.valid) {
    return context.json(
      { error: 'XoPay returned an invalid JSON response.' },
      502
    );
  }
  return forwardJson(result.value, response.status);
}
