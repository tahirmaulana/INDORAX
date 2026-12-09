import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveXopayCryptoQr } from './xopay-client.js';

const endpoint = 'https://xopay.example/api/crypto-payments/checkouts';

function withCryptoPayEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const previousUrl = process.env.XOPAY_PUBLIC_CRYPTOPAY_URL;
  const previousKey = process.env.INDORAX_CRYPTOPAY_API_KEY;
  process.env.XOPAY_PUBLIC_CRYPTOPAY_URL = endpoint;
  process.env.INDORAX_CRYPTOPAY_API_KEY = 'x'.repeat(32);
  return run().finally(() => {
    if (previousUrl === undefined) {
      delete process.env.XOPAY_PUBLIC_CRYPTOPAY_URL;
    } else {
      process.env.XOPAY_PUBLIC_CRYPTOPAY_URL = previousUrl;
    }
    if (previousKey === undefined) {
      delete process.env.INDORAX_CRYPTOPAY_API_KEY;
    } else {
      process.env.INDORAX_CRYPTOPAY_API_KEY = previousKey;
    }
  });
}

test('resolves a fixed QR amount through the authenticated XoPay partner endpoint', async () => {
  await withCryptoPayEnvironment(async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const result = await resolveXopayCryptoQr(
      'signed-xopay-qr',
      async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return Response.json({
          amount: 50_000,
          merchant: { username: 'indomaret', displayName: 'INDOMARET' }
        });
      }
    );

    assert.deepEqual(result, {
      amount: 50_000,
      merchant: { username: 'indomaret', displayName: 'INDOMARET' }
    });
    assert.equal(
      requestUrl,
      'https://xopay.example/api/crypto-payments/resolve'
    );
    assert.equal(requestInit?.method, 'POST');
    assert.equal(
      new Headers(requestInit?.headers).get('Authorization'),
      `Bearer ${'x'.repeat(32)}`
    );
    assert.equal(requestInit?.body, JSON.stringify({ qr: 'signed-xopay-qr' }));
  });
});

test('preserves the XoPay explanation when the QR does not have a fixed amount', async () => {
  await withCryptoPayEnvironment(async () => {
    await assert.rejects(
      resolveXopayCryptoQr('variable-amount-qr', async () =>
        Response.json(
          { error: 'Crypto Pay requires a merchant QR with a fixed amount' },
          { status: 400 }
        )
      ),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'XOPAY_HTTP_400' &&
        error.message === 'Crypto Pay requires a merchant QR with a fixed amount'
    );
  });
});
