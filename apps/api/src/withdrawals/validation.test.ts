import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeWithdrawalEmail,
  parseWithdrawalAmount,
  parseWithdrawalIdempotencyKey
} from './validation.js';

test('normalizes and validates customer email references', () => {
  assert.equal(
    normalizeWithdrawalEmail('  Customer@Example.com '),
    'customer@example.com'
  );
  assert.equal(normalizeWithdrawalEmail('not-an-email'), null);
  assert.equal(normalizeWithdrawalEmail(null), null);
});

test('accepts only positive safe integer IDR amounts', () => {
  assert.equal(parseWithdrawalAmount(1_000), 1_000n);
  assert.equal(parseWithdrawalAmount(0), null);
  assert.equal(parseWithdrawalAmount(1.5), null);
  assert.equal(parseWithdrawalAmount(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parseWithdrawalAmount('1000'), null);
});

test('requires a bounded idempotency key', () => {
  assert.equal(parseWithdrawalIdempotencyKey(' request-1 '), 'request-1');
  assert.equal(parseWithdrawalIdempotencyKey(undefined), null);
  assert.equal(parseWithdrawalIdempotencyKey('x'.repeat(129)), null);
});
