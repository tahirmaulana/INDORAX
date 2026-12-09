import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getXopayWithdrawalConfig,
  sendXopayWithdrawal,
  XopayWithdrawalError
} from './xopay-client.js';

const request = {
  withdrawalId: 'c0a80123-4567-489a-8abc-1234567890ab',
  email: 'customer@example.com',
  amount: '2500'
};
const testApiKey = 't'.repeat(48);

function setConfiguration(): () => void {
  const previousUrl = process.env.XOPAY_PUBLIC_WITHDRAWAL_URL;
  const previousKey = process.env.INDORAX_WITHDRAWAL_API_KEY;

  process.env.XOPAY_PUBLIC_WITHDRAWAL_URL =
    'https://xopay-tahir.up.railway.app/api/partner/withdrawals';
  process.env.INDORAX_WITHDRAWAL_API_KEY = testApiKey;

  return () => {
    if (previousUrl === undefined) {
      delete process.env.XOPAY_PUBLIC_WITHDRAWAL_URL;
    } else {
      process.env.XOPAY_PUBLIC_WITHDRAWAL_URL = previousUrl;
    }

    if (previousKey === undefined) {
      delete process.env.INDORAX_WITHDRAWAL_API_KEY;
    } else {
      process.env.INDORAX_WITHDRAWAL_API_KEY = previousKey;
    }
  };
}

test('sends the withdrawal reference with the shared bearer key', async () => {
  const restoreConfiguration = setConfiguration();
  const originalFetch = globalThis.fetch;
  let capturedUrl: string | null = null;
  let capturedAuthorization: string | null = null;
  let capturedBody: string | null = null;

  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedAuthorization = new Headers(init?.headers).get('Authorization');
    capturedBody = String(init?.body);
    return new Response(
      JSON.stringify({
        ok: true,
        transfer: {
          referenceKey: request.withdrawalId,
          status: 'COMPLETED',
          amount: request.amount
        }
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    await sendXopayWithdrawal(request);
    assert.equal(
      capturedUrl,
      'https://xopay-tahir.up.railway.app/api/partner/withdrawals'
    );
    assert.equal(capturedAuthorization, `Bearer ${testApiKey}`);
    assert.deepEqual(JSON.parse(capturedBody ?? '{}'), request);
  } finally {
    globalThis.fetch = originalFetch;
    restoreConfiguration();
  }
});

test('requires the public HTTPS partner endpoint', () => {
  const restoreConfiguration = setConfiguration();

  try {
    assert.ok(getXopayWithdrawalConfig());

    for (const url of [
      'http://xopay-tahir.up.railway.app/api/partner/withdrawals',
      'https://xopay-tahir.railway.internal/api/partner/withdrawals',
      'https://xopay-tahir.up.railway.app/api/internal/withdrawals'
    ]) {
      process.env.XOPAY_PUBLIC_WITHDRAWAL_URL = url;
      assert.equal(getXopayWithdrawalConfig(), null);
    }
  } finally {
    restoreConfiguration();
  }
});

test('treats a definitive XoPay rejection as non-retryable', async () => {
  const restoreConfiguration = setConfiguration();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => new Response('{}', { status: 404 });

  try {
    await assert.rejects(
      sendXopayWithdrawal(request),
      (error: unknown) =>
        error instanceof XopayWithdrawalError &&
        error.code === 'XOPAY_HTTP_404' &&
        !error.retryable
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreConfiguration();
  }
});
