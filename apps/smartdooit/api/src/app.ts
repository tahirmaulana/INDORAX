import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { Hono, type Context } from 'hono';
import type { SmartDooitApiConfig } from './config.js';
import {
  createXopayConnector,
  type PaymentProviderConnector
} from './providers/xopay.js';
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

export function createApp(
  config: SmartDooitApiConfig,
  connector: PaymentProviderConnector = createXopayConnector(config)
): Hono {
  const app = new Hono();

  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024 }));
  app.use(
    '/api/*',
    cors({
      origin: (origin) =>
        config.corsOrigins.includes(origin) ? origin : '',
      allowHeaders: ['Authorization', 'Content-Type'],
      allowMethods: ['GET', 'POST', 'OPTIONS']
    })
  );

  app.get('/api/health', (context) =>
    context.json({ status: 'ok', service: 'smartdooit-api' })
  );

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
