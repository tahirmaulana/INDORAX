import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ConversionRecord,
  DepositRecord,
  WithdrawalRecord
} from '../auth/api';
import {
  combineTransactionHistory,
  estimateBuyBreakdown,
  estimateSellBreakdown,
  filterConversions,
  filterTransactionHistory,
  formatHistoryIdr,
  formatHistoryRate,
  formatHistoryUsdc,
  formatTaxRatePercent,
  getConversionTxHash,
  getHistoryIdrBreakdown,
  getTransactionTypeLabel,
  maxBuyPrincipalForBalance,
  shortenTxHash
} from './historyFormat.js';

function makeRecord(
  overrides: Partial<ConversionRecord> = {}
): ConversionRecord {
  return {
    id: '32edbd70-75f0-49ef-a15c-350de7ed7602',
    origin: 'INDORAX',
    direction: 'IDR_TO_USDC',
    idrAmount: '18000',
    usdcAmountAtomic: '1000000',
    rateSnapshot: '18000',
    rateSnapshotAt: null,
    taxAmountIdr: '0',
    taxRateBps: 0,
    taxType: null,
    status: 'COMPLETED',
    sourceTransactionHash: null,
    payoutTransactionHash: null,
    expectedUsdcAmountAtomic: null,
    sellIntentExpiresAt: null,
    failureReason: null,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:01.000Z',
    completedAt: '2026-12-05T00:00:01.000Z',
    ...overrides
  };
}

test('formats IDR, USDC, and rate snapshots using integer BigInt math', () => {
  assert.equal(formatHistoryIdr(null), 'Menunggu konfirmasi');
  assert.equal(
    formatHistoryIdr('18000'),
    `${(18000n).toLocaleString('id-ID')} IDR`
  );

  assert.equal(formatHistoryUsdc(null, 6), 'Menunggu konfirmasi');
  assert.equal(formatHistoryUsdc('1000000', 6), '1 USDC');
  assert.equal(formatHistoryUsdc('1250000', 6), '1,25 USDC');
  assert.equal(
    formatHistoryUsdc('1234567890', 6),
    `${(1234n).toLocaleString('id-ID')},56789 USDC`
  );

  assert.equal(
    formatHistoryRate('18685'),
    `1 USDC = ${(18685n).toLocaleString('id-ID')} IDR`
  );
});

test('filters conversion records by direction', () => {
  const buy = makeRecord({ id: 'buy-1', direction: 'IDR_TO_USDC' });
  const sell = makeRecord({ id: 'sell-1', direction: 'USDC_TO_IDR' });
  const all = [buy, sell];

  assert.deepEqual(filterConversions(all, 'ALL'), [buy, sell]);
  assert.deepEqual(filterConversions(all, 'IDR_TO_USDC'), [buy]);
  assert.deepEqual(filterConversions(all, 'USDC_TO_IDR'), [sell]);
});

test('combines and filters conversion, deposit, and withdrawal history by time', () => {
  const conversion = makeRecord({
    id: 'conversion-1',
    direction: 'USDC_TO_IDR',
    createdAt: '2026-12-05T00:00:00.000Z'
  });
  const deposit: DepositRecord = {
    id: 'deposit-1',
    origin: 'INDORAX',
    amount: 25_000,
    currency: 'IDR',
    status: 'COMPLETED',
    createdAt: '2026-12-05T00:00:02.000Z',
    completedAt: '2026-12-05T00:00:03.000Z',
    failureReason: null
  };
  const withdrawal: WithdrawalRecord = {
    id: 'withdrawal-1',
    origin: 'INDORAX',
    amount: 15_000,
    currency: 'IDR',
    status: 'PROCESSING',
    createdAt: '2026-12-05T00:00:01.000Z',
    completedAt: null,
    failureReason: null
  };

  const combined = combineTransactionHistory(
    [conversion],
    [deposit],
    [withdrawal]
  );

  assert.deepEqual(
    combined.map((item) => `${item.kind}:${item.record.id}`),
    ['DEPOSIT:deposit-1', 'WITHDRAWAL:withdrawal-1', 'CONVERSION:conversion-1']
  );
  assert.deepEqual(
    filterTransactionHistory(combined, 'XOPAY_DEPOSIT'),
    [{ kind: 'DEPOSIT', record: deposit }]
  );
  assert.deepEqual(
    filterTransactionHistory(combined, 'XOPAY_WITHDRAWAL'),
    [{ kind: 'WITHDRAWAL', record: withdrawal }]
  );
  assert.deepEqual(
    filterTransactionHistory(combined, 'USDC_TO_IDR'),
    [{ kind: 'CONVERSION', record: conversion }]
  );
});

