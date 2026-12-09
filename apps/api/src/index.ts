import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import { PartnerApiError, type SandboxFixtureRequest } from '@smartdooit/sdk';
import { verifyDynamicAccessToken } from './auth/dynamic.js';
import type { DynamicIdentity } from './auth/dynamic.js';
import {
  opSepoliaClient,
  readOnchainBalances
} from './blockchain/client.js';
import {
  getAccountWallet,
  synchronizeAccount
} from './database/accounts.js';
import { database } from './database/client.js';
import { handleDynamicWebhook } from './webhooks/dynamic.js';
import {
  beginBuy,
  beginSell,
  ConversionError,
  getConversionStatus,
  getPublicConversionConfig,
  listConversions
} from './conversions/service.js';
import {
  getMarketRates,
  startMarketRates,
  stopMarketRates
} from './rates/tokocrypto.js';
import {
  createDeposit,
  DepositError,
  getDeposit,
  listDeposits,
  processDepositById,
  startDepositProcessor,
  stopDepositProcessor
} from './deposits/service.js';
import {
  createWithdrawal,
  getWithdrawal,
  listWithdrawals,
  processWithdrawalById,
  startWithdrawalProcessor,
  stopWithdrawalProcessor,
  WithdrawalError
} from './withdrawals/service.js';
import {
  normalizeWithdrawalEmail,
  parseWithdrawalAmount,
  parseWithdrawalIdempotencyKey
} from './withdrawals/validation.js';
import {
  confirmCryptoLock,
  confirmCryptoRefund,
  confirmCryptoRefundClaim,
  confirmCryptoResolution,
  createCryptoPayment,
  failCryptoPayment,
  getCryptoPayment,
  listCryptoPayments,
  CryptoPaymentError,
  resolveCryptoPaymentQr
} from './crypto-payments/service.js';
import {
  createDooitCredential,
  DooitOperationError,
  listDooitCredentials,
  revokeDooitCredential,
  runDooitSandboxFixture,
  validateDooitCredentialInput
} from './crypto-payments/dasp-operations.js';
import {
  createDooitWebhookEndpoint,
  disableDooitWebhookEndpoint,
  handleDooitWebhook,
  listDooitWebhookEndpoints
} from './webhooks/dooit.js';
import {
  DooitWebhookError,
  parseDooitWebhookEventTypes
} from './crypto-payments/dasp-webhook-security.js';

const app = new Hono();

function isRequestBody(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

async function authorizeDooitOperator(
  context: Context
): Promise<DynamicIdentity | Response> {
  let identity: DynamicIdentity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  const configuredOwnerId = process.env.OWNER_DYNAMIC_USER_ID?.trim();
  if (!configuredOwnerId || identity.dynamicUserId !== configuredOwnerId) {
    return context.json({ error: 'DOOIT operator access required' }, 403);
  }
  const account = await database.query<{ id: string }>(
    `
      SELECT id
      FROM accounts
      WHERE dynamic_user_id = $1 AND role = 'OWNER'
      LIMIT 1
    `,
    [identity.dynamicUserId]
  );
  if (!account.rows[0]) {
    return context.json({ error: 'DOOIT operator access required' }, 403);
  }
  context.header('Cache-Control', 'no-store');
  return identity;
}

function respondDooitAdminError(
  context: Context,
  error: unknown,
  fallback: string
): Response {
  if (error instanceof DooitOperationError || error instanceof DooitWebhookError) {
    return context.json(
      { error: error.message, code: error.code },
      error.statusCode
    );
  }
  if (
    error instanceof PartnerApiError &&
    (error.status === 403 ||
      error.problem?.code === 'webhook_host_not_approved')
  ) {
    const code = error.problem?.code;
    return context.json(
      {
        error:
          code === 'capability_not_granted'
            ? 'The DOOIT partner capability for this operation is not active; this protocol prerequisite cannot be bypassed'
            : code === 'webhook_host_not_approved'
              ? 'The DOOIT DASP capability must approve this webhook hostname; the protocol-side prerequisite cannot be bypassed'
              : 'The DOOIT credential is missing the required operation scope',
        code: typeof code === 'string' ? code : 'DOOIT_SCOPE_OR_CAPABILITY_REQUIRED'
      },
      403
    );
  }
  console.error('[indoraxx-api] DOOIT operator operation failed', error);
  return context.json({ error: fallback }, 503);
}

const allowedOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  '/api/*',
  cors({
    origin: (origin) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return origin;
      }

      return '';
    },
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Idempotency-Key'
    ],
    allowMethods: ['GET', 'POST', 'OPTIONS']
  })
);

