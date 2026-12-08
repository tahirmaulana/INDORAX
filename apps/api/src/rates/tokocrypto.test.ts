import assert from 'node:assert/strict';
import test from 'node:test';
import {
  QUOTE_LOCK_TTL_MS,
  recordPublishedSnapshot,
  resolveValidPublishedSnapshot,
  type PublishedSnapshotEntry,
  type RateSnapshot
} from './tokocrypto.js';

function makeSnapshot(index: number, rate = 18_000): RateSnapshot {
  return {
    symbol: 'USDCIDR',
    rate,
    snapshotAt: `2026-12-06T00:${String(index).padStart(2, '0')}:00.000Z`,
    sourceOpenTime: index * 1000
  };
}

test('caps published USDC snapshots and evicts oldest entries first', () => {
  const map = new Map<string, PublishedSnapshotEntry>();
  const s1 = makeSnapshot(1);
  const s2 = makeSnapshot(2);
  const s3 = makeSnapshot(3);

  recordPublishedSnapshot(map, s1, 2, 1_000);
  recordPublishedSnapshot(map, s2, 2, 2_000);
  recordPublishedSnapshot(map, s3, 2, 3_000);

  assert.equal(map.size, 2);
  assert.equal(map.has(`${s1.snapshotAt}:${s1.rate}`), false);
  assert.equal(map.has(`${s2.snapshotAt}:${s2.rate}`), true);
  assert.equal(map.has(`${s3.snapshotAt}:${s3.rate}`), true);
});

test('enforces quote-lock grace window after a rate snapshot is superseded', () => {
  const map = new Map<string, PublishedSnapshotEntry>();
  const oldSnapshot = makeSnapshot(1, 18_000);
  const newSnapshot = makeSnapshot(2, 19_000);

  const publishedAt = 100_000;
  recordPublishedSnapshot(map, oldSnapshot, 24, publishedAt);

  // Still the active snapshot 4 minutes later -> valid
  assert.deepEqual(
    resolveValidPublishedSnapshot(
      map,
      oldSnapshot.rate,
      oldSnapshot.snapshotAt,
      publishedAt + 240_000
    ),
    oldSnapshot
  );

  // New rate published at 5 minutes -> oldSnapshot superseded at supersededAt
  const supersededAt = publishedAt + 300_000;
  recordPublishedSnapshot(map, newSnapshot, 24, supersededAt);

  // Within 60s lock window (e.g. 39s and 60s after superseded) -> still accepted
  assert.deepEqual(
    resolveValidPublishedSnapshot(
      map,
      oldSnapshot.rate,
      oldSnapshot.snapshotAt,
      supersededAt + 39_000
    ),
    oldSnapshot
  );
  assert.deepEqual(
    resolveValidPublishedSnapshot(
      map,
      oldSnapshot.rate,
      oldSnapshot.snapshotAt,
      supersededAt + QUOTE_LOCK_TTL_MS
    ),
    oldSnapshot
  );

  // Past 60s lock window (61s after superseded) -> rejected as expired
  assert.throws(
    () =>
      resolveValidPublishedSnapshot(
        map,
        oldSnapshot.rate,
        oldSnapshot.snapshotAt,
        supersededAt + QUOTE_LOCK_TTL_MS + 1_000
      ),
    /expired/i
  );

  // Active newSnapshot remains valid
  assert.deepEqual(
    resolveValidPublishedSnapshot(
      map,
      newSnapshot.rate,
      newSnapshot.snapshotAt,
      supersededAt + 120_000
    ),
    newSnapshot
  );

  // Unknown snapshot rejected
  assert.throws(() =>
    resolveValidPublishedSnapshot(
      map,
      17_000,
      oldSnapshot.snapshotAt,
      supersededAt
    )
  );
});

test('sell is judged at the transfer block time, so a late POST keeps its locked rate', () => {
  const map = new Map<string, PublishedSnapshotEntry>();
  const locked = makeSnapshot(1, 18_000);
  recordPublishedSnapshot(map, locked, 24, 0);

  const supersededAt = 300_000;
  recordPublishedSnapshot(map, makeSnapshot(2, 19_000), 24, supersededAt);

  // USDC mined 50s after the rate changed; the POST arrives 10 minutes later.
  const blockTimeMs = supersededAt + 50_000;
  const requestTimeMs = supersededAt + 600_000;

  assert.deepEqual(
    resolveValidPublishedSnapshot(map, locked.rate, locked.snapshotAt, blockTimeMs),
    locked
  );
  assert.throws(
    () => resolveValidPublishedSnapshot(map, locked.rate, locked.snapshotAt, requestTimeMs),
    /expired/i
  );
});
