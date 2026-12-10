import assert from 'node:assert/strict';
import test from 'node:test';
import type { CryptoPayConversionConfig } from '../api/client';
import {
  estimateBuy,
  parseIdrAmount
} from './conversionBuyFlow';

const config: CryptoPayConversionConfig = {
  network: { name: 'test', chainId: 1 },
  token: {
    symbol: 'USDC',
    contractAddress: '0x0000000000000000000000000000000000000001',
    decimals: 6
  },
  conversion: {
    idrPerUsdc: 15_000,
    snapshotAt: '2025-01-01T00:00:00.000Z',
    sourceOpenTime: 0,
    feeRate: 0,
    buyTaxBps: 110,
    sellTaxBps: 0,
    treasuryWalletAddress: null
  }
};

test('parses positive whole-IDR buy amounts', () => {
  assert.equal(parseIdrAmount('100000'), 100_000n);
  assert.equal(parseIdrAmount('0'), null);
  assert.equal(parseIdrAmount('1.5'), null);
  assert.equal(parseIdrAmount('-1'), null);
});

test('estimates USDC and includes the buy tax in required IDR', () => {
  assert.deepEqual(estimateBuy(100_000n, config), {
    principalIdr: 100_000n,
    taxIdr: 1_100n,
    totalIdr: 101_100n,
    usdcAtomic: 6_666_666n
  });
});

test('rejects invalid quote parameters and amounts too small for USDC', () => {
  assert.equal(estimateBuy(0n, config), null);
  assert.equal(
    estimateBuy(1n, {
      ...config,
      conversion: { ...config.conversion, idrPerUsdc: 2_000_000 }
    }),
    null
  );
  assert.equal(
    estimateBuy(100_000n, {
      ...config,
      conversion: { ...config.conversion, idrPerUsdc: 0 }
    }),
    null
  );
});