test('labels only CryptoPay-originated history rows with the CryptoPay prefix', () => {
  const buy = makeRecord({
    origin: 'CRYPTOPAY',
    direction: 'IDR_TO_USDC'
  });
  const sell = makeRecord({
    origin: 'CRYPTOPAY',
    direction: 'USDC_TO_IDR'
  });
  const regularBuy = makeRecord({ direction: 'IDR_TO_USDC' });
  const deposit: DepositRecord = {
    id: 'deposit-cryptopay',
    origin: 'CRYPTOPAY',
    amount: 1_000,
    currency: 'IDR',
    status: 'COMPLETED',
    createdAt: '2026-12-05T00:00:00.000Z',
    completedAt: '2026-12-05T00:00:01.000Z',
    failureReason: null
  };
  const withdrawal: WithdrawalRecord = {
    id: 'withdrawal-cryptopay',
    origin: 'CRYPTOPAY',
    amount: 2_000,
    currency: 'IDR',
    status: 'COMPLETED',
    createdAt: '2026-12-05T00:00:00.000Z',
    completedAt: '2026-12-05T00:00:01.000Z',
    failureReason: null
  };

  assert.equal(
    getTransactionTypeLabel({ kind: 'CONVERSION', record: buy }),
    'CryptoPay: beli USDC'
  );
  assert.equal(
    getTransactionTypeLabel({ kind: 'CONVERSION', record: sell }),
    'CryptoPay: jual USDC'
  );
  assert.equal(
    getTransactionTypeLabel({ kind: 'DEPOSIT', record: deposit }),
    'CryptoPay: deposit'
  );
  assert.equal(
    getTransactionTypeLabel({ kind: 'WITHDRAWAL', record: withdrawal }),
    'CryptoPay: withdrawal'
  );
  assert.equal(
    getTransactionTypeLabel({ kind: 'CONVERSION', record: regularBuy }),
    'Beli USDC'
  );
});

test('extracts and shortens conversion transaction hashes', () => {
  const payoutHash =
    '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const sourceHash =
    '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  assert.equal(
    getConversionTxHash(
      makeRecord({
        sourceTransactionHash: sourceHash,
        payoutTransactionHash: payoutHash
      })
    ),
    payoutHash
  );
  assert.equal(
    getConversionTxHash(
      makeRecord({
        sourceTransactionHash: sourceHash,
        payoutTransactionHash: null
      })
    ),
    sourceHash
  );
  assert.equal(getConversionTxHash(makeRecord()), null);

  assert.equal(shortenTxHash(payoutHash), '0xaaaaaa...aaaaaa');
  assert.equal(shortenTxHash('0x1234'), '0x1234');
});

