import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTransactionOrigin } from './smartdooit-origin.js';

test('defaults existing requests to the Indorax origin', () => {
  assert.equal(resolveTransactionOrigin(new Headers(), 'secret'), 'INDORAX');
});

test('accepts CryptoPay origin only with the internal service key', () => {
  const headers = new Headers({
    'X-SmartDooit-Transaction-Origin': 'CRYPTOPAY',
    'X-SmartDooit-Internal-Key': 'shared-secret'
  });

  assert.equal(resolveTransactionOrigin(headers, 'shared-secret'), 'CRYPTOPAY');
  assert.equal(resolveTransactionOrigin(headers, 'different-secret'), null);
});

test('rejects unknown origins and missing internal keys', () => {
  const unknownOrigin = new Headers({
    'X-SmartDooit-Transaction-Origin': 'OTHER'
  });
  const missingKey = new Headers({
    'X-SmartDooit-Transaction-Origin': 'CRYPTOPAY'
  });

  assert.equal(resolveTransactionOrigin(unknownOrigin, 'shared-secret'), null);
  assert.equal(resolveTransactionOrigin(missingKey, 'shared-secret'), null);
});
