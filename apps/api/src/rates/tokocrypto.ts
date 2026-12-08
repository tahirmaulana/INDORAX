const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_PUBLISHED_USDC_SNAPSHOTS = 24;
export const QUOTE_LOCK_SECONDS = 60;
export const QUOTE_LOCK_TTL_MS = QUOTE_LOCK_SECONDS * 1_000;

type MarketSymbol = 'USDCIDR' | 'ETHIDR';

export interface RateSnapshot {
  symbol: MarketSymbol;
  rate: number;
  snapshotAt: string;
  sourceOpenTime: number;
}

export interface PublishedSnapshotEntry {
  snapshot: RateSnapshot;
  supersededAtMs: number | null;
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
  new Map<string, PublishedSnapshotEntry>();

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
  map: Map<string, PublishedSnapshotEntry>,
  snapshot: RateSnapshot,
  maxEntries = MAX_PUBLISHED_USDC_SNAPSHOTS,
  nowMs = Date.now()
): void {
  const key = `${snapshot.snapshotAt}:${snapshot.rate}`;

  for (const [existingKey, entry] of map.entries()) {
    if (existingKey !== key && entry.supersededAtMs === null) {
      entry.supersededAtMs = nowMs;
    }
  }

  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, {
    snapshot,
    supersededAtMs: null
  });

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

export function resolveValidPublishedSnapshot(
  map: ReadonlyMap<string, PublishedSnapshotEntry>,
  rawRate: unknown,
  rawSnapshotAt: unknown,
  nowMs = Date.now(),
  lockTtlMs = QUOTE_LOCK_TTL_MS
): RateSnapshot {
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

  const entry = map.get(`${rawSnapshotAt}:${rawRate}`);

  if (!entry) {
    throw new Error(
      'The USDC rate snapshot was not published by this API runtime'
    );
  }

  if (
    entry.supersededAtMs !== null &&
    nowMs - entry.supersededAtMs > lockTtlMs
  ) {
    throw new Error(
      'The locked USDC rate has expired. Please refresh the rate and try again.'
    );
  }

  return entry.snapshot;
}

export function requirePublishedUsdcSnapshot(
  rawRate: unknown,
  rawSnapshotAt: unknown,
  atMs = Date.now()
): RateSnapshot {
  return resolveValidPublishedSnapshot(
    publishedUsdcSnapshots,
    rawRate,
    rawSnapshotAt,
    atMs
  );
}
