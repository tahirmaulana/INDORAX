import assert from 'node:assert/strict';
import test from 'node:test';
import { createBalanceCache } from './balanceCache.js';

test('caches values within TTL, dedupes in-flight, and refreshes after expiry', async () => {
  let nowMs = 1_000;
  let calls = 0;

  const cache = createBalanceCache<number>({
    ttlMs: 15_000,
    staleMaxAgeMs: 120_000,
    now: () => nowMs
  });

  const loader = async () => {
    calls += 1;
    await Promise.resolve();
    return calls;
  };

  const [first, second] = await Promise.all([
    cache.getOrLoad('0xAbCd', loader),
    cache.getOrLoad('0xabcd', loader)
  ]);
  assert.equal(first, 1);
  assert.equal(second, 1);
  assert.equal(calls, 1);

  nowMs += 10_000;
  assert.equal(await cache.getOrLoad('0xABCD', loader), 1);
  assert.equal(calls, 1);

  nowMs += 6_000;
  assert.equal(await cache.getOrLoad('0xabcd', loader), 2);
  assert.equal(calls, 2);
});

test('supports force bypass and invalidate', async () => {
  let nowMs = 1_000;
  let calls = 0;

  const cache = createBalanceCache<number>({
    ttlMs: 15_000,
    staleMaxAgeMs: 120_000,
    now: () => nowMs
  });

  const loader = async () => {
    calls += 1;
    return calls;
  };

  assert.equal(await cache.getOrLoad('0x1234', loader), 1);
  assert.equal(await cache.getOrLoad('0x1234', loader, { force: true }), 2);
  assert.equal(calls, 2);

  cache.invalidate('0x1234');
  assert.equal(await cache.getOrLoad('0x1234', loader), 3);
  assert.equal(calls, 3);
});

test('returns stale entry on transient error within staleMaxAgeMs and throws once expired or uncached', async () => {
  let nowMs = 1_000;
  let calls = 0;
  let shouldFail = false;

  const cache = createBalanceCache<number>({
    ttlMs: 15_000,
    staleMaxAgeMs: 120_000,
    now: () => nowMs
  });

  const loader = async () => {
    calls += 1;
    if (shouldFail) {
      throw new Error('RPC 429');
    }
    return calls;
  };

  await assert.rejects(() => cache.getOrLoad('0xdead', async () => {
    throw new Error('uncached error');
  }), /uncached error/);

  assert.equal(await cache.getOrLoad('0xbeef', loader), 1);

  shouldFail = true;
  nowMs += 20_000; // past ttlMs (15s), within staleMaxAgeMs (120s)
  assert.equal(await cache.getOrLoad('0xbeef', loader), 1);
  assert.equal(calls, 2);

  nowMs += 110_000; // past staleMaxAgeMs from initial load (1_000 + 120_000)
  await assert.rejects(() => cache.getOrLoad('0xbeef', loader), /RPC 429/);
});
