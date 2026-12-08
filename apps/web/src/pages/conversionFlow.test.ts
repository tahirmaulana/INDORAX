import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ConversionRecord
} from '../auth/api';
import {
  getQuoteLockRemainingSeconds,
  parsePendingConversionOperation,
  pollConversionUntilTerminal
} from './conversionFlow.js';

function conversion(
  status: ConversionRecord['status']
): ConversionRecord {
  return {
    id:
      '32edbd70-75f0-49ef-a15c-350de7ed7602',
    direction: 'IDR_TO_USDC',
    idrAmount: '18000',
    usdcAmountAtomic: '1000000',
    rateSnapshot: '18685',
    taxAmountIdr: '0',
    taxRateBps: 0,
    taxType: null,
    status,
    sourceTransactionHash: null,
    payoutTransactionHash: null,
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

test(
  'parses pending operations and rejects invalid retry data',
  () => {
    assert.deepEqual(
      parsePendingConversionOperation(
        JSON.stringify({
          direction: 'BUY',
          amount: '18000',
          rateSnapshot: 18685,
          snapshotAt:
            '2026-12-05T04:00:00.000Z',
          idempotencyKey: 'buy:key-1'
        })
      ),
      {
        direction: 'BUY',
        amount: '18000',
        rateSnapshot: 18685,
        snapshotAt:
          '2026-12-05T04:00:00.000Z',
        idempotencyKey: 'buy:key-1'
      }
    );

    assert.equal(
      parsePendingConversionOperation(
        JSON.stringify({
          direction: 'SELL',
          amount: '1.5',
          rateSnapshot: 18685,
          snapshotAt:
            '2026-12-05T04:00:00.000Z',
          transactionHash: 'invalid'
        })
      ),
      null
    );
  }
);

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

test('calculates quote-lock remaining seconds accurately', () => {
  assert.equal(getQuoteLockRemainingSeconds(60_000, 0), 60);
  assert.equal(getQuoteLockRemainingSeconds(60_000, 1), 60);
  assert.equal(getQuoteLockRemainingSeconds(60_000, 21_000), 39);
  assert.equal(getQuoteLockRemainingSeconds(60_000, 59_500), 1);
  assert.equal(getQuoteLockRemainingSeconds(60_000, 60_000), 0);
  assert.equal(getQuoteLockRemainingSeconds(60_000, 75_000), 0);
});
