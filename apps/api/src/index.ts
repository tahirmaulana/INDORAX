import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import { verifyDynamicAccessToken } from './auth/dynamic.js';
import { resolveTransactionOrigin } from './auth/smartdooit-origin.js';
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
  createSellIntent,
  ConversionError,
  getConversionStatus,
  getPublicConversionConfig,
  listConversions,
  listPendingConversions,
  processPendingSellIntents,
  startSellIntentProcessor,
  stopSellIntentProcessor,
  submitSellIntentTransaction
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
  listPendingDeposits,
  processDepositById,
  startDepositProcessor,
  stopDepositProcessor
} from './deposits/service.js';
import {
  createWithdrawal,
  getWithdrawal,
  listWithdrawals,
  listPendingWithdrawals,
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

app.post('/api/conversions/sell/intents', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
  }

  try {
    const body: unknown = await context.req.json().catch(() => null);
    if (!isRequestBody(body)) {
      return context.json({ error: 'Invalid JSON body' }, 400);
    }

    const conversion = await createSellIntent(
      identity.dynamicUserId,
      body.expectedUsdcAmountAtomic,
      body.rateSnapshot,
      body.snapshotAt,
      context.req.header('Idempotency-Key'),
      origin
    );
    return context.json({ conversion }, 201);
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    console.error('[indoraxx-api] sell intent creation failed', error);
    return context.json(
      { error: 'Sell intent could not be created' },
      500
    );
  }
});

app.post(
  '/api/protocol/cryptopay/qris/authorizations',
  async (context) => {
    let identity;
    try {
      identity = await verifyDynamicAccessToken(
        context.req.header('Authorization')
      );
    } catch {
      return context.json({ error: 'Authentication required' }, 401);
    }

    const origin = resolveTransactionOrigin(context.req.raw.headers);
    if (origin !== 'CRYPTOPAY') {
      return context.json(
        { error: 'CryptoPay transaction origin is required.' },
        403
      );
    }

    const body: unknown = await context.req.json().catch(() => null);
    if (
      !isRequestBody(body) ||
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
      return context.json(
        { error: 'The QRIS authorization request is invalid.' },
        400
      );
    }

    try {
      const account = await synchronizeAccount(
        identity,
        body.walletAddress
      );
      if (
        account.walletAddress.toLowerCase() !==
        body.walletAddress.toLowerCase()
      ) {
        return context.json(
          { error: 'The authorization wallet does not match the account.' },
          403
        );
      }

      return context.json({
        authorizationId: body.authorizationId,
        status: 'AUTHORIZED'
      });
    } catch (error) {
      console.error(
        '[indoraxx-api] QRIS authorization preflight failed',
        error
      );
      return context.json(
        { error: 'The QRIS authorization could not be verified.' },
        409
      );
    }
  }
);

app.post(
  '/api/protocol/cryptopay/gpn-debit/authorizations',
  async (context) => {
    let identity;
    try {
      identity = await verifyDynamicAccessToken(
        context.req.header('Authorization')
      );
    } catch {
      return context.json({ error: 'Authentication required' }, 401);
    }

    const origin = resolveTransactionOrigin(context.req.raw.headers);
    if (origin !== 'CRYPTOPAY') {
      return context.json(
        { error: 'CryptoPay transaction origin is required.' },
        403
      );
    }

    const body: unknown = await context.req.json().catch(() => null);
    if (
      !isRequestBody(body) ||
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
      return context.json(
        { error: 'The gpn-debit authorization request is invalid.' },
        400
      );
    }

    try {
      const account = await synchronizeAccount(
        identity,
        body.walletAddress
      );
      if (
        account.walletAddress.toLowerCase() !==
        body.walletAddress.toLowerCase()
      ) {
        return context.json(
          { error: 'The authorization wallet does not match the account.' },
          403
        );
      }

      return context.json({
        authorizationId: body.authorizationId,
        status: 'AUTHORIZED'
      });
    } catch (error) {
      console.error(
        '[indoraxx-api] gpn-debit authorization preflight failed',
        error
      );
      return context.json(
        { error: 'The gpn-debit authorization could not be verified.' },
        409
      );
    }
  }
);

