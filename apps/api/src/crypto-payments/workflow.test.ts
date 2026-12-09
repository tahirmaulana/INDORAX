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
  assert.equal(transitionCryptoPayment('CREDIT_PENDING', 'REFUND_PENDING'), 'REFUND_PENDING');
  assert.equal(transitionCryptoPayment('REFUND_PENDING', 'REFUND_CLAIMABLE'), 'REFUND_CLAIMABLE');
  assert.equal(transitionCryptoPayment('REFUND_CLAIMABLE', 'REFUNDED'), 'REFUNDED');
  assert.equal(transitionCryptoPayment('REFUND_PENDING', 'REFUNDED'), 'REFUNDED');
  assert.equal(transitionCryptoPayment('PAYOUT_PENDING', 'RESOLUTION_PENDING'), 'RESOLUTION_PENDING');
  assert.equal(transitionCryptoPayment('RESOLUTION_PENDING', 'COMPLETED'), 'COMPLETED');
  assert.equal(isCryptoPaymentTerminal('COMPLETED'), true);
  assert.equal(isCryptoPaymentTerminal('REFUNDED'), true);
  assert.equal(isCryptoPaymentTerminal('REFUND_CLAIMABLE'), false);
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
    () => transitionCryptoPayment('PAYOUT_PENDING', 'COMPLETED'),
    /Invalid Crypto Pay transition/
  );
  assert.throws(
    () => transitionCryptoPayment('PAYOUT_PENDING', 'FAILED'),
    /Invalid Crypto Pay transition/
  );
  assert.throws(
    () => transitionCryptoPayment('REFUND_CLAIMABLE', 'FAILED'),
    /Invalid Crypto Pay transition/
  );
  assert.throws(
    () => transitionCryptoPayment('FAILED', 'PAYOUT_PENDING'),
    /Invalid Crypto Pay transition/
  );
});
