import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversionRecord } from '../auth/api';
import {
  filterConversions,
  formatHistoryIdr,
  formatHistoryRate,
  formatHistoryUsdc,
  getConversionTxHash,
  shortenTxHash
} from './historyFormat.js';

function makeRecord(
  overrides: Partial<ConversionRecord> = {}
): ConversionRecord {
  return {
    id: '32edbd70-75f0-49ef-a15c-350de7ed7602',
    direction: 'IDR_TO_USDC',
    idrAmount: '18000',
    usdcAmountAtomic: '1000000',
    rateSnapshot: '18000',
    status: 'COMPLETED',
    sourceTransactionHash: null,
    payoutTransactionHash: null,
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
