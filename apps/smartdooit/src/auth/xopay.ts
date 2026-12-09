export interface XopayWallet {
  id: string;
  username: string;
  name: string;
  displayName: string;
  balance: number;
  currency: 'IDR';
}

export interface XopayPaymentResolution {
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

export interface XopayPaymentResult {
  ok: true;
  transaction: {
    id: string;
    amount: number;
    status: 'COMPLETED';
    createdAt: string;
  };
  payer: XopayWallet;
  payee: XopayWallet;
}

interface XopayResponseError {
  error?: unknown;
}

const TOKEN_KEY = 'xopay_token';
const apiBaseUrl =
  import.meta.env.VITE_XOPAY_API_URL?.trim().replace(/\/+$/, '') ?? '';

export class XopayApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'XopayApiError';
  }
}

function getToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch (error) {
    throw new Error('Penyimpanan sesi XoPay tidak tersedia.', {
      cause: error
    });
  }
}

function setToken(token: string): void {
  try {
    window.sessionStorage.setItem(TOKEN_KEY, token);
  } catch (error) {
    throw new Error('Sesi XoPay tidak dapat disimpan di browser.', {
      cause: error
    });
  }
}

function clearToken(): void {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
  } catch (error) {
    throw new Error('Sesi XoPay tidak dapat dihapus dari browser.', {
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
    throw new Error('VITE_XOPAY_API_URL belum dikonfigurasi.');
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
      'XoPay tidak dapat dijangkau. Periksa URL API dan konfigurasi CORS XoPay.',
      { cause: error }
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch (error) {
    if (response.ok) {
      throw new Error('XoPay mengembalikan respons JSON yang tidak valid.', {
        cause: error
      });
    }
  }
  if (!response.ok) {
    const message =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as XopayResponseError).error === 'string'
        ? (body as XopayResponseError).error as string
        : `XoPay mengembalikan HTTP ${response.status}.`;
    throw new XopayApiError(message, response.status);
  }

  return body as T;
}

export const xopayApi = {
  get configured(): boolean {
    return apiBaseUrl.length > 0;
  },

  getSessionToken: getToken,

  async login(
    username: string,
    password: string
  ): Promise<XopayWallet> {
    const result = await request<{
      token: string;
      wallet: XopayWallet;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    });
    setToken(result.token);
    return result.wallet;
  },

  async getWallet(token: string): Promise<XopayWallet> {
    const result = await request<{ wallet: XopayWallet }>(
      '/me',
      {},
      token
    );
    return result.wallet;
  },

  resolveQr(qr: string): Promise<XopayPaymentResolution> {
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
  ): Promise<XopayPaymentResult> {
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
