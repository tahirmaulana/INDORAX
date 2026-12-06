import assert from 'node:assert/strict';
import test from 'node:test';
import { recordPublishedSnapshot, type RateSnapshot } from './tokocrypto.js';

function makeSnapshot(index: number, rate = 18_000): RateSnapshot {
  return {
    symbol: 'USDCIDR',
    rate,
    snapshotAt: `2026-12-06T00:${String(index).padStart(2, '0')}:00.000Z`,
    sourceOpenTime: index * 1000
  };
}

test('caps published USDC snapshots and evicts oldest entries first', () => {
  const map = new Map<string, RateSnapshot>();
  const s1 = makeSnapshot(1);
  const s2 = makeSnapshot(2);
  const s3 = makeSnapshot(3);

  recordPublishedSnapshot(map, s1, 2);
  recordPublishedSnapshot(map, s2, 2);
  recordPublishedSnapshot(map, s3, 2);

  assert.equal(map.size, 2);
  assert.equal(map.has(`${s1.snapshotAt}:${s1.rate}`), false);
  assert.equal(map.has(`${s2.snapshotAt}:${s2.rate}`), true);
  assert.equal(map.has(`${s3.snapshotAt}:${s3.rate}`), true);
});
