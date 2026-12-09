const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_PUBLISHED_USDC_SNAPSHOTS = 24;

type MarketSymbol = 'USDCIDR' | 'ETHIDR';

export interface RateSnapshot {
  symbol: MarketSymbol;
  rate: number;
  snapshotAt: string;
  sourceOpenTime: number;
}

const endpoints: Record<MarketSymbol, string> = {
  USDCIDR:
    'https://www.tokocrypto.site/api/v3/klines?symbol=USDCIDR&interval=5m&limit=1',
  ETHIDR:
    'https://www.tokocrypto.site/api/v3/klines?symbol=ETHIDR&interval=5m&limit=1'
};

const currentSnapshots =
  new Map<MarketSymbol, RateSnapshot>();

const publishedUsdcSnapshots =
  new Map<string, RateSnapshot>();

let refreshTimer: NodeJS.Timeout | null = null;
let refreshPromise: Promise<void> | null = null;

function parseKline(
  symbol: MarketSymbol,
  payload: unknown
): RateSnapshot {
  if (
    !Array.isArray(payload) ||
    !Array.isArray(payload[0])
  ) {
    throw new Error(
      `Invalid ${symbol} kline response`
    );
  }

  const candle = payload[0];
  const sourceOpenTime = candle[0];
  const close = candle[4];

  if (
    typeof sourceOpenTime !== 'number' ||
    typeof close !== 'string'
  ) {
    throw new Error(
      `Invalid ${symbol} kline fields`
    );
  }

  const parsedClose = Number(close);
  const rate = Math.trunc(parsedClose);

  if (
    !Number.isFinite(parsedClose) ||
    rate <= 0
  ) {
    throw new Error(
      `Invalid ${symbol} close price`
    );
  }

  return {
    symbol,
    rate,
    snapshotAt: new Date().toISOString(),
    sourceOpenTime
  };
}

async function fetchSnapshot(
  symbol: MarketSymbol
): Promise<RateSnapshot> {
  const response = await fetch(endpoints[symbol], {
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(
      `${symbol} rate request failed (${response.status})`
    );
  }

  return parseKline(
    symbol,
    await response.json()
  );
}

export function recordPublishedSnapshot(
  map: Map<string, RateSnapshot>,
  snapshot: RateSnapshot,
  maxEntries = MAX_PUBLISHED_USDC_SNAPSHOTS
): void {
  const key = `${snapshot.snapshotAt}:${snapshot.rate}`;
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, snapshot);

  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    map.delete(oldestKey);
  }
}

async function refreshRates(): Promise<void> {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const [usdc, eth] = await Promise.all([
      fetchSnapshot('USDCIDR'),
      fetchSnapshot('ETHIDR')
    ]);

    const { database } = await import('../database/client.js');
    await database.query(
      `
        INSERT INTO usdc_rate_snapshots (
          snapshot_at, rate, source_open_time
        )
        VALUES ($1, $2, $3)
        ON CONFLICT (snapshot_at, rate) DO NOTHING
      `,
      [usdc.snapshotAt, usdc.rate, usdc.sourceOpenTime]
    );
    await database.query(
      `
        DELETE FROM usdc_rate_snapshots
        WHERE published_at < NOW() - INTERVAL '7 days'
      `
    );

    currentSnapshots.set('USDCIDR', usdc);
    currentSnapshots.set('ETHIDR', eth);

    recordPublishedSnapshot(publishedUsdcSnapshots, usdc);
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

export async function startMarketRates():
Promise<void> {
  await refreshRates();

  if (!refreshTimer) {
    refreshTimer = setInterval(() => {
      void refreshRates().catch((error) => {
        console.error(
          '[indoraxx-api] Tokocrypto rate refresh failed',
          error
        );
      });
    }, REFRESH_INTERVAL_MS);
  }
}

export function stopMarketRates(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

export function getMarketRates(): {
  usdc: RateSnapshot;
  eth: RateSnapshot;
} {
  const usdc = currentSnapshots.get('USDCIDR');
  const eth = currentSnapshots.get('ETHIDR');

  if (!usdc || !eth) {
    throw new Error(
      'Tokocrypto market rates are not available'
    );
  }

  return { usdc, eth };
}

export async function requirePublishedUsdcSnapshot(
  rawRate: unknown,
  rawSnapshotAt: unknown
): Promise<RateSnapshot> {
  if (
    typeof rawRate !== 'number' ||
    !Number.isSafeInteger(rawRate) ||
    rawRate <= 0 ||
    typeof rawSnapshotAt !== 'string'
  ) {
    throw new Error(
      'A valid USDC rate snapshot is required'
    );
  }

  const cachedSnapshot = publishedUsdcSnapshots.get(
    `${rawSnapshotAt}:${rawRate}`
  );
  if (cachedSnapshot) {
    return cachedSnapshot;
  }

  const { database } = await import('../database/client.js');
  const result = await database.query<{
    snapshot_at: string;
    rate: string;
    source_open_time: string;
  }>(
    `
      SELECT snapshot_at, rate, source_open_time
      FROM usdc_rate_snapshots
      WHERE snapshot_at = $1 AND rate = $2
      LIMIT 1
    `,
    [rawSnapshotAt, rawRate]
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(
      'The USDC rate snapshot was not published by the API'
    );
  }

  const storedRate = Number(row.rate);
  const sourceOpenTime = Number(row.source_open_time);
  if (
    !Number.isSafeInteger(storedRate) ||
    storedRate <= 0 ||
    !Number.isSafeInteger(sourceOpenTime) ||
    sourceOpenTime <= 0
  ) {
    throw new Error('The published USDC rate snapshot is invalid');
  }

  return {
    symbol: 'USDCIDR',
    rate: storedRate,
    snapshotAt: row.snapshot_at,
    sourceOpenTime
  };
}
