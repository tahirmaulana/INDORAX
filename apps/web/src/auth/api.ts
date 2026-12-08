import { getAuthToken } from '@dynamic-labs/sdk-react-core';
import { createTtlLoader, dedupeInFlight } from './requestCache';

const apiUrl =
  import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') ?? '';

export interface SynchronizedProfile {
  id: string;
  dynamicUserId: string;
  email: string | null;
  role: 'OWNER' | 'USER';
  walletAddress: string;
  idrAvailable: number;
  idrReserved: number;
  createdAt: string;
}

export interface AuthenticatedAccount {
  dynamicUserId: string;
  email: string | null;
  scope: string[];
  synchronized: boolean;
  profile: SynchronizedProfile | null;
}

export interface OnchainBalances {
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

export interface ApiConfig {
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
    quoteLockSeconds?: number;
    treasuryWalletAddress: string | null;
  };
}

export interface TreasuryAutomationStatus {
  configured: boolean;
  walletId?: string;
  walletAddress?: string;
  chain?: string;
  status: 'ACTIVE' | 'REVOKED' | null;
  delegatedAt?: string;
  revokedAt?: string | null;
}

export interface ConversionRecord {
  id: string;
  direction: 'IDR_TO_USDC' | 'USDC_TO_IDR';
  idrAmount: string | null;
  usdcAmountAtomic: string | null;
  rateSnapshot: string;
  taxAmountIdr: string;
  taxRateBps: number;
  taxType: string | null;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  sourceTransactionHash: string | null;
  payoutTransactionHash: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function authenticatedRequest<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const token = getAuthToken();

  if (!token) {
    throw new Error('Dynamic access token is unavailable');
  }

  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);

  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers
  });

  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };

  if (!response.ok) {
    throw new ApiError(
      body.error ?? `Request failed (${response.status})`,
      response.status,
      body.code
    );
  }

  return body as T;
}

const inFlightSyncRequests = new Map<string, Promise<SynchronizedProfile>>();

const loadOnchainBalances = createTtlLoader(
  15_000,
  async (force = false): Promise<OnchainBalances> => {
    const path = force
      ? '/api/wallet/onchain?refresh=1'
      : '/api/wallet/onchain';
    const body = await authenticatedRequest<{
      balances: OnchainBalances;
    }>(path);

    return body.balances;
  }
);

const loadApiConfig = createTtlLoader(15_000, async (): Promise<ApiConfig> => {
  const response = await fetch(`${apiUrl}/api/config`);
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(
      body.error ?? `Request failed (${response.status})`
    );
  }

  return body as ApiConfig;
});

export function fetchApiConfig(force = false): Promise<ApiConfig> {
  return loadApiConfig(force);
}

export async function fetchAuthenticatedAccount():
Promise<AuthenticatedAccount> {
  const body = await authenticatedRequest<{
    account: AuthenticatedAccount;
  }>('/api/auth/me');

  return body.account;
}

export async function fetchTreasuryAutomationStatus():
Promise<TreasuryAutomationStatus> {
  const body = await authenticatedRequest<{
    automation: TreasuryAutomationStatus;
  }>('/api/owner/treasury-automation');

  return body.automation;
}

export function synchronizeAuthenticatedAccount(
  walletAddress: string
): Promise<SynchronizedProfile> {
  return dedupeInFlight(
    inFlightSyncRequests,
    walletAddress.toLowerCase(),
    async () => {
      const body = await authenticatedRequest<{
        account: SynchronizedProfile;
      }>('/api/auth/synchronize', {
        method: 'POST',
        body: JSON.stringify({ walletAddress })
      });

      return body.account;
    }
  );
}

export function fetchOnchainBalances(
  force = false
): Promise<OnchainBalances> {
  return loadOnchainBalances(force);
}

export async function submitSellConversion(
  transactionHash: string,
  rateSnapshot: number,
  snapshotAt: string
): Promise<ConversionRecord> {
  const body = await authenticatedRequest<{
    conversion: ConversionRecord;
  }>('/api/conversions/sell', {
    method: 'POST',
    body: JSON.stringify({
      transactionHash,
      rateSnapshot,
      snapshotAt
    })
  });

  return body.conversion;
}

export async function submitBuyConversion(
  idrAmount: string,
  idempotencyKey: string,
  rateSnapshot: number,
  snapshotAt: string
): Promise<ConversionRecord> {
  const body = await authenticatedRequest<{
    conversion: ConversionRecord;
  }>('/api/conversions/buy', {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({
      idrAmount,
      rateSnapshot,
      snapshotAt
    })
  });

  return body.conversion;
}

export async function fetchConversionStatus(
  conversionId: string
): Promise<ConversionRecord> {
  const body = await authenticatedRequest<{
    conversion: ConversionRecord;
  }>(`/api/conversions/${encodeURIComponent(conversionId)}`);

  return body.conversion;
}

export async function fetchConversionHistory(
  limit = 50
): Promise<ConversionRecord[]> {
  const body = await authenticatedRequest<{
    conversions: ConversionRecord[];
  }>(`/api/conversions?limit=${encodeURIComponent(String(limit))}`);

  return body.conversions;
}
