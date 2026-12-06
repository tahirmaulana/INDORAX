import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateIdrTax,
  idrToUsdcAtomic,
  loadTaxConfig,
  parseHistoryLimit,
  parseIdrAmount,
  parseTaxBps,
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

test('calculates integer IDR tax with floor rounding favoring the user', () => {
  // At 21 bps: 476 * 21 = 9996 -> 0; 477 * 21 = 10017 -> 1
  assert.deepEqual(calculateIdrTax(1n, 21), {
    taxAmountIdr: 0n,
    netIdr: 1n
  });
  assert.deepEqual(calculateIdrTax(476n, 21), {
    taxAmountIdr: 0n,
    netIdr: 476n
  });
  assert.deepEqual(calculateIdrTax(477n, 21), {
    taxAmountIdr: 1n,
    netIdr: 476n
  });

  // 4761 * 21 = 99981 -> 9; 4762 * 21 = 100002 -> 10
  assert.deepEqual(calculateIdrTax(4_761n, 21), {
    taxAmountIdr: 9n,
    netIdr: 4_752n
  });
  assert.deepEqual(calculateIdrTax(4_762n, 21), {
    taxAmountIdr: 10n,
    netIdr: 4_752n
  });

  assert.deepEqual(calculateIdrTax(1_000_000n, 21), {
    taxAmountIdr: 2_100n,
    netIdr: 997_900n
  });
  assert.deepEqual(calculateIdrTax(0n, 21), {
    taxAmountIdr: 0n,
    netIdr: 0n
  });
  assert.deepEqual(calculateIdrTax(1_000_000n, 0), {
    taxAmountIdr: 0n,
    netIdr: 1_000_000n
  });
  assert.deepEqual(calculateIdrTax(1_000_000n, 10_000), {
    taxAmountIdr: 1_000_000n,
    netIdr: 0n
  });

  assert.throws(() => calculateIdrTax(-1n, 21));
  assert.throws(() => calculateIdrTax(1_000n, -1));
  assert.throws(() => calculateIdrTax(1_000n, 10_001));
  assert.throws(() => calculateIdrTax(1_000n, 0.21));
});

test('parses and validates tax bps env config with defaults', () => {
  assert.equal(parseTaxBps(undefined, 21, 'SELL_TAX_BPS'), 21);
  assert.equal(parseTaxBps('', 21, 'SELL_TAX_BPS'), 21);
  assert.equal(parseTaxBps('   ', 0, 'BUY_TAX_BPS'), 0);
  assert.equal(parseTaxBps('0', 21, 'SELL_TAX_BPS'), 0);
  assert.equal(parseTaxBps(' 21 ', 0, 'SELL_TAX_BPS'), 21);
  assert.equal(parseTaxBps('10000', 0, 'SELL_TAX_BPS'), 10_000);

  assert.deepEqual(loadTaxConfig({}), {
    buyTaxBps: 0,
    sellTaxBps: 21
  });
  assert.deepEqual(
    loadTaxConfig({ BUY_TAX_BPS: '110', SELL_TAX_BPS: '0' }),
    {
      buyTaxBps: 110,
      sellTaxBps: 0
    }
  );

  for (const invalid of ['-1', '10001', '0.21', 'abc', '01', '+21']) {
    assert.throws(() => parseTaxBps(invalid, 21, 'SELL_TAX_BPS'));
    assert.throws(() => loadTaxConfig({ SELL_TAX_BPS: invalid }));
    assert.throws(() => loadTaxConfig({ BUY_TAX_BPS: invalid }));
  }
});
