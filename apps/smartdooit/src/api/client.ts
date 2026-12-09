export interface CryptoPayWallet {
  id: string;
  username: string;
  name: string;
  displayName: string;
  balance: number;
  currency: 'IDR';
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
  transaction: {
    id: string;
    amount: number;
    status: 'COMPLETED';
    createdAt: string;
  };
  payer: CryptoPayWallet;
  payee: CryptoPayWallet;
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
  token?: string
): Promise<T> {
  if (!apiBaseUrl) {
    throw new Error('VITE_SMARTDOOIT_API_URL belum dikonfigurasi.');
  }

  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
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

  logout(): void {
    clearToken();
  }
};
