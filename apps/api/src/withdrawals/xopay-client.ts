import { isIP } from 'node:net';

export interface XopayWithdrawalRequest {
  withdrawalId: string;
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

interface XopayWithdrawalConfig {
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

export function getXopayWithdrawalConfig():
  | XopayWithdrawalConfig
  | null {
  const urlValue = process.env.XOPAY_PUBLIC_WITHDRAWAL_URL?.trim();
  const apiKey = process.env.INDORAX_WITHDRAWAL_API_KEY?.trim();

  if (!urlValue || !apiKey || apiKey.length < 32) {
    return null;
  }

  try {
    const url = new URL(urlValue);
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
      url.pathname !== '/api/partner/withdrawals' ||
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

export async function sendXopayWithdrawal(
  request: XopayWithdrawalRequest
): Promise<void> {
  const config = getXopayWithdrawalConfig();

  if (!config) {
    throw new XopayWithdrawalError('XOPAY_CONFIGURATION_UNAVAILABLE', true);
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
      throw new XopayWithdrawalError('XOPAY_NETWORK_ERROR', true);
    }

    if (!response.ok) {
      const retryable =
        response.status === 401 ||
        response.status === 403 ||
        response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500;

      throw new XopayWithdrawalError(
        `XOPAY_HTTP_${response.status}`,
        retryable
      );
    }

    let result: XopayResponse;

    try {
      result = (await response.json()) as XopayResponse;
    } catch {
      throw new XopayWithdrawalError('XOPAY_INVALID_RESPONSE', true);
    }

    if (
      result.ok !== true ||
      result.transfer?.referenceKey !== request.withdrawalId ||
      result.transfer.status !== 'COMPLETED' ||
      result.transfer.amount !== request.amount
    ) {
      throw new XopayWithdrawalError('XOPAY_RESPONSE_MISMATCH', true);
    }
  } finally {
    clearTimeout(timeout);
  }
}
