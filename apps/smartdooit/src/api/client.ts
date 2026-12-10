export interface CryptoPayWallet {
  id: string;
  username: string;
  name: string;
  displayName: string;
  balance: number;
  currency: 'IDR';
}

export type CryptoPayTransactionOrigin = 'INDORAX' | 'CRYPTOPAY';

export interface CryptoPayConversionRecord {
  id: string;
  origin: CryptoPayTransactionOrigin;
  direction: 'IDR_TO_USDC' | 'USDC_TO_IDR';
  idrAmount: string | null;
  usdcAmountAtomic: string | null;
  rateSnapshot: string;
  rateSnapshotAt: string | null;
  taxAmountIdr: string;
  taxRateBps: number;
  taxType: string | null;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  sourceTransactionHash: string | null;
  payoutTransactionHash: string | null;
  expectedUsdcAmountAtomic: string | null;
  sellIntentExpiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CryptoPayConversionConfig {
  network: {
    name: string;
    chainId: number;
  };
  token: {
    symbol: string;
    contractAddress: string;
    decimals: number;
  };
  conversion: {
    idrPerUsdc: number;
    snapshotAt: string;
    sourceOpenTime: number;
    feeRate: number;
    buyTaxBps: number;
    sellTaxBps: number;
    treasuryWalletAddress: string | null;
  };
}

export interface CryptoPayOnchainBalances {
  walletAddress: string;
  network: string;
  chainId: number;
  usdcContractAddress: string;
  usdcAtomic: string;
  usdcFormatted: string;
  ethWei: string;
  ethFormatted: string;
  blockNumber: string;
}

export interface CryptoPaySynchronizedAccount {
  idrAvailable: number;
  idrReserved: number;
}

export interface CryptoPayPspRecord {
  id: string;
  origin: CryptoPayTransactionOrigin;
  amount: number;
  currency: 'IDR';
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  createdAt: string;
  completedAt: string | null;
  failureReason: string | null;
}

export interface CryptoPayPaymentResolution {
  paymentIntent: {
    id: string;
    payee: {
      username: string;
      displayName: string;
    };
    amount: number | null;
    expiresAt: string;
  };
}

export interface CryptoPayPaymentResult {
  ok: true;
  paymentReference?: string;
  transaction: {
    id: string;
    amount: number;
    status: 'COMPLETED';
    createdAt: string;
  };
  payer: CryptoPayWallet;
  payee: CryptoPayWallet;
}

export interface CryptoPayQrisPaymentStatus {
  paymentReference: string;
  status: 'COMPLETED' | 'NOT_FOUND';
  transaction?: CryptoPayPaymentResult['transaction'];
  payer?: CryptoPayWallet;
  payee?: CryptoPayWallet;
}

export interface CryptoPayGpnDebitRequest {
  paymentReference: string;
  paymentIntent: CryptoPayPaymentResolution['paymentIntent'];
  payer: {
    username: string;
    displayName: string;
  };
  card: {
    last4: string;
    serviceName: 'gpn-debit';
  };
  status: 'PENDING' | 'COMPLETED' | 'EXPIRED';
}

export interface CryptoPayGpnDebitPaymentStatus {
  paymentReference: string;
  status: 'PENDING' | 'COMPLETED' | 'EXPIRED' | 'NOT_FOUND';
  transaction?: CryptoPayPaymentResult['transaction'];
  payer?: CryptoPayWallet;
  payee?: CryptoPayWallet;
}

export interface CryptoPayQrisAuthorization {
  authorizationId: string;
  paymentIntentId: string;
  amount: number;
  payeeUsername: string;
  expectedUsdcAmountAtomic: string;
  rateSnapshot: number;
  snapshotAt: string;
  walletAddress: string;
}

interface ApiResponseError {
  error?: unknown;
}

const TOKEN_KEY = 'smartdooit_session';
const apiBaseUrl =
  import.meta.env.VITE_SMARTDOOIT_API_URL?.trim().replace(/\/+$/, '') ?? '';

export class CryptoPayApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'CryptoPayApiError';
  }
}

function getToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch (error) {
    throw new Error('Penyimpanan sesi SmartDooit tidak tersedia.', {
      cause: error
    });
  }
}

