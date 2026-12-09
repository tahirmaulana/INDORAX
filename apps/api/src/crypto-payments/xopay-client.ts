import { isIP } from 'node:net';
import type { CryptoPaymentResolution } from '@indoraxx/shared';

export interface XopayCryptoPayConfig {
  url: string;
  apiKey: string;
}

export interface XopayCryptoQrResolution {
  amount: number;
  merchant: {
    username: string;
    displayName: string;
  };
}

export type XopayCryptoResolution = CryptoPaymentResolution;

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
    | 'RESOLUTION_PENDING'
    | 'COMPLETED'
    | 'FAILED';
  paymentId: string | null;
  instructionExpiresAt: string;
  amount: number;
  merchant?: {
    username: string;
    displayName: string;
  };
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
  resolution?: XopayCryptoResolution;
}

export class XopayCryptoPayError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    message = code
  ) {
    super(message);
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

function isCryptoResolution(value: unknown): value is XopayCryptoResolution {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const resolution = value as Partial<XopayCryptoResolution>;
  const fact = resolution.fact;
  const authorization = resolution.authorization;
  const isBytes32 = (candidate: unknown): candidate is string =>
    typeof candidate === 'string' && /^0x[0-9a-fA-F]{64}$/.test(candidate);
  const isSignature = (candidate: unknown): candidate is string =>
    typeof candidate === 'string' && /^0x[0-9a-fA-F]{130}$/.test(candidate);
  const isPositiveInteger = (candidate: unknown): candidate is string =>
    typeof candidate === 'string' && /^[1-9]\d*$/.test(candidate);
  return Boolean(
    fact &&
    isBytes32(fact.paymentId) &&
    isBytes32(fact.termsHash) &&
    isBytes32(fact.executionTermsHash) &&
    isBytes32(fact.evidenceDigest) &&
    isBytes32(fact.evidenceSchemaVersion) &&
    isBytes32(fact.closureReference) &&
    fact.factClass === 'SUCCESS' &&
    isPositiveInteger(fact.fiatAmount) &&
    isBytes32(fact.nativeTransactionReference) &&
    isPositiveInteger(fact.observedAt) &&
    isPositiveInteger(fact.closureAt) &&
    isPositiveInteger(fact.validUntil) &&
    isSignature(resolution.pspSignature) &&
    authorization &&
    authorization.paymentId === fact.paymentId &&
    authorization.termsHash === fact.termsHash &&
    isBytes32(authorization.pspFactDigest) &&
    authorization.outcome === 'RELEASE' &&
    isPositiveInteger(authorization.validUntil) &&
    isSignature(authorization.signature)
  );
}

async function requestXopay<T>(
  path: string,
  init: RequestInit,
  fetcher: typeof fetch,
  endpoint?: string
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
      response = await fetcher(`${endpoint ?? config.url}${path}`, {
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
      let message = `XOPAY_HTTP_${response.status}`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === 'string') {
          message = body.error;
        }
      } catch {
        // Keep the HTTP status as the surfaced error when no JSON body exists.
      }
      throw new XopayCryptoPayError(
        `XOPAY_HTTP_${response.status}`,
        retryable,
        response.status,
        message
      );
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

export async function resolveXopayCryptoQr(
  qr: string,
  fetcher: typeof fetch = fetch
): Promise<XopayCryptoQrResolution> {
  const config = getCryptoPayConfig();
  if (!config) {
    throw new XopayCryptoPayError('XOPAY_CONFIGURATION_UNAVAILABLE', true);
  }
  const endpoint = new URL('/api/crypto-payments/resolve', config.url).toString();
  const response = await requestXopay<Partial<XopayCryptoQrResolution>>(
    '',
    { method: 'POST', body: JSON.stringify({ qr }) },
    fetcher,
    endpoint
  );
  const amount = response.amount;
  const merchant = response.merchant;
  if (
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !merchant ||
    typeof merchant.username !== 'string' ||
    typeof merchant.displayName !== 'string'
  ) {
    throw new XopayCryptoPayError('XOPAY_RESPONSE_MISMATCH', true);
  }
  return { amount, merchant };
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
    !/^[1-9]\d*$/.test(response.checkout.instructionExpiresAt) ||
    (response.checkout.resolution !== undefined &&
      !isCryptoResolution(response.checkout.resolution)) ||
    (response.checkout.status === 'RESOLUTION_PENDING' &&
      !isCryptoResolution(response.checkout.resolution))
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
