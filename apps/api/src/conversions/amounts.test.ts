import assert from 'node:assert/strict';
import test from 'node:test';
import {
  idrToUsdcAtomic,
  parseHistoryLimit,
  parseIdrAmount,
  usdcAtomicToIdr
} from './amounts.js';

test('parses positive whole-number IDR amounts exactly', () => {
  assert.equal(parseIdrAmount('18000'), 18_000n);
  assert.equal(parseIdrAmount('9007199254740993'), 9_007_199_254_740_993n);
});

test('rejects invalid and out-of-range IDR amounts', () => {
  for (const value of ['', '0', '-1', '1.5', '01', 18000, null]) {
    assert.throws(() => parseIdrAmount(value));
  }

  assert.throws(() =>
    parseIdrAmount('9223372036854775808')
  );
});

test('converts between IDR and USDC atomic units without floating point', () => {
  assert.equal(idrToUsdcAtomic(18_000n, 18_000n), 1_000_000n);
  assert.equal(idrToUsdcAtomic(50_000n, 18_000n), 2_777_777n);
  assert.equal(usdcAtomicToIdr(1_000_000n, 18_000n), 18_000n);
  assert.equal(usdcAtomicToIdr(1_000_001n, 18_000n), 18_000n);
});

test('supports dynamic IDR per USDC rates', () => {
  assert.equal(idrToUsdcAtomic(18_689n, 18_689n), 1_000_000n);
  assert.equal(usdcAtomicToIdr(1_000_000n, 18_689n), 18_689n);
  assert.throws(() => idrToUsdcAtomic(18_689n, 0n));
  assert.throws(() => usdcAtomicToIdr(1_000_000n, -1n));
});

test('parses history limit with default and bounds', () => {
  assert.equal(parseHistoryLimit(undefined), 50);
  assert.equal(parseHistoryLimit(''), 50);
  assert.equal(parseHistoryLimit('1'), 1);
  assert.equal(parseHistoryLimit('100'), 100);

  for (const invalid of ['0', '-5', '101', 'abc', '1.5']) {
    assert.throws(() => parseHistoryLimit(invalid));
  }
});
