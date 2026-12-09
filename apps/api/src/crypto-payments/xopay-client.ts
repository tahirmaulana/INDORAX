import { isIP } from 'node:net';

export interface XopayCryptoPayConfig {
  url: string;
  apiKey: string;
}

export interface XopayCryptoCheckoutRequest {
  indoraxPaymentId: string;
  qr: string;
  amount: number;
  email: string;
  fundingWallet: string;
  assetReference: string;
  assetAmount: string;
  rate: {
    numerator: string;
    denominator: string;
    expiresAt: string;
  };
}

export interface XopayCryptoCheckout {
  id: string;
  indoraxPaymentId: string;
  status:
    | 'PENDING_PIN'
    | 'REGISTERING'
    | 'AUTHORIZED'
    | 'PAYOUT_PENDING'
    | 'COMPLETED'
    | 'FAILED';
  paymentId: string | null;
  instructionExpiresAt: string;
  amount: number;
  assetQuote: {
    assetReference: string;
    assetAmount: string;
    fiatCurrency: 'IDR';
    fiatAmount: string;
    rate: {
      numerator: string;
      denominator: string;
      expiresAt: string;
    };
    destinationCommitment: string;
    assetQuoteCommitment: string;
    fundingWallet: string;
  };
}

export class XopayCryptoPayError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean
  ) {
    super(code);
  }
}

function getCryptoPayConfig(): XopayCryptoPayConfig | null {
  const endpoint = process.env.XOPAY_PUBLIC_CRYPTOPAY_URL?.trim();
  const apiKey = process.env.INDORAX_CRYPTOPAY_API_KEY?.trim();
  if (!endpoint || !apiKey || apiKey.length < 32) {
    return null;
  }

  try {
    const url = new URL(endpoint);
    const hostname = url.hostname.toLowerCase();
    const privateHostname =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.flycast');
    if (
      url.protocol !== 'https:' ||
      !hostname.includes('.') ||
      isIP(hostname) !== 0 ||
      privateHostname ||
      url.pathname !== '/api/crypto-payments/checkouts' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    return { url: url.toString(), apiKey };
  } catch {
    return null;
  }
}

async function requestXopay<T>(
  path: string,
  init: RequestInit,
  fetcher: typeof fetch
): Promise<T> {
  const config = getCryptoPayConfig();
  if (!config) {
    throw new XopayCryptoPayError('XOPAY_CONFIGURATION_UNAVAILABLE', true);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    let response: Response;
    try {
      response = await fetcher(`${config.url}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          ...init.headers
        },
        signal: controller.signal
      });
    } catch {
      throw new XopayCryptoPayError('XOPAY_NETWORK_ERROR', true);
    }
    if (!response.ok) {
      const retryable =
        response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500;
      throw new XopayCryptoPayError(`XOPAY_HTTP_${response.status}`, retryable);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new XopayCryptoPayError('XOPAY_INVALID_RESPONSE', true);
    }
  } finally {
    clearTimeout(timeout);
  }
}

export async function createXopayCryptoCheckout(
  body: XopayCryptoCheckoutRequest,
  fetcher: typeof fetch = fetch
): Promise<{ checkout: XopayCryptoCheckout; checkoutUrl: string }> {
  const response = await requestXopay<{
    checkout?: XopayCryptoCheckout;
    checkoutUrl?: string;
  }>('', { method: 'POST', body: JSON.stringify(body) }, fetcher);
  if (
    !response.checkout ||
    response.checkout.indoraxPaymentId !== body.indoraxPaymentId ||
    response.checkout.amount !== body.amount ||
    !/^[1-9]\d*$/.test(response.checkout.instructionExpiresAt) ||
    typeof response.checkoutUrl !== 'string'
  ) {
    throw new XopayCryptoPayError('XOPAY_RESPONSE_MISMATCH', true);
  }
  return {
    checkout: response.checkout,
    checkoutUrl: response.checkoutUrl
  };
}

export async function getXopayCryptoCheckout(
  checkoutId: string,
  fetcher: typeof fetch = fetch
): Promise<XopayCryptoCheckout> {
  const response = await requestXopay<{
    checkout?: XopayCryptoCheckout;
  }>(
    `/${encodeURIComponent(checkoutId)}`,
    { method: 'GET' },
    fetcher
  );
  if (
    !response.checkout ||
    response.checkout.id !== checkoutId ||
    !/^[1-9]\d*$/.test(response.checkout.instructionExpiresAt)
  ) {
    throw new XopayCryptoPayError('XOPAY_RESPONSE_MISMATCH', true);
  }
  return response.checkout;
}

export async function requestXopayCryptoPayout(
  checkoutId: string,
  withdrawalId: string,
  fetcher: typeof fetch = fetch
): Promise<XopayCryptoCheckout> {
  const response = await requestXopay<{
    checkout?: XopayCryptoCheckout;
  }>(
    `/${encodeURIComponent(checkoutId)}/payout`,
    {
      method: 'POST',
      body: JSON.stringify({ withdrawalId })
    },
    fetcher
  );
  if (!response.checkout || response.checkout.id !== checkoutId) {
    throw new XopayCryptoPayError('XOPAY_RESPONSE_MISMATCH', true);
  }
  return response.checkout;
}