function setToken(token: string): void {
  try {
    window.sessionStorage.setItem(TOKEN_KEY, token);
  } catch (error) {
    throw new Error('Sesi SmartDooit tidak dapat disimpan di browser.', {
      cause: error
    });
  }
}

function clearToken(): void {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
  } catch (error) {
    throw new Error('Sesi SmartDooit tidak dapat dihapus dari browser.', {
      cause: error
    });
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  token?: string,
  requireXopaySession = false
): Promise<T> {
  if (!apiBaseUrl) {
    throw new Error('VITE_SMARTDOOIT_API_URL belum dikonfigurasi.');
  }

  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (requireXopaySession) {
    const sessionToken = getToken();
    if (!sessionToken) {
      throw new CryptoPayApiError(
        'Log in to XoPay before using CryptoPay conversion routes.',
        401
      );
    }
    headers.set('X-SmartDooit-Session', sessionToken);
  }

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...init,
      headers
    });
  } catch (error) {
    throw new Error(
      'SmartDooit API tidak dapat dijangkau. Periksa URL API dan konfigurasi CORS.',
      { cause: error }
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch (error) {
    if (response.ok) {
      throw new Error('SmartDooit API mengembalikan respons JSON yang tidak valid.', {
        cause: error
      });
    }
  }
  if (!response.ok) {
    const message =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as ApiResponseError).error === 'string'
        ? (body as ApiResponseError).error as string
        : `SmartDooit API mengembalikan HTTP ${response.status}.`;
    throw new CryptoPayApiError(message, response.status);
  }

  return body as T;
}

