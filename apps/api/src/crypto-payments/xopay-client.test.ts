import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getXopayCryptoCheckout,
  resolveXopayCryptoQr
} from './xopay-client.js';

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

test('accepts a pending resolution only when XoPay returns signed DOOIT resolution data', async () => {
  await withCryptoPayEnvironment(async () => {
    const paymentId = `0x${'a'.repeat(64)}`;
    const termsHash = `0x${'b'.repeat(64)}`;
    const resolution = {
      fact: {
        paymentId,
        termsHash,
        executionTermsHash: `0x${'c'.repeat(64)}`,
        evidenceDigest: `0x${'d'.repeat(64)}`,
        evidenceSchemaVersion: `0x${'e'.repeat(64)}`,
        closureReference: `0x${'f'.repeat(64)}`,
        factClass: 'SUCCESS',
        fiatAmount: '50000',
        nativeTransactionReference: `0x${'1'.repeat(64)}`,
        observedAt: '1000',
        closureAt: '1000',
        validUntil: '2000'
      },
      pspSignature: `0x${'2'.repeat(130)}`,
      authorization: {
        paymentId,
        termsHash,
        pspFactDigest: `0x${'3'.repeat(64)}`,
        outcome: 'RELEASE',
        validUntil: '1500',
        signature: `0x${'4'.repeat(130)}`
      }
    };
    const checkout = {
      id: 'checkout-1',
      indoraxPaymentId: 'indorax-1',
      status: 'RESOLUTION_PENDING',
      paymentId,
      instructionExpiresAt: '3000',
      amount: 50_000,
      assetQuote: {
        assetReference: 'USDC',
        assetAmount: '50000000',
        fiatCurrency: 'IDR',
        fiatAmount: '50000',
        rate: {
          numerator: '18000',
          denominator: '1',
          expiresAt: '3000'
        },
        destinationCommitment: `0x${'5'.repeat(64)}`,
        assetQuoteCommitment: `0x${'6'.repeat(64)}`,
        fundingWallet: `0x${'7'.repeat(40)}`
      },
      resolution
    };

    const result = await getXopayCryptoCheckout(
      checkout.id,
      async () => Response.json({ checkout })
    );
    assert.deepEqual(result.resolution, resolution);

    const { resolution: _resolution, ...missingResolution } = checkout;
    await assert.rejects(
      getXopayCryptoCheckout(checkout.id, async () =>
        Response.json({ checkout: missingResolution })
      ),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        error.code === 'XOPAY_RESPONSE_MISMATCH'
    );
  });
});
