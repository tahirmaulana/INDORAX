import { getAuthToken } from '@dynamic-labs/sdk-react-core';
import type { CryptoPaymentResolution } from '@indoraxx/shared';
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

export interface WithdrawalRecord {
  id: string;
  amount: number;
  currency: 'IDR';
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  createdAt: string;
  completedAt: string | null;
  failureReason: string | null;
}

export interface DepositRecord {
  id: string;
  amount: number;
  currency: 'IDR';
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  createdAt: string;
  completedAt: string | null;
  failureReason: string | null;
}

export interface CryptoPaymentQrResolution {
  amount: number;
  currency: 'IDR';
  assetAmountAtomic: string;
  rateIdrPerUsdc: number;
  merchant: {
    username: string;
    displayName: string;
  };
}

export interface CryptoPaymentRecord {
  id: string;
  amount: number;
  currency: 'IDR';
  assetAmountAtomic: string;
  rateIdrPerUsdc: number;
  merchant: {
    username: string;
    displayName: string;
  } | null;
  status:
    | 'CHECKOUT_PENDING'
    | 'AWAITING_LOCK'
    | 'LOCK_PENDING'
    | 'CREDIT_PENDING'
    | 'REFUND_PENDING'
    | 'REFUND_CLAIMABLE'
    | 'PAYOUT_PENDING'
    | 'RESOLUTION_PENDING'
    | 'COMPLETED'
    | 'REFUNDED'
    | 'FAILED';
  checkoutUrl: string | null;
  paymentId: string | null;
  lockTransactionHash: string | null;
  withdrawalId: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  hostedCheckoutStatus: string | null;
  resolution: CryptoPaymentResolution | null;
  resolutionTransactionHash: string | null;
  refundTransactionHash: string | null;
  refundClaimTransactionHash: string | null;
  network: {
    chainId: number;
    name: string;
    rpcUrl: string;
  };
  fundingAuthorization: {
    paymentId: string;
    networkId: string;
    chainId: string;
    contractAddress: string;
    fundingTerms: Record<string, string>;
    fundingSignature: string;
    expiresAt: string;
  } | null;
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
  };

  if (!response.ok) {
    throw new Error(
      body.error ?? `Request failed (${response.status})`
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

export function fetchApiConfig(): Promise<ApiConfig> {
  return loadApiConfig();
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

export async function submitWithdrawal(
  amount: number,
  idempotencyKey: string
): Promise<WithdrawalRecord> {
  const body = await authenticatedRequest<{
    withdrawal: WithdrawalRecord;
  }>('/api/withdrawals', {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({ amount })
  });

  return body.withdrawal;
}

export async function fetchWithdrawalStatus(
  withdrawalId: string
): Promise<WithdrawalRecord> {
  const body = await authenticatedRequest<{
    withdrawal: WithdrawalRecord;
  }>(`/api/withdrawals/${encodeURIComponent(withdrawalId)}`);

  return body.withdrawal;
}

export async function fetchWithdrawalHistory(): Promise<WithdrawalRecord[]> {
  const body = await authenticatedRequest<{
    withdrawals: WithdrawalRecord[];
  }>('/api/withdrawals');

  return body.withdrawals;
}

export async function submitDeposit(
  amount: number,
  idempotencyKey: string
): Promise<DepositRecord> {
  const body = await authenticatedRequest<{
    deposit: DepositRecord;
  }>('/api/deposits', {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({ amount })
  });

  return body.deposit;
}

export async function fetchDepositStatus(
  depositId: string
): Promise<DepositRecord> {
  const body = await authenticatedRequest<{
    deposit: DepositRecord;
  }>(`/api/deposits/${encodeURIComponent(depositId)}`);

  return body.deposit;
}

export async function fetchDepositHistory(): Promise<DepositRecord[]> {
  const body = await authenticatedRequest<{
    deposits: DepositRecord[];
  }>('/api/deposits');

  return body.deposits;
}

export async function resolveCryptoPaymentQr(
  qr: string
): Promise<CryptoPaymentQrResolution> {
  const body = await authenticatedRequest<{
    resolution: CryptoPaymentQrResolution;
  }>('/api/crypto-payments/resolve', {
    method: 'POST',
    body: JSON.stringify({ qr })
  });
  return body.resolution;
}

export async function createCryptoPayment(
  input: {
    qr: string;
  },
  idempotencyKey: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>('/api/crypto-payments', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(input)
  });
  return body.payment;
}

export async function fetchCryptoPayment(
  paymentId: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}`);
  return body.payment;
}

export async function fetchCryptoPaymentHistory(): Promise<CryptoPaymentRecord[]> {
  const body = await authenticatedRequest<{
    payments: CryptoPaymentRecord[];
  }>('/api/crypto-payments');
  return body.payments;
}

export async function confirmCryptoPaymentLock(
  paymentId: string,
  transactionHash: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}/lock`, {
    method: 'POST',
    body: JSON.stringify({ transactionHash })
  });
  return body.payment;
}

export async function confirmCryptoPaymentResolution(
  paymentId: string,
  transactionHash: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ transactionHash })
  });
  return body.payment;
}

export async function confirmCryptoPaymentRefund(
  paymentId: string,
  transactionHash: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    body: JSON.stringify({ transactionHash })
  });
  return body.payment;
}

export async function confirmCryptoPaymentRefundClaim(
  paymentId: string,
  transactionHash: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}/refund-claim`, {
    method: 'POST',
    body: JSON.stringify({ transactionHash })
  });
  return body.payment;
}

export async function failCryptoPayment(
  paymentId: string,
  reason: 'WALLET_REJECTED' | 'USDC_LOCK_REVERTED',
  transactionHash?: string
): Promise<CryptoPaymentRecord> {
  const body = await authenticatedRequest<{
    payment: CryptoPaymentRecord;
  }>(`/api/crypto-payments/${encodeURIComponent(paymentId)}/fail`, {
    method: 'POST',
    body: JSON.stringify({ reason, transactionHash })
  });
  return body.payment;
}
