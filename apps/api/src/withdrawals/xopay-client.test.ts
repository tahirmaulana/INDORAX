import assert from 'node:assert/strict';
import test from 'node:test';
import {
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
  const previousUrl = process.env.XOPAY_INTERNAL_WITHDRAWAL_URL;
  const previousKey = process.env.INDORAX_WITHDRAWAL_API_KEY;

  process.env.XOPAY_INTERNAL_WITHDRAWAL_URL =
    'https://xopay.example/api/internal/withdrawals';
  process.env.INDORAX_WITHDRAWAL_API_KEY = testApiKey;

  return () => {
    if (previousUrl === undefined) {
      delete process.env.XOPAY_INTERNAL_WITHDRAWAL_URL;
    } else {
      process.env.XOPAY_INTERNAL_WITHDRAWAL_URL = previousUrl;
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
  let capturedAuthorization: string | null = null;
  let capturedBody: string | null = null;

  globalThis.fetch = async (_input, init) => {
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
    assert.equal(capturedAuthorization, `Bearer ${testApiKey}`);
    assert.deepEqual(JSON.parse(capturedBody ?? '{}'), request);
  } finally {
    globalThis.fetch = originalFetch;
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
