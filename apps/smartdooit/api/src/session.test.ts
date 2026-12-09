import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionToken, readSessionToken } from './session.js';

const key = Buffer.alloc(32, 7);

function providerToken(expiresAt: number): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(expiresAt / 1000) })
  ).toString('base64url');
  return `header.${payload}.signature`;
}

test('wraps the provider token in an authenticated opaque session', () => {
  const now = Date.now();
  const token = providerToken(now + 60_000);
  const session = createSessionToken(token, key, now);

  assert.notEqual(session, token);
  assert.equal(readSessionToken(session, key, now), token);
});

test('rejects altered, expired, and wrongly encrypted sessions', () => {
  const now = Date.now();
  const session = createSessionToken(
    providerToken(now + 60_000),
    key,
    now
  );
  const altered = `${session.slice(0, -1)}${session.endsWith('a') ? 'b' : 'a'}`;

  assert.equal(readSessionToken(altered, key, now), null);
  assert.equal(readSessionToken(session, Buffer.alloc(32, 8), now), null);
  assert.equal(
    readSessionToken(session, key, now + 60_001),
    null
  );
});

test('rejects provider tokens without a future JWT expiry', () => {
  const now = Date.now();
  assert.throws(
    () => createSessionToken(providerToken(now - 1), key, now),
    /valid expiry/
  );
});