app.get('/api/health', async (context) => {
  const [databaseResult, blockNumber] = await Promise.all([
    database.query<{ current_database: string }>(
      'SELECT current_database()'
    ),
    opSepoliaClient.getBlockNumber()
  ]);

  return context.json({
    status: 'ok',
    service: 'indoraxx-api',
    database: databaseResult.rows[0]?.current_database ?? null,
    network: INDORAXX_CONFIG.network.name,
    chainId: INDORAXX_CONFIG.network.chainId,
    blockNumber: blockNumber.toString()
  });
});

app.get('/api/config', async (context) => {
  const conversionConfig =
    await getPublicConversionConfig();

  let rates;

  try {
    rates = getMarketRates();
  } catch {
    return context.json(
      { error: 'Market rates are not available' },
      503
    );
  }

  context.header('Cache-Control', 'public, max-age=15');
  return context.json({
    network: {
      name: INDORAXX_CONFIG.network.name,
      chainId: INDORAXX_CONFIG.network.chainId
    },
    token: {
      symbol: INDORAXX_CONFIG.token.symbol,
      contractAddress:
        INDORAXX_CONFIG.network.usdcContractAddress,
      decimals: INDORAXX_CONFIG.token.decimals
    },
    conversion: {
      idrPerUsdc: rates.usdc.rate,
      snapshotAt: rates.usdc.snapshotAt,
      sourceOpenTime:
        rates.usdc.sourceOpenTime,
      feeRate:
        INDORAXX_CONFIG.conversion.feeRate,
      buyTaxBps: conversionConfig.buyTaxBps,
      sellTaxBps: conversionConfig.sellTaxBps,
      treasuryWalletAddress:
        conversionConfig.treasuryWalletAddress
    }
  });
});

app.post(
  '/api/webhooks/dynamic',
  handleDynamicWebhook
);
app.post('/api/webhooks/dooit', handleDooitWebhook);

app.get(
  '/api/owner/treasury-automation',
  async (context) => {
    try {
      const identity =
        await verifyDynamicAccessToken(
          context.req.header('Authorization')
        );

      const ownerDynamicUserId =
        process.env
          .OWNER_DYNAMIC_USER_ID
          ?.trim();

      if (
        !ownerDynamicUserId ||
        identity.dynamicUserId !==
          ownerDynamicUserId
      ) {
        return context.json(
          { error: 'Owner access required' },
          403
        );
      }

      const result = await database.query<{
        wallet_id: string;
        public_key: string;
        chain: string;
        status: 'ACTIVE' | 'REVOKED';
        delegated_at: Date;
        revoked_at: Date | null;
      }>(
        `
          SELECT
            wallet_id,
            public_key,
            chain,
            status,
            delegated_at,
            revoked_at
          FROM treasury_delegations
          WHERE dynamic_user_id = $1
          ORDER BY updated_at DESC
          LIMIT 1
        `,
        [identity.dynamicUserId]
      );

      const delegation = result.rows[0];

      return context.json({
        automation: delegation
          ? {
              configured: true,
              walletId:
                delegation.wallet_id,
              walletAddress:
                delegation.public_key,
              chain:
                delegation.chain,
              status:
                delegation.status,
              delegatedAt:
                delegation
                  .delegated_at
                  .toISOString(),
              revokedAt:
                delegation.revoked_at
                  ?.toISOString() ?? null
            }
          : {
              configured: false,
              status: null
            }
      });
    } catch {
      return context.json(
        {
          error: 'Authentication required'
        },
        401
      );
    }
  }
);