test('formats tax rates and computes BigInt buy/sell tax breakdowns', () => {
  assert.equal(formatTaxRatePercent(0), '0%');
  assert.equal(formatTaxRatePercent(21), '0,21%');
  assert.equal(formatTaxRatePercent(100), '1%');
  assert.equal(formatTaxRatePercent(110), '1,1%');
  assert.equal(formatTaxRatePercent(10_000), '100%');

  assert.deepEqual(estimateSellBreakdown(1_000_000n, 21), {
    grossIdr: 1_000_000n,
    taxAmountIdr: 2_100n,
    netIdr: 997_900n,
    taxRateBps: 21
  });
  assert.deepEqual(estimateSellBreakdown(476n, 21), {
    grossIdr: 476n,
    taxAmountIdr: 0n,
    netIdr: 476n,
    taxRateBps: 21
  });

  assert.deepEqual(estimateBuyBreakdown(100_000n, 0), {
    principalIdr: 100_000n,
    taxAmountIdr: 0n,
    totalIdr: 100_000n,
    taxRateBps: 0
  });
  assert.deepEqual(estimateBuyBreakdown(100_000n, 110), {
    principalIdr: 100_000n,
    taxAmountIdr: 1_100n,
    totalIdr: 101_100n,
    taxRateBps: 110
  });

  assert.equal(maxBuyPrincipalForBalance(100_000n, 0), 100_000n);
  assert.equal(maxBuyPrincipalForBalance(101_100n, 110), 100_000n);
  assert.equal(maxBuyPrincipalForBalance(0n, 110), 0n);
});

test('builds history IDR breakdown from snapshotted conversion fields', () => {
  assert.equal(
    getHistoryIdrBreakdown(makeRecord({ idrAmount: null })),
    null
  );

  const sellBreakdown = getHistoryIdrBreakdown(
    makeRecord({
      direction: 'USDC_TO_IDR',
      idrAmount: '1000000',
      taxAmountIdr: '2100',
      taxRateBps: 21,
      taxType: 'PPH22_FINAL'
    })
  );
  assert.deepEqual(sellBreakdown, {
    grossLabel: 'Bruto',
    grossFormatted: `${(1_000_000n).toLocaleString('id-ID')} IDR`,
    taxLabel: 'PPh 22 Final (0,21%)',
    taxFormatted: `-${(2_100n).toLocaleString('id-ID')} IDR`,
    netLabel: 'Neto',
    netIdr: 997_900n,
    netFormatted: `${(997_900n).toLocaleString('id-ID')} IDR`
  });

  const buyZeroTax = getHistoryIdrBreakdown(
    makeRecord({
      direction: 'IDR_TO_USDC',
      idrAmount: '18000',
      taxAmountIdr: '0',
      taxRateBps: 0,
      taxType: null
    })
  );
  assert.deepEqual(buyZeroTax, {
    grossLabel: 'Pokok',
    grossFormatted: `${(18_000n).toLocaleString('id-ID')} IDR`,
    taxLabel: 'Pajak (0%)',
    taxFormatted: '0 IDR',
    netLabel: 'Total',
    netIdr: 18_000n,
    netFormatted: `${(18_000n).toLocaleString('id-ID')} IDR`
  });

  const buyWithPpn = getHistoryIdrBreakdown(
    makeRecord({
      direction: 'IDR_TO_USDC',
      idrAmount: '100000',
      taxAmountIdr: '1100',
      taxRateBps: 110,
      taxType: 'PPN'
    })
  );
  assert.deepEqual(buyWithPpn, {
    grossLabel: 'Pokok',
    grossFormatted: `${(100_000n).toLocaleString('id-ID')} IDR`,
    taxLabel: 'PPN (1,1%)',
    taxFormatted: `+${(1_100n).toLocaleString('id-ID')} IDR`,
    netLabel: 'Total',
    netIdr: 101_100n,
    netFormatted: `${(101_100n).toLocaleString('id-ID')} IDR`
  });

  const legacyRecord = {
    ...makeRecord({
      direction: 'USDC_TO_IDR',
      idrAmount: '50000'
    }),
    taxAmountIdr: undefined,
    taxRateBps: undefined,
    taxType: undefined
  } as unknown as ConversionRecord;
  assert.deepEqual(getHistoryIdrBreakdown(legacyRecord), {
    grossLabel: 'Bruto',
    grossFormatted: `${(50_000n).toLocaleString('id-ID')} IDR`,
    taxLabel: 'Pajak (0%)',
    taxFormatted: '0 IDR',
    netLabel: 'Neto',
    netIdr: 50_000n,
    netFormatted: `${(50_000n).toLocaleString('id-ID')} IDR`
  });
});
