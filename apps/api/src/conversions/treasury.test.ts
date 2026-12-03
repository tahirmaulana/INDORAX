import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTreasuryAddress } from './treasury.js';

const ownerAddress =
  '0x52908400098527886E0F7030069857D2E4169EE7';

test('uses the canonical owner wallet when no treasury override is set', () => {
  assert.equal(
    resolveTreasuryAddress(undefined, ownerAddress),
    ownerAddress
  );
});

test('accepts a matching treasury override case-insensitively', () => {
  assert.equal(
    resolveTreasuryAddress(ownerAddress.toLowerCase(), ownerAddress),
    ownerAddress
  );
});

test('rejects invalid or mismatched treasury overrides', () => {
  assert.equal(
    resolveTreasuryAddress('not-an-address', ownerAddress),
    null
  );
  assert.equal(
    resolveTreasuryAddress(
      '0xde709f2102306220921060314715629080e2fb77',
      ownerAddress
    ),
    null
  );
});
