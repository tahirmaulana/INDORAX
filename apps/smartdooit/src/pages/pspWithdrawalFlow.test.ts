import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getPspWithdrawalStatusLabel,
  isPspWithdrawalActive,
  parsePspWithdrawalAmount
} from './pspWithdrawalFlow';

test('parses positive safe integer IDR withdrawal amounts', () => {
  assert.equal(parsePspWithdrawalAmount('125000'), 125_000);
  assert.equal(parsePspWithdrawalAmount('0'), null);
  assert.equal(parsePspWithdrawalAmount('-1'), null);
  assert.equal(parsePspWithdrawalAmount('1.5'), null);
  assert.equal(parsePspWithdrawalAmount('9007199254740992'), null);
});

test('recognizes pending withdrawal states and provides status labels', () => {
  const base = {
    id: 'withdrawal-1',
    origin: 'CRYPTOPAY' as const,
    amount: 25_000,
    currency: 'IDR' as const,
    createdAt: new Date().toISOString(),
    completedAt: null,
    failureReason: null
  };

  assert.equal(
    isPspWithdrawalActive({ ...base, status: 'PENDING' }),
    true
  );
  assert.equal(
    isPspWithdrawalActive({ ...base, status: 'PROCESSING' }),
    true
  );
  assert.equal(
    isPspWithdrawalActive({ ...base, status: 'COMPLETED' }),
    false
  );
  assert.equal(getPspWithdrawalStatusLabel('FAILED'), 'Gagal');
});