app.get('/api/auth/me', async (context) => {
  try {
    const identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );

    const synchronizedAccount = await getAccountWallet(
      identity.dynamicUserId
    );

    return context.json({
      account: {
        ...identity,
        synchronized: synchronizedAccount !== null,
        profile: synchronizedAccount
      }
    });
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }
});

app.post('/api/auth/synchronize', async (context) => {
  try {
    const identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );

    const body: { walletAddress?: unknown } =
      await context.req
        .json<{ walletAddress?: unknown }>()
        .catch(() => ({}));

    const account = await synchronizeAccount(
      identity,
      body.walletAddress
    );

    return context.json({ account });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Account synchronization failed';

    const status =
      message.includes('wallet') ||
      message.includes('linked')
        ? 400
        : 401;

    return context.json({ error: message }, status);
  }
});

app.post('/api/conversions/sell', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const body: unknown = await context.req
      .json()
      .catch(() => null);

    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }

    const conversion = await beginSell(
      identity.dynamicUserId,
      body.transactionHash,
      body.rateSnapshot,
      body.snapshotAt
    );

    return context.json(
      { conversion },
      conversion.status === 'PENDING' ? 202 : 200
    );
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] sell conversion failed', error);
    return context.json(
      { error: 'Sell conversion could not be processed' },
      500
    );
  }
});

app.post('/api/conversions/buy', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const body: unknown = await context.req
      .json()
      .catch(() => null);

    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }

    const conversion = await beginBuy(
      identity.dynamicUserId,
      body.idrAmount,
      context.req.header('Idempotency-Key'),
      body.rateSnapshot,
      body.snapshotAt
    );

    return context.json(
      { conversion },
      conversion.status === 'PROCESSING' ? 202 : 200
    );
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] buy conversion failed', error);
    return context.json(
      { error: 'Buy conversion could not be processed' },
      500
    );
  }
});

app.get('/api/conversions', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const conversions = await listConversions(
      identity.dynamicUserId,
      context.req.query('limit')
    );

    return context.json({ conversions });
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] conversion history failed', error);
    return context.json(
      { error: 'Conversion history could not be read' },
      500
    );
  }
});

app.get('/api/conversions/:conversionId', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const conversion = await getConversionStatus(
      identity.dynamicUserId,
      context.req.param('conversionId')
    );

    return context.json(
      { conversion },
      conversion.status === 'PENDING' ||
        conversion.status === 'PROCESSING'
        ? 202
        : 200
    );
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] conversion status failed', error);
    return context.json(
      { error: 'Conversion status could not be read' },
      500
    );
  }
});

app.post('/api/deposits', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const body: unknown = await context.req
      .json()
      .catch(() => null);

    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }

    const amount = parseWithdrawalAmount(body.amount);
    const email = normalizeWithdrawalEmail(identity.email);
    const idempotencyKey = parseWithdrawalIdempotencyKey(
      context.req.header('Idempotency-Key')
    );

    if (!amount) {
      return context.json(
        { error: 'amount must be a positive safe integer in IDR' },
        400
      );
    }

    if (!email) {
      return context.json(
        { error: 'A valid account email is required for deposit' },
        409
      );
    }

    if (!idempotencyKey) {
      return context.json(
        { error: 'A valid Idempotency-Key header is required' },
        400
      );
    }

    const created = await createDeposit(
      identity.dynamicUserId,
      email,
      amount,
      idempotencyKey
    );

    await processDepositById(created.id);

    const deposit = await getDeposit(
      identity.dynamicUserId,
      created.id
    );

    if (!deposit) {
      throw new Error('Created deposit could not be read');
    }

    return context.json(
      { deposit },
      deposit.status === 'PENDING' ||
        deposit.status === 'PROCESSING'
        ? 202
        : 200
    );
  } catch (error) {
    if (error instanceof DepositError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] deposit request failed', error);
    return context.json(
      { error: 'Deposit could not be processed' },
      500
    );
  }
});

