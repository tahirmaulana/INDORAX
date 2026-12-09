import type {
  ConversionRecord
} from '../auth/api';

export interface PendingConversionOperation {
  direction: 'BUY' | 'SELL';
  amount: string;
  rateSnapshot: number;
  snapshotAt: string;
  idempotencyKey?: string;
  transactionHash?: string;
  conversionId?: string;
  expectedUsdcAmountAtomic?: string;
  sellIntentExpiresAt?: string;
}

export function toPendingConversionOperation(
  conversion: ConversionRecord,
  tokenDecimals: number
): PendingConversionOperation | null {
  const rateSnapshot = Number(conversion.rateSnapshot);
  if (
    !Number.isSafeInteger(rateSnapshot) ||
    rateSnapshot <= 0
  ) {
    return null;
  }

  const common = {
    rateSnapshot,
    snapshotAt: conversion.rateSnapshotAt ?? conversion.createdAt,
    conversionId: conversion.id
  };

  if (conversion.direction === 'IDR_TO_USDC') {
    if (
      conversion.idrAmount === null ||
      !/^[1-9]\d*$/.test(conversion.idrAmount)
    ) {
      return null;
    }
    return {
      ...common,
      direction: 'BUY',
      amount: conversion.idrAmount
    };
  }

  if (
    !Number.isInteger(tokenDecimals) ||
    tokenDecimals < 0 ||
    tokenDecimals > 18
  ) {
    return null;
  }
  const atomicAmount =
    conversion.expectedUsdcAmountAtomic ??
    conversion.usdcAmountAtomic;
  if (atomicAmount === null || !/^[1-9]\d*$/.test(atomicAmount)) {
    return null;
  }

  const scale = 10n ** BigInt(tokenDecimals);
  const atomic = BigInt(atomicAmount);
  const whole = (atomic / scale).toString();
  const fraction = (atomic % scale)
    .toString()
    .padStart(tokenDecimals, '0')
    .replace(/0+$/, '');

  return {
    ...common,
    direction: 'SELL',
    amount: `${whole}${fraction ? `.${fraction}` : ''}`,
    transactionHash:
      conversion.sourceTransactionHash ?? undefined,
    expectedUsdcAmountAtomic: atomicAmount,
    sellIntentExpiresAt:
      conversion.sellIntentExpiresAt ?? undefined
  };
}

export async function pollConversionUntilTerminal(
  initial: ConversionRecord,
  fetchStatus: (
    conversionId: string
  ) => Promise<ConversionRecord>,
  onUpdate: (
    conversion: ConversionRecord
  ) => void,
  intervalMs = 2_000,
  maxAttempts = 30
): Promise<ConversionRecord> {
  let conversion = initial;
  let attempts = 0;

  while (
    (
      conversion.status === 'PENDING' ||
      conversion.status === 'PROCESSING'
    ) &&
    attempts < maxAttempts
  ) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, intervalMs);
    });

    conversion = await fetchStatus(
      conversion.id
    );

    onUpdate(conversion);
    attempts += 1;
  }

  return conversion;
}
