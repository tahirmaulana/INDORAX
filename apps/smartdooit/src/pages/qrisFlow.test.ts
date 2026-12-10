import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateNetIdrAtRate,
  getQrisConservativeRate,
  minimumUsdcAtomicForNetIdr,
  parseQrisFlow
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

test('QRIS flow preserves its mode without persisting the transaction PIN', () => {
  const paymentReference = '123e4567-e89b-42d3-a456-426614174000';
  const savedFlow = {
    version: 1,
    mode: 'ONE_BUTTON',
    sellConfirmationRequired: false,
    stage: 'RESOLVED',
    qr: 'signed-qr',
    resolution: {
      paymentIntent: {
        id: '123e4567-e89b-42d3-a456-426614174001',
        payee: { username: 'merchant', displayName: 'Merchant' },
        amount: 25_000,
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    },
    amountInput: '25000',
    paymentAmount: 25_000,
    rateSnapshot: 15_000,
    rateSnapshotAt: new Date().toISOString(),
    tokenDecimals: 6,
    sellTaxBps: 200,
    sellAmount: '2.5',
    sellIdempotencyKey: paymentReference,
    sellSubmitted: false,
    netProceedsIdr: 0,
    completedSellIds: [],
    sellTransactionHashes: [
      `0x${'a'.repeat(64)}`
    ],
    withdrawalIdempotencyKey: '123e4567-e89b-42d3-a456-426614174002',
    withdrawalSubmitted: false,
    paymentReference,
    paymentSubmitted: false,
    pin: '12345678'
  };

  const restored = parseQrisFlow(savedFlow);

  assert.equal(restored.mode, 'ONE_BUTTON');
  assert.equal(restored.paymentMethod, 'QRIS');
  assert.equal(restored.gpnDebitCardLast4, null);
  assert.equal(restored.sellConfirmationRequired, false);
  assert.deepEqual(restored.sellTransactionHashes, [
    `0x${'a'.repeat(64)}`
  ]);
  assert.equal('pin' in restored, false);
});

test('QRIS flow rejects malformed persisted sell transaction hashes', () => {
  const paymentReference = '123e4567-e89b-42d3-a456-426614174000';
  const savedFlow = {
    version: 1,
    stage: 'RESOLVED',
    qr: 'signed-qr',
    resolution: {
      paymentIntent: {
        id: '123e4567-e89b-42d3-a456-426614174001',
        payee: { username: 'merchant', displayName: 'Merchant' },
        amount: 25_000,
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    },
    amountInput: '25000',
    paymentAmount: 25_000,
    rateSnapshot: 15_000,
    rateSnapshotAt: new Date().toISOString(),
    tokenDecimals: 6,
    sellTaxBps: 200,
    sellAmount: '2.5',
    sellIdempotencyKey: paymentReference,
    sellSubmitted: false,
    netProceedsIdr: 0,
    completedSellIds: [],
    sellTransactionHashes: ['not-a-transaction-hash'],
    withdrawalIdempotencyKey: '123e4567-e89b-42d3-a456-426614174002',
    withdrawalSubmitted: false,
    paymentReference,
    paymentSubmitted: false
  };

  assert.throws(() => parseQrisFlow(savedFlow), /flow QRIS tersimpan tidak lengkap/i);
});

test('gpn-debit flow restores a Tap Card request without a QR payload', () => {
  const paymentReference = '123e4567-e89b-42d3-a456-426614174000';
  const restored = parseQrisFlow({
    version: 1,
    mode: 'ONE_BUTTON',
    paymentMethod: 'GPN_DEBIT',
    gpnDebitCardLast4: '1234',
    sellConfirmationRequired: false,
    stage: 'RESOLVED',
    qr: '',
    resolution: {
      paymentIntent: {
        id: '123e4567-e89b-42d3-a456-426614174001',
        payee: { username: 'merchant', displayName: 'Merchant' },
        amount: 25_000,
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    },
    amountInput: '25000',
    paymentAmount: 25_000,
    rateSnapshot: 15_000,
    rateSnapshotAt: new Date().toISOString(),
    tokenDecimals: 6,
    sellTaxBps: 200,
    sellAmount: '2.5',
    sellIdempotencyKey: paymentReference,
    sellSubmitted: false,
    netProceedsIdr: 0,
    completedSellIds: [],
    sellTransactionHashes: [],
    withdrawalIdempotencyKey: '123e4567-e89b-42d3-a456-426614174002',
    withdrawalSubmitted: false,
    paymentReference,
    paymentSubmitted: false
  });

  assert.equal(restored.paymentMethod, 'GPN_DEBIT');
  assert.equal(restored.gpnDebitCardLast4, '1234');
  assert.equal(restored.qr, '');
});