export const cryptoPayApi = {
  get configured(): boolean {
    return apiBaseUrl.length > 0;
  },

  getSessionToken: getToken,

  async login(
    username: string,
    password: string
  ): Promise<CryptoPayWallet> {
    const result = await request<{
      token: string;
      wallet: CryptoPayWallet;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    setToken(result.token);
    return result.wallet;
  },

  async getWallet(token: string): Promise<CryptoPayWallet> {
    const result = await request<{ wallet: CryptoPayWallet }>(
      '/me',
      {},
      token
    );
    return result.wallet;
  },

  async getConversions(
    dynamicAccessToken: string,
    limit = 50
  ): Promise<CryptoPayConversionRecord[]> {
    const result = await request<{
      conversions: CryptoPayConversionRecord[];
    }>(
      `/conversions?limit=${encodeURIComponent(String(limit))}`,
      {},
      dynamicAccessToken,
      true
    );
    return result.conversions;
  },

  async getConversionConfig(
    dynamicAccessToken: string
  ): Promise<CryptoPayConversionConfig> {
    return request<CryptoPayConversionConfig>(
      '/conversions/config',
      {},
      dynamicAccessToken,
      true
    );
  },

  async synchronizeAccount(
    dynamicAccessToken: string,
    walletAddress: string
  ): Promise<CryptoPaySynchronizedAccount> {
    const result = await request<{
      account: CryptoPaySynchronizedAccount;
    }>(
      '/account/synchronize',
      {
        method: 'POST',
        body: JSON.stringify({ walletAddress })
      },
      dynamicAccessToken,
      true
    );
    return result.account;
  },

  async getOnchainBalances(
    dynamicAccessToken: string,
    force = false
  ): Promise<CryptoPayOnchainBalances> {
    const path = force
      ? '/wallet/onchain?refresh=1'
      : '/wallet/onchain';
    const result = await request<{
      balances: CryptoPayOnchainBalances;
    }>(path, {}, dynamicAccessToken, true);
    return result.balances;
  },

  async getConversionStatus(
    dynamicAccessToken: string,
    conversionId: string
  ): Promise<CryptoPayConversionRecord> {
    const result = await request<{
      conversion: CryptoPayConversionRecord;
    }>(
      `/conversions/${encodeURIComponent(conversionId)}`,
      {},
      dynamicAccessToken,
      true
    );
    return result.conversion;
  },

  async getPendingConversions(
    dynamicAccessToken: string
  ): Promise<CryptoPayConversionRecord[]> {
    const result = await request<{
      conversions: CryptoPayConversionRecord[];
    }>('/conversions/pending', {}, dynamicAccessToken, true);
    return result.conversions;
  },

  async buyUsdc(
    dynamicAccessToken: string,
    idrAmount: string,
    idempotencyKey: string,
    rateSnapshot: number,
    snapshotAt: string
  ): Promise<CryptoPayConversionRecord> {
    const result = await request<{
      conversion: CryptoPayConversionRecord;
    }>(
      '/conversions/buy',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ idrAmount, rateSnapshot, snapshotAt })
      },
      dynamicAccessToken,
      true
    );
    return result.conversion;
  },

  async sellUsdc(
    dynamicAccessToken: string,
    transactionHash: string,
    rateSnapshot: number,
    snapshotAt: string
  ): Promise<CryptoPayConversionRecord> {
    const result = await request<{
      conversion: CryptoPayConversionRecord;
    }>(
      '/conversions/sell',
      {
        method: 'POST',
        body: JSON.stringify({ transactionHash, rateSnapshot, snapshotAt })
      },
      dynamicAccessToken,
      true
    );
    return result.conversion;
  },

  async createSellIntent(
    dynamicAccessToken: string,
    expectedUsdcAmountAtomic: string,
    rateSnapshot: number,
    snapshotAt: string,
    idempotencyKey: string
  ): Promise<CryptoPayConversionRecord> {
    const result = await request<{
      conversion: CryptoPayConversionRecord;
    }>(
      '/conversions/sell/intents',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          expectedUsdcAmountAtomic,
          rateSnapshot,
          snapshotAt
        })
      },
      dynamicAccessToken,
      true
    );
    return result.conversion;
  },

  async submitSellIntentTransaction(
    dynamicAccessToken: string,
    conversionId: string,
    transactionHash: string
  ): Promise<CryptoPayConversionRecord> {
    const result = await request<{
      conversion: CryptoPayConversionRecord;
    }>(
      `/conversions/${encodeURIComponent(conversionId)}/sell-transaction`,
      {
        method: 'POST',
        body: JSON.stringify({ transactionHash })
      },
      dynamicAccessToken,
      true
    );
    return result.conversion;
  },

  async submitPspDeposit(
    dynamicAccessToken: string,
    amount: number,
    idempotencyKey: string
  ): Promise<CryptoPayPspRecord> {
    const result = await request<{ deposit: CryptoPayPspRecord }>(
      '/psp/deposit',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ amount })
      },
      dynamicAccessToken,
      true
    );
    return result.deposit;
  },

  async getPendingPspDeposits(
    dynamicAccessToken: string
  ): Promise<CryptoPayPspRecord[]> {
    const result = await request<{
      deposits: CryptoPayPspRecord[];
    }>(
      '/psp/deposits/pending',
      { method: 'GET' },
      dynamicAccessToken,
      true
    );
    return result.deposits;
  },

  async getPspDepositStatus(
    dynamicAccessToken: string,
    depositId: string
  ): Promise<CryptoPayPspRecord> {
    const result = await request<{
      deposit: CryptoPayPspRecord;
    }>(
      `/psp/deposits/${encodeURIComponent(depositId)}`,
      { method: 'GET' },
      dynamicAccessToken,
      true
    );
    return result.deposit;
  },

  async submitPspWithdrawal(
    dynamicAccessToken: string,
    amount: number,
    idempotencyKey: string
  ): Promise<CryptoPayPspRecord> {
    const result = await request<{ withdrawal: CryptoPayPspRecord }>(
      '/psp/withdrawal',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ amount })
      },
      dynamicAccessToken,
      true
    );
    return result.withdrawal;
  },

  async getPendingPspWithdrawals(
    dynamicAccessToken: string
  ): Promise<CryptoPayPspRecord[]> {
    const result = await request<{
      withdrawals: CryptoPayPspRecord[];
    }>(
      '/psp/withdrawals/pending',
      { method: 'GET' },
      dynamicAccessToken,
      true
    );
    return result.withdrawals;
  },

  async getPspWithdrawalStatus(
    dynamicAccessToken: string,
    withdrawalId: string
  ): Promise<CryptoPayPspRecord> {
    const result = await request<{
      withdrawal: CryptoPayPspRecord;
    }>(
      `/psp/withdrawals/${encodeURIComponent(withdrawalId)}`,
      { method: 'GET' },
      dynamicAccessToken,
      true
    );
    return result.withdrawal;
  },

  async authorizeQris(
    dynamicAccessToken: string,
    authorization: CryptoPayQrisAuthorization
  ): Promise<{ authorizationId: string; status: 'AUTHORIZED' }> {
    return request(
      '/protocol/cryptopay/qris/authorizations',
      {
        method: 'POST',
        body: JSON.stringify(authorization)
      },
      dynamicAccessToken,
      true
    );
  },

  async authorizeGpnDebit(
    dynamicAccessToken: string,
    authorization: CryptoPayQrisAuthorization
  ): Promise<{ authorizationId: string; status: 'AUTHORIZED' }> {
    return request(
      '/protocol/cryptopay/gpn-debit/authorizations',
      {
        method: 'POST',
        body: JSON.stringify(authorization)
      },
      dynamicAccessToken,
      true
    );
  },

  resolveQr(qr: string): Promise<CryptoPayPaymentResolution> {
    return request(
      '/qr/resolve',
      {
        method: 'POST',
        body: JSON.stringify({ qr })
      },
      getToken() ?? undefined
    );
  },

  resolveQrisQr(qr: string): Promise<CryptoPayPaymentResolution> {
    return request(
      '/dasp/cryptopay/qris/resolve',
      {
        method: 'POST',
        body: JSON.stringify({ qr })
      },
      getToken() ?? undefined
    );
  },

  resolveGpnDebitRequest(
    requestData: { paymentIntentId: string; cardIdentifier: string } | {}
  ): Promise<{ request: CryptoPayGpnDebitRequest | null }> {
    return request(
      '/dasp/cryptopay/gpn-debit/resolve',
      {
        method: 'POST',
        body: JSON.stringify(requestData)
      },
      getToken() ?? undefined
    );
  },

  getGpnDebitCard(): Promise<{
    card: {
      id: string;
      last4: string;
      serviceName: 'gpn-debit';
      status: 'ACTIVE' | 'INACTIVE';
      registeredAt: string;
      lastUsedAt: string | null;
      deactivatedAt: string | null;
    } | null;
  }> {
    return request(
      '/dasp/cryptopay/gpn-debit/card',
      {},
      getToken() ?? undefined
    );
  },

  pay(
    qr: string,
    pin: string,
    amount?: number
  ): Promise<CryptoPayPaymentResult> {
    return request(
      '/payments',
      {
        method: 'POST',
        body: JSON.stringify(
          amount === undefined ? { qr, pin } : { qr, amount, pin }
        )
      },
      getToken() ?? undefined
    );
  },

  payQris(
    qr: string,
    pin: string,
    paymentReference: string,
    amount?: number
  ): Promise<CryptoPayPaymentResult> {
    return request(
      '/dasp/cryptopay/qris/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          qr,
          pin,
          paymentReference,
          ...(amount === undefined ? {} : { amount })
        })
      },
      getToken() ?? undefined
    );
  },

  payGpnDebit(
    paymentReference: string,
    pin: string
  ): Promise<CryptoPayPaymentResult> {
    return request(
      '/dasp/cryptopay/gpn-debit/payments',
      {
        method: 'POST',
        body: JSON.stringify({ paymentReference, pin })
      },
      getToken() ?? undefined
    );
  },

  getQrisPaymentStatus(
    paymentReference: string
  ): Promise<CryptoPayQrisPaymentStatus> {
    return request(
      `/dasp/cryptopay/qris/payments/${encodeURIComponent(paymentReference)}`,
      {},
      getToken() ?? undefined
    );
  },

  getGpnDebitPaymentStatus(
    paymentReference: string
  ): Promise<CryptoPayGpnDebitPaymentStatus> {
    return request(
      `/dasp/cryptopay/gpn-debit/payments/${encodeURIComponent(paymentReference)}`,
      {},
      getToken() ?? undefined
    );
  },

  logout(): void {
    clearToken();
  }
};
