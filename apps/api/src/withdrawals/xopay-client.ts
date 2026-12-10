import { isIP } from 'node:net';
import type { TransactionOrigin } from '../database/transaction-origin.js';

export interface XopayWithdrawalRequest {
  withdrawalId: string;
  email: string;
  amount: string;
}

export interface XopayDepositRequest {
  depositId: string;
  email: string;
  amount: string;
}

export class XopayWithdrawalError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean
  ) {
    super(code);
  }
}

export class XopayDepositError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean
  ) {
    super(code);
  }
}

export interface XopayPartnerConfig {
  url: string;
  apiKey: string;
}

interface XopayResponse {
  ok?: boolean;
  transfer?: {
    referenceKey?: string;
    status?: string;
    amount?: string;
  };
}

function getXopayPartnerConfig(
  urlValue: string | undefined,
  path: string
): XopayPartnerConfig | null {
  const endpoint = urlValue?.trim();
  const apiKey = process.env.INDORAX_WITHDRAWAL_API_KEY?.trim();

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
      url.pathname !== path ||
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

export function getXopayWithdrawalConfig(
  origin: TransactionOrigin = 'INDORAX'
):
  | XopayPartnerConfig
  | null {
  const isCryptoPay = origin === 'CRYPTOPAY';
  return getXopayPartnerConfig(
    isCryptoPay
      ? process.env.XOPAY_PUBLIC_DASP_WITHDRAWAL_URL
      : process.env.XOPAY_PUBLIC_WITHDRAWAL_URL,
    isCryptoPay
      ? '/api/dasp/withdrawal'
      : '/api/partner/withdrawals'
  );
}

export function getXopayDepositConfig(
  origin: TransactionOrigin = 'INDORAX'
): XopayPartnerConfig | null {
  const isCryptoPay = origin === 'CRYPTOPAY';
  return getXopayPartnerConfig(
    isCryptoPay
      ? process.env.XOPAY_PUBLIC_DASP_DEPOSIT_URL
      : process.env.XOPAY_PUBLIC_DEPOSIT_URL,
    isCryptoPay ? '/api/dasp/deposit' : '/api/partner/deposits'
  );
}

async function sendXopayPartnerTransfer(
  config: XopayPartnerConfig | null,
  request: XopayWithdrawalRequest | XopayDepositRequest,
  referenceKey: string,
  createError: (code: string, retryable: boolean) => Error
): Promise<void> {
  if (!config) {
    throw createError('XOPAY_CONFIGURATION_UNAVAILABLE', true);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    let response: Response;

    try {
      response = await fetch(config.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(request),
        signal: controller.signal
      });
    } catch {
      throw createError('XOPAY_NETWORK_ERROR', true);
    }

    if (!response.ok) {
      const retryable =
        response.status === 401 ||
        response.status === 403 ||
        response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500;

      throw createError(
        `XOPAY_HTTP_${response.status}`,
        retryable
      );
    }

    let result: XopayResponse;

    try {
      result = (await response.json()) as XopayResponse;
    } catch {
      throw createError('XOPAY_INVALID_RESPONSE', true);
    }

    if (
      result.ok !== true ||
      result.transfer?.referenceKey !== referenceKey ||
      result.transfer.status !== 'COMPLETED' ||
      result.transfer.amount !== request.amount
    ) {
      throw createError('XOPAY_RESPONSE_MISMATCH', true);
    }
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendXopayWithdrawal(
  request: XopayWithdrawalRequest,
  origin: TransactionOrigin = 'INDORAX'
): Promise<void> {
  await sendXopayPartnerTransfer(
    getXopayWithdrawalConfig(origin),
    request,
    request.withdrawalId,
    (code, retryable) => new XopayWithdrawalError(code, retryable)
  );
}

export async function sendXopayDeposit(
  request: XopayDepositRequest,
  origin: TransactionOrigin = 'INDORAX'
): Promise<void> {
  await sendXopayPartnerTransfer(
    getXopayDepositConfig(origin),
    request,
    request.depositId,
    (code, retryable) => new XopayDepositError(code, retryable)
  );
}
