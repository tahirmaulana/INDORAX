import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getXopayDepositConfig,
  getXopayWithdrawalConfig,
  sendXopayDeposit,
  sendXopayWithdrawal,
  XopayDepositError,
  XopayWithdrawalError
} from './xopay-client.js';

const request = {
  withdrawalId: 'c0a80123-4567-489a-8abc-1234567890ab',
  email: 'customer@example.com',
  amount: '2500'
};
const testApiKey = 't'.repeat(48);
const depositRequest = {
  depositId: 'c0a80123-4567-489a-8abc-1234567890ac',
  email: 'customer@example.com',
  amount: '2500'
};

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

function setDepositConfiguration(): () => void {
  const previousUrl = process.env.XOPAY_PUBLIC_DEPOSIT_URL;
  const previousKey = process.env.INDORAX_WITHDRAWAL_API_KEY;

  process.env.XOPAY_PUBLIC_DEPOSIT_URL =
    'https://xopay-tahir.up.railway.app/api/partner/deposits';
  process.env.INDORAX_WITHDRAWAL_API_KEY = testApiKey;

  return () => {
    if (previousUrl === undefined) {
      delete process.env.XOPAY_PUBLIC_DEPOSIT_URL;
    } else {
      process.env.XOPAY_PUBLIC_DEPOSIT_URL = previousUrl;
    }

    if (previousKey === undefined) {
      delete process.env.INDORAX_WITHDRAWAL_API_KEY;
    } else {
      process.env.INDORAX_WITHDRAWAL_API_KEY = previousKey;
    }
  };
}

function setDaspConfiguration(): () => void {
  const previousWithdrawalUrl =
    process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL;
  const previousDepositUrl =
    process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL;
  const previousKey = process.env.INDORAX_WITHDRAWAL_API_KEY;

  process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL =
    'https://xopay-tahir.up.railway.app/api/dasp/withdrawal';
  process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL =
    'https://xopay-tahir.up.railway.app/api/dasp/deposit';
  process.env.INDORAX_WITHDRAWAL_API_KEY = testApiKey;

  return () => {
    if (previousWithdrawalUrl === undefined) {
      delete process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL;
    } else {
      process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL = previousWithdrawalUrl;
    }

    if (previousDepositUrl === undefined) {
      delete process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL;
    } else {
      process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL = previousDepositUrl;
    }

    if (previousKey === undefined) {
      delete process.env.INDORAX_WITHDRAWAL_API_KEY;
    } else {
      process.env.INDORAX_WITHDRAWAL_API_KEY = previousKey;
    }
  };
}

test('routes CryptoPay withdrawals and deposits to the DASP endpoints', async () => {
  const restoreConfiguration = setDaspConfiguration();
  const originalFetch = globalThis.fetch;
  const capturedUrls: string[] = [];

  globalThis.fetch = async (input, init) => {
    capturedUrls.push(String(input));
    const body = JSON.parse(String(init?.body)) as {
      withdrawalId?: string;
      depositId?: string;
      amount: string;
    };
    return new Response(
      JSON.stringify({
        ok: true,
        transfer: {
          referenceKey: body.withdrawalId ?? body.depositId,
          status: 'COMPLETED',
          amount: body.amount
        }
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    assert.ok(getXopayWithdrawalConfig('CRYPTOPAY'));
    assert.ok(getXopayDepositConfig('CRYPTOPAY'));
    await sendXopayWithdrawal(request, 'CRYPTOPAY');
    await sendXopayDeposit(depositRequest, 'CRYPTOPAY');
    assert.deepEqual(capturedUrls, [
      'https://xopay-tahir.up.railway.app/api/dasp/withdrawal',
      'https://xopay-tahir.up.railway.app/api/dasp/deposit'
    ]);

    process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL =
      'https://xopay-tahir.up.railway.app/api/partner/withdrawals';
    process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL =
      'https://xopay-tahir.up.railway.app/api/partner/deposits';
    assert.equal(getXopayWithdrawalConfig('CRYPTOPAY'), null);
    assert.equal(getXopayDepositConfig('CRYPTOPAY'), null);
  } finally {
    globalThis.fetch = originalFetch;
    restoreConfiguration();
  }
});

test('sends deposit requests only to the configured public HTTPS partner endpoint', async () => {
  const restoreConfiguration = setDepositConfiguration();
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
          referenceKey: depositRequest.depositId,
          status: 'COMPLETED',
          amount: depositRequest.amount
        }
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    assert.ok(getXopayDepositConfig());
    await sendXopayDeposit(depositRequest);
    assert.equal(
      capturedUrl,
      'https://xopay-tahir.up.railway.app/api/partner/deposits'
    );
    assert.equal(capturedAuthorization, `Bearer ${testApiKey}`);
    assert.deepEqual(JSON.parse(capturedBody ?? '{}'), depositRequest);

    for (const url of [
      'http://xopay-tahir.up.railway.app/api/partner/deposits',
      'https://xopay-tahir.railway.internal/api/partner/deposits',
      'https://xopay-tahir.up.railway.app/api/internal/deposits'
    ]) {
      process.env.XOPAY_PUBLIC_DEPOSIT_URL = url;
      assert.equal(getXopayDepositConfig(), null);
    }
  } finally {
    globalThis.fetch = originalFetch;
    restoreConfiguration();
  }
});

test('treats a definitive XoPay deposit rejection as non-retryable', async () => {
  const restoreConfiguration = setDepositConfiguration();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => new Response('{}', { status: 404 });

  try {
    await assert.rejects(
      sendXopayDeposit(depositRequest),
      (error: unknown) =>
        error instanceof XopayDepositError &&
        error.code === 'XOPAY_HTTP_404' &&
        !error.retryable
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreConfiguration();
  }
});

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
