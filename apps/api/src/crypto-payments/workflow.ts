export type CryptoPaymentStatus =
  | 'CHECKOUT_PENDING'
  | 'AWAITING_LOCK'
  | 'LOCK_PENDING'
  | 'CREDIT_PENDING'
  | 'PAYOUT_PENDING'
  | 'COMPLETED'
  | 'FAILED';

const transitions: Record<CryptoPaymentStatus, readonly CryptoPaymentStatus[]> = {
  CHECKOUT_PENDING: ['AWAITING_LOCK', 'LOCK_PENDING', 'FAILED'],
  AWAITING_LOCK: ['LOCK_PENDING', 'FAILED'],
  LOCK_PENDING: ['CREDIT_PENDING', 'FAILED'],
  CREDIT_PENDING: ['PAYOUT_PENDING', 'FAILED'],
  PAYOUT_PENDING: ['COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: []
};

export function transitionCryptoPayment(
  current: CryptoPaymentStatus,
  next: CryptoPaymentStatus
): CryptoPaymentStatus {
  if (current === next) {
    return current;
  }

  if (!transitions[current].includes(next)) {
    throw new Error(`Invalid Crypto Pay transition: ${current} -> ${next}`);
  }

  return next;
}

export function canCreditCryptoPayment(
  status: CryptoPaymentStatus,
  lockTransactionHash: string | null
): boolean {
  return status === 'LOCK_PENDING' && Boolean(lockTransactionHash);
}

export function canPayoutCryptoPayment(
  status: CryptoPaymentStatus,
  withdrawalStatus: string | null
): boolean {
  return status === 'CREDIT_PENDING' && withdrawalStatus === 'COMPLETED';
}

export function isCryptoPaymentTerminal(
  status: CryptoPaymentStatus
): boolean {
  return status === 'COMPLETED' || status === 'FAILED';
}