app.get('/api/deposits', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const deposits = await listDeposits(identity.dynamicUserId);

    return context.json({ deposits });
  } catch (error) {
    console.error('[indoraxx-api] deposit history failed', error);
    return context.json(
      { error: 'Deposit history could not be read' },
      500
    );
  }
});

app.get('/api/deposits/:depositId', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  const depositId = context.req.param('depositId');

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      depositId
    )
  ) {
    return context.json({ error: 'Invalid deposit ID' }, 400);
  }

  try {
    const deposit = await getDeposit(
      identity.dynamicUserId,
      depositId
    );

    if (!deposit) {
      return context.json({ error: 'Deposit not found' }, 404);
    }

    return context.json({ deposit });
  } catch (error) {
    console.error('[indoraxx-api] deposit status failed', error);
    return context.json(
      { error: 'Deposit status could not be read' },
      500
    );
  }
});

app.post('/api/withdrawals', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const body: unknown = await context.req
      .json()
      .catch(() => null);

    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }

    const amount = parseWithdrawalAmount(body.amount);
    const email = normalizeWithdrawalEmail(identity.email);
    const idempotencyKey = parseWithdrawalIdempotencyKey(
      context.req.header('Idempotency-Key')
    );

    if (!amount) {
      return context.json(
        { error: 'amount must be a positive safe integer in IDR' },
        400
      );
    }

    if (!email) {
      return context.json(
        { error: 'A valid account email is required for withdrawal' },
        409
      );
    }

    if (!idempotencyKey) {
      return context.json(
        { error: 'A valid Idempotency-Key header is required' },
        400
      );
    }

    const created = await createWithdrawal(
      identity.dynamicUserId,
      email,
      amount,
      idempotencyKey
    );

    await processWithdrawalById(created.id);

    const withdrawal = await getWithdrawal(
      identity.dynamicUserId,
      created.id
    );

    if (!withdrawal) {
      throw new Error('Created withdrawal could not be read');
    }

    return context.json(
      { withdrawal },
      withdrawal.status === 'PENDING' ||
        withdrawal.status === 'PROCESSING'
        ? 202
        : 200
    );
  } catch (error) {
    if (error instanceof WithdrawalError) {
      return context.json(
        { error: error.message },
        error.statusCode
      );
    }

    console.error('[indoraxx-api] withdrawal request failed', error);
    return context.json(
      { error: 'Withdrawal could not be processed' },
      500
    );
  }
});

app.get('/api/withdrawals', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  try {
    const withdrawals = await listWithdrawals(
      identity.dynamicUserId
    );

    return context.json({ withdrawals });
  } catch (error) {
    console.error('[indoraxx-api] withdrawal history failed', error);
    return context.json(
      { error: 'Withdrawal history could not be read' },
      500
    );
  }
});

app.get('/api/withdrawals/:withdrawalId', async (context) => {
  let identity;

  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json(
      { error: 'Authentication required' },
      401
    );
  }

  const withdrawalId = context.req.param('withdrawalId');

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      withdrawalId
    )
  ) {
    return context.json({ error: 'Invalid withdrawal ID' }, 400);
  }

  try {
    const withdrawal = await getWithdrawal(
      identity.dynamicUserId,
      withdrawalId
    );

    if (!withdrawal) {
      return context.json({ error: 'Withdrawal not found' }, 404);
    }

    return context.json({ withdrawal });
  } catch (error) {
    console.error('[indoraxx-api] withdrawal status failed', error);
    return context.json(
      { error: 'Withdrawal status could not be read' },
      500
    );
  }
});

