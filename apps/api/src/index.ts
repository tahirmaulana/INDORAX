import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import { verifyDynamicAccessToken } from './auth/dynamic.js';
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
  QUOTE_LOCK_SECONDS,
  startMarketRates,
  stopMarketRates
} from './rates/tokocrypto.js';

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
      quoteLockSeconds: QUOTE_LOCK_SECONDS,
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
        { error: error.message, code: error.code },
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
        { error: error.message, code: error.code },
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
        { error: error.message, code: error.code },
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
        { error: error.message, code: error.code },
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
  await database.end();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
