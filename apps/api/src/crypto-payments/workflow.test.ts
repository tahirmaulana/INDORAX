import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canCreditCryptoPayment,
  canPayoutCryptoPayment,
  isCryptoPaymentTerminal,
  transitionCryptoPayment
} from './workflow.js';

test('Crypto Pay transitions are ordered and idempotent', () => {
  assert.equal(transitionCryptoPayment('CHECKOUT_PENDING', 'LOCK_PENDING'), 'LOCK_PENDING');
  assert.equal(transitionCryptoPayment('LOCK_PENDING', 'LOCK_PENDING'), 'LOCK_PENDING');
  assert.equal(transitionCryptoPayment('LOCK_PENDING', 'CREDIT_PENDING'), 'CREDIT_PENDING');
  assert.equal(transitionCryptoPayment('CREDIT_PENDING', 'PAYOUT_PENDING'), 'PAYOUT_PENDING');
  assert.equal(transitionCryptoPayment('PAYOUT_PENDING', 'COMPLETED'), 'COMPLETED');
  assert.equal(isCryptoPaymentTerminal('COMPLETED'), true);
  assert.equal(isCryptoPaymentTerminal('FAILED'), true);
});

test('Crypto Pay cannot credit before lock or pay before withdrawal completion', () => {
  assert.equal(canCreditCryptoPayment('LOCK_PENDING', null), false);
  assert.equal(canCreditCryptoPayment('LOCK_PENDING', '0xlock'), true);
  assert.equal(canPayoutCryptoPayment('CREDIT_PENDING', 'PENDING'), false);
  assert.equal(canPayoutCryptoPayment('CREDIT_PENDING', 'PROCESSING'), false);
  assert.equal(canPayoutCryptoPayment('CREDIT_PENDING', 'COMPLETED'), true);
});

test('Crypto Pay rejects skipped and terminal state transitions', () => {
  assert.throws(
    () => transitionCryptoPayment('CHECKOUT_PENDING', 'COMPLETED'),
    /Invalid Crypto Pay transition/
  );
  assert.throws(
    () => transitionCryptoPayment('FAILED', 'PAYOUT_PENDING'),
    /Invalid Crypto Pay transition/
  );
});