app.post('/api/crypto-payments/resolve', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }

  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (
      !isRequestBody(body) ||
      typeof body.qr !== 'string' ||
      !body.qr.trim() ||
      body.qr.length > 4096
    ) {
      return context.json({ error: 'A valid XoPay QR is required' }, 400);
    }
    const resolution = await resolveCryptoPaymentQr(identity.email, body.qr);
    return context.json({ resolution });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    console.error('[indoraxx-api] Crypto Pay QR resolution failed', error);
    return context.json({ error: 'XoPay QR could not be resolved' }, 503);
  }
});

app.post('/api/crypto-payments', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }

  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }
    const idempotencyKey = parseWithdrawalIdempotencyKey(
      context.req.header('Idempotency-Key')
    );
    if (!idempotencyKey) {
      return context.json(
        { error: 'A valid Idempotency-Key header is required' },
        400
      );
    }
    if (
      typeof body.qr !== 'string' ||
      !body.qr.trim() ||
      body.qr.length > 4096
    ) {
      return context.json(
        { error: 'A valid XoPay QR is required' },
        400
      );
    }
    const payment = await createCryptoPayment(
      identity.dynamicUserId,
      identity.email,
      {
        qr: body.qr,
        idempotencyKey
      }
    );
    return context.json({ payment }, 201);
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay creation failed', error);
    return context.json({ error: 'Crypto Pay checkout could not be created' }, 503);
  }
});

app.get('/api/crypto-payments', async (context) => {
  try {
    const identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
    return context.json({
      payments: await listCryptoPayments(identity.dynamicUserId)
    });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    return context.json({ error: 'Crypto Pay history could not be read' }, 401);
  }
});

app.get('/api/crypto-payments/:paymentId', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const payment = await getCryptoPayment(
      identity.dynamicUserId,
      context.req.param('paymentId')
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay status failed', error);
    return context.json({ error: 'Crypto Pay status could not be read' }, 503);
  }
});

app.post('/api/crypto-payments/:paymentId/lock', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body) || typeof body.transactionHash !== 'string') {
      return context.json({ error: 'A lock transaction hash is required' }, 400);
    }
    const payment = await confirmCryptoLock(
      identity.dynamicUserId,
      context.req.param('paymentId'),
      body.transactionHash
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay lock confirmation failed', error);
    return context.json({ error: 'Crypto Pay lock could not be confirmed' }, 503);
  }
});

app.post('/api/crypto-payments/:paymentId/resolve', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body) || typeof body.transactionHash !== 'string') {
      return context.json(
        { error: 'A DOOIT resolution transaction hash is required' },
        400
      );
    }
    const payment = await confirmCryptoResolution(
      identity.dynamicUserId,
      context.req.param('paymentId'),
      body.transactionHash
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay resolution failed', error);
    return context.json(
      { error: 'Crypto Pay resolution could not be confirmed' },
      503
    );
  }
});

app.post('/api/crypto-payments/:paymentId/refund', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body) || typeof body.transactionHash !== 'string') {
      return context.json(
        { error: 'A DOOIT emergency-exit transaction hash is required' },
        400
      );
    }
    const payment = await confirmCryptoRefund(
      identity.dynamicUserId,
      context.req.param('paymentId'),
      body.transactionHash
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay refund failed', error);
    return context.json(
      { error: 'Crypto Pay refund could not be confirmed' },
      503
    );
  }
});

app.post('/api/crypto-payments/:paymentId/refund-claim', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body) || typeof body.transactionHash !== 'string') {
      return context.json(
        { error: 'A DOOIT refund-claim transaction hash is required' },
        400
      );
    }
    const payment = await confirmCryptoRefundClaim(
      identity.dynamicUserId,
      context.req.param('paymentId'),
      body.transactionHash
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay refund claim failed', error);
    return context.json(
      { error: 'Crypto Pay refund claim could not be confirmed' },
      503
    );
  }
});