app.post(
  '/api/conversions/:conversionId/sell-transaction',
  async (context) => {
    let identity;
    try {
      identity = await verifyDynamicAccessToken(
        context.req.header('Authorization')
      );
    } catch {
      return context.json({ error: 'Authentication required' }, 401);
    }

    const origin = resolveTransactionOrigin(context.req.raw.headers);
    if (!origin) {
      return context.json({ error: 'Invalid transaction origin.' }, 403);
    }

    try {
      const body: unknown = await context.req.json().catch(() => null);
      if (!isRequestBody(body)) {
        return context.json({ error: 'Invalid JSON body' }, 400);
      }

      const conversion = await submitSellIntentTransaction(
        identity.dynamicUserId,
        context.req.param('conversionId'),
        body.transactionHash,
        origin
      );
      return context.json(
        { conversion },
        conversion.status === 'PENDING' ? 202 : 200
      );
    } catch (error) {
      if (error instanceof ConversionError) {
        return context.json({ error: error.message }, error.statusCode);
      }
      console.error('[indoraxx-api] sell transaction binding failed', error);
      return context.json(
        { error: 'Sell transaction could not be linked' },
        500
      );
    }
  }
);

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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
      body.snapshotAt,
      origin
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
      body.snapshotAt,
      origin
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

app.get('/api/conversions/pending', async (context) => {
  let identity;
  try {
    identity = await verifyDynamicAccessToken(
      context.req.header('Authorization')
    );
  } catch {
    return context.json({ error: 'Authentication required' }, 401);
  }

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
  }

  try {
    const conversions = await listPendingConversions(
      identity.dynamicUserId,
      origin
    );
    return context.json({ conversions });
  } catch (error) {
    if (error instanceof ConversionError) {
      return context.json({ error: error.message }, error.statusCode);
    }
    console.error('[indoraxx-api] pending conversions failed', error);
    return context.json(
      { error: 'Pending conversions could not be read' },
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
  }

  try {
    const conversion = await getConversionStatus(
      identity.dynamicUserId,
      context.req.param('conversionId'),
      origin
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
      idempotencyKey,
      origin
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

app.get('/api/deposits/pending', async (context) => {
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (origin !== 'CRYPTOPAY') {
    return context.json(
      { error: 'CryptoPay transaction origin is required.' },
      403
    );
  }

  try {
    const deposits = await listPendingDeposits(
      identity.dynamicUserId,
      origin
    );
    return context.json({ deposits });
  } catch (error) {
    console.error('[indoraxx-api] pending deposit recovery failed', error);
    return context.json(
      { error: 'Pending deposit status could not be read' },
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
    if (origin === 'CRYPTOPAY' && deposit.origin !== 'CRYPTOPAY') {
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
      idempotencyKey,
      origin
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

app.get('/api/withdrawals/pending', async (context) => {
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (origin !== 'CRYPTOPAY') {
    return context.json(
      { error: 'CryptoPay transaction origin is required.' },
      403
    );
  }

  try {
    const withdrawals = await listPendingWithdrawals(
      identity.dynamicUserId,
      origin
    );
    return context.json({ withdrawals });
  } catch (error) {
    console.error('[indoraxx-api] pending withdrawal recovery failed', error);
    return context.json(
      { error: 'Pending withdrawal status could not be read' },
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

  const origin = resolveTransactionOrigin(context.req.raw.headers);
  if (!origin) {
    return context.json({ error: 'Invalid transaction origin.' }, 403);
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
    if (origin === 'CRYPTOPAY' && withdrawal.origin !== 'CRYPTOPAY') {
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
startSellIntentProcessor();
void processPendingSellIntents().catch((error: unknown) => {
  console.error('[indoraxx-api] initial sell intent recovery failed', error);
});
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
  stopSellIntentProcessor();
  stopDepositProcessor();
  stopWithdrawalProcessor();
  await database.end();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
