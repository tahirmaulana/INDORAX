import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ConversionRecord
} from '../auth/api';
import {
  toPendingConversionOperation,
  pollConversionUntilTerminal
} from './conversionFlow.js';

function conversion(
  status: ConversionRecord['status']
): ConversionRecord {
  return {
    id:
      '32edbd70-75f0-49ef-a15c-350de7ed7602',
    origin: 'INDORAX',
    direction: 'IDR_TO_USDC',
    idrAmount: '18000',
    usdcAmountAtomic: '1000000',
    rateSnapshot: '18685',
    rateSnapshotAt: '2026-12-03T00:00:00.000Z',
    taxAmountIdr: '0',
    taxRateBps: 0,
    taxType: null,
    status,
    sourceTransactionHash: null,
    payoutTransactionHash: null,
    expectedUsdcAmountAtomic: null,
    sellIntentExpiresAt: null,
    failureReason: null,
    createdAt:
      '2026-12-03T00:00:00.000Z',
    updatedAt:
      '2026-12-03T00:00:00.000Z',
    completedAt:
      status === 'COMPLETED'
        ? '2026-12-03T00:00:01.000Z'
        : null
  };
}

test('maps backend pending sell intents into the native recovery state', () => {
  const pendingSell = {
    ...conversion('PENDING'),
    direction: 'USDC_TO_IDR' as const,
    idrAmount: null,
    usdcAmountAtomic: null,
    expectedUsdcAmountAtomic: '1250000',
    sellIntentExpiresAt: '2026-12-03T00:30:00.000Z',
    sourceTransactionHash: '0x' + '1'.repeat(64)
  };

  assert.deepEqual(toPendingConversionOperation(pendingSell, 6), {
    direction: 'SELL',
    amount: '1.25',
    rateSnapshot: 18685,
    snapshotAt: '2026-12-03T00:00:00.000Z',
    conversionId: pendingSell.id,
    transactionHash: pendingSell.sourceTransactionHash,
    expectedUsdcAmountAtomic: '1250000',
    sellIntentExpiresAt: '2026-12-03T00:30:00.000Z'
  });
});

test(
  'polls a processing conversion until it reaches a terminal state',
  async () => {
    const updates:
      ConversionRecord['status'][] = [];

    let calls = 0;

    const result =
      await pollConversionUntilTerminal(
        conversion('PROCESSING'),
        async () => {
          calls += 1;

          return conversion(
            calls === 1
              ? 'PROCESSING'
              : 'COMPLETED'
          );
        },
        (current) => {
          updates.push(current.status);
        },
        0,
        4
      );

    assert.equal(
      result.status,
      'COMPLETED'
    );

    assert.equal(calls, 2);

    assert.deepEqual(
      updates,
      ['PROCESSING', 'COMPLETED']
    );
  }
);

test(
  'returns a pending conversion after the polling limit',
  async () => {
    let calls = 0;

    const result =
      await pollConversionUntilTerminal(
        conversion('PENDING'),
        async () => {
          calls += 1;
          return conversion('PENDING');
        },
        () => undefined,
        0,
        2
      );

    assert.equal(
      result.status,
      'PENDING'
    );

    assert.equal(calls, 2);
  }
);