app.post('/api/crypto-payments/:paymentId/fail', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (
      !isRequestBody(body) ||
      (body.reason !== 'WALLET_REJECTED' &&
        body.reason !== 'USDC_LOCK_REVERTED') ||
      (body.transactionHash !== undefined &&
        typeof body.transactionHash !== 'string')
    ) {
      return context.json({ error: 'Invalid Crypto Pay failure reason' }, 400);
    }
    const payment = await failCryptoPayment(
      identity.dynamicUserId,
      context.req.param('paymentId'),
      body.reason,
      body.transactionHash as string | undefined
    );
    return context.json({ payment });
  } catch (error) {
    if (error instanceof CryptoPaymentError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    if (error instanceof DooitOperationError) {
      return context.json(
        { error: error.message, code: error.code },
        error.statusCode
      );
    }
    console.error('[indoraxx-api] Crypto Pay failure update failed', error);
    return context.json({ error: 'Crypto Pay failure could not be recorded' }, 503);
  }
});

app.get('/api/owner/dooit/credentials', async (context) => {
  const operator = await authorizeDooitOperator(context);
  if (operator instanceof Response) {
    return operator;
  }
  try {
    return context.json(await listDooitCredentials());
  } catch (error) {
    return respondDooitAdminError(
      context,
      error,
      'DOOIT credentials could not be listed'
    );
  }
});

app.post('/api/owner/dooit/credentials', async (context) => {
  const operator = await authorizeDooitOperator(context);
  if (operator instanceof Response) {
    return operator;
  }
  try {
    const body: unknown = await context.req.json().catch(() => null);
    const input = validateDooitCredentialInput(body);
    const result = await createDooitCredential(input);
    context.header('Cache-Control', 'no-store');
    return context.json(result, 201);
  } catch (error) {
    return respondDooitAdminError(
      context,
      error,
      'DOOIT credential could not be created'
    );
  }
});

app.post('/api/owner/dooit/credentials/:credentialId/revoke', async (context) => {
  const operator = await authorizeDooitOperator(context);
  if (operator instanceof Response) {
    return operator;
  }
  try {
    return context.json(
      await revokeDooitCredential(context.req.param('credentialId'))
    );
  } catch (error) {
    return respondDooitAdminError(
      context,
      error,
      'DOOIT credential could not be revoked'
    );
  }
});

app.get('/api/owner/dooit/webhook-endpoints', async (context) => {
  const operator = await authorizeDooitOperator(context);
  if (operator instanceof Response) {
    return operator;
  }
  try {
    return context.json(await listDooitWebhookEndpoints());
  } catch (error) {
    return respondDooitAdminError(
      context,
      error,
      'DOOIT webhook endpoints could not be listed'
    );
  }
});

app.post('/api/owner/dooit/webhook-endpoints', async (context) => {
  const operator = await authorizeDooitOperator(context);
  if (operator instanceof Response) {
    return operator;
  }
  try {
    const body: unknown = await context.req.json().catch(() => undefined);
    if (
      body === undefined ||
      body === null ||
      typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'eventTypes')
    ) {
      throw new DooitWebhookError(
        400,
        'INVALID_WEBHOOK_REQUEST',
        'Only eventTypes may be supplied'
      );
    }
    const idempotencyKey = context.req.header('Idempotency-Key');
    if (!idempotencyKey || !/^[\x21-\x7e]{16,128}$/.test(idempotencyKey)) {
      throw new DooitWebhookError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'A valid Idempotency-Key header is required'
      );
    }
    const eventTypes = parseDooitWebhookEventTypes(
      (body as Record<string, unknown>).eventTypes
    );
    const endpoint = await createDooitWebhookEndpoint(
      eventTypes,
      idempotencyKey
    );
    context.header('Cache-Control', 'no-store');
    return context.json({ endpoint }, 201);
  } catch (error) {
    return respondDooitAdminError(
      context,
      error,
      'DOOIT webhook endpoint could not be created'
    );
  }
});

