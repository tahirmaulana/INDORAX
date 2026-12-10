import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateNetIdrAtRate,
  getQrisConservativeRate,
  minimumUsdcAtomicForNetIdr
} from './qrisFlow';

test('QRIS conservative rate applies a 1 percent haircut', () => {
  assert.equal(getQrisConservativeRate(10_000), 9_900);
  assert.equal(getQrisConservativeRate(1), null);
});

test('minimum USDC amount covers the QR after sell tax and atomic rounding', () => {
  const decimals = 6;
  const minimum = minimumUsdcAtomicForNetIdr(
    100_000,
    10_000,
    200,
    decimals
  );

  if (minimum === null) {
    assert.fail('Expected a minimum USDC amount for the QR.');
  }
  const net = estimateNetIdrAtRate(minimum, 9_900, 200, decimals);
  const belowMinimum = estimateNetIdrAtRate(
    minimum - 1n,
    9_900,
    200,
    decimals
  );

  assert.ok(net !== null && net >= 100_000n);
  assert.ok(belowMinimum === null || belowMinimum < 100_000n);
});

test('QRIS rate and tax inputs reject invalid values', () => {
  assert.equal(getQrisConservativeRate(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(estimateNetIdrAtRate(1n, 9_900, 10_001, 6), null);
  assert.equal(minimumUsdcAtomicForNetIdr(1, 10_000, 10_000, 6), null);
});