app.post(
  '/api/owner/dooit/webhook-endpoints/:endpointId/disable',
  async (context) => {
    const operator = await authorizeDooitOperator(context);
    if (operator instanceof Response) {
      return operator;
    }
    try {
      return context.json(
        await disableDooitWebhookEndpoint(context.req.param('endpointId'))
      );
    } catch (error) {
      return respondDooitAdminError(
        context,
        error,
        'DOOIT webhook endpoint could not be disabled'
      );
    }
  }
);

app.post(
  '/api/owner/dooit/sandbox/payments/:paymentId/fixtures',
  async (context) => {
    const operator = await authorizeDooitOperator(context);
    if (operator instanceof Response) {
      return operator;
    }
    try {
      const body: unknown = await context.req.json().catch(() => null);
      const scenarios: readonly SandboxFixtureRequest['scenario'][] = [
        'SUCCESS',
        'CLOSED_FAILURE',
        'PENDING',
        'INVALID',
        'EXPIRED',
        'DUPLICATE',
        'DELAYED'
      ];
      if (
        !isRequestBody(body) ||
        Object.keys(body).length !== 1 ||
        typeof body.scenario !== 'string' ||
        !scenarios.includes(body.scenario as SandboxFixtureRequest['scenario'])
      ) {
        return context.json(
          { error: 'A supported DOOIT sandbox fixture scenario is required' },
          400
        );
      }
      const fixture = await runDooitSandboxFixture(
        context.req.param('paymentId'),
        body.scenario as SandboxFixtureRequest['scenario']
      );
      return context.json({
        fixture,
        synthetic: true,
        warning: 'Synthetic fixture output is not evidence of a real customer payment or external transfer.'
      });
    } catch (error) {
      return respondDooitAdminError(
        context,
        error,
        'DOOIT sandbox fixture could not be invoked'
      );
    }
  }
);

app.get('/api/wallet/onchain', async (context) => {
  try {
    const identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );

    const account = await getAccountWallet(
      identity.dynamicUserId
    );

    if (!account) {
      return context.json(
        { error: 'Account synchronization is required' },
        409
      );
    }

    const force = context.req.query('refresh') === '1';
    const balances = await readOnchainBalances(
      account.walletAddress,
      { force }
    );

    const rates = getMarketRates();

    return context.json({
      balances: {
        ...balances,
        usdcEstimatedIdr: Math.trunc(
          Number(balances.usdcFormatted) *
          rates.usdc.rate
        ),
        ethEstimatedIdr: Math.trunc(
          Number(balances.ethFormatted) *
          rates.eth.rate
        ),
        usdcIdrRate: rates.usdc.rate,
        ethIdrRate: rates.eth.rate,
        rateSnapshotAt:
          rates.usdc.snapshotAt
      }
    });
  } catch (error) {
    console.error('[indoraxx-api] on-chain balance read failed', error);

    return context.json(
      { error: 'Unable to read OP Sepolia balances' },
      502
    );
  }
});

app.notFound((context) => {
  return context.json(
    { error: 'API endpoint not found' },
    404
  );
});

app.onError((error, context) => {
  console.error('[indoraxx-api]', error);

  return context.json(
    { error: 'Internal server error' },
    500
  );
});

const port = Number(process.env.PORT ?? 4000);

await startMarketRates();
startDepositProcessor();
startWithdrawalProcessor();

serve({
  fetch: app.fetch,
  port,
  hostname: '0.0.0.0'
});

console.log(
  `[indoraxx-api] listening on 0.0.0.0:${port}`
);

async function shutdown(
  signal: string
): Promise<void> {
  console.log(
    `[indoraxx-api] received ${signal}`
  );

  stopMarketRates();
  stopDepositProcessor();
  stopWithdrawalProcessor();
  await database.end();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
