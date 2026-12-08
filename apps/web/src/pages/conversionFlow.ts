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
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

export function parsePendingConversionOperation(
  serialized: string
): PendingConversionOperation | null {
  let value: unknown;

  try {
    value = JSON.parse(serialized);
  } catch {
    return null;
  }

  if (
    !isRecord(value) ||
    (
      value.direction !== 'BUY' &&
      value.direction !== 'SELL'
    ) ||
    typeof value.amount !== 'string' ||
    typeof value.rateSnapshot !== 'number' ||
    !Number.isSafeInteger(
      value.rateSnapshot
    ) ||
    value.rateSnapshot <= 0 ||
    typeof value.snapshotAt !== 'string' ||
    value.snapshotAt.length === 0
  ) {
    return null;
  }

  if (value.direction === 'BUY') {
    if (
      !/^[1-9]\d*$/.test(value.amount) ||
      typeof value.idempotencyKey !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(
        value.idempotencyKey
      )
    ) {
      return null;
    }

    return {
      direction: 'BUY',
      amount: value.amount,
      rateSnapshot: value.rateSnapshot,
      snapshotAt: value.snapshotAt,
      idempotencyKey:
        value.idempotencyKey,
      ...(
        typeof value.conversionId === 'string'
          ? {
              conversionId:
                value.conversionId
            }
          : {}
      )
    };
  }

  if (
    !/^\d+(?:\.\d{1,6})?$/.test(
      value.amount
    ) ||
    (
      typeof value.transactionHash !==
        'string' &&
      typeof value.conversionId !== 'string'
    )
  ) {
    return null;
  }

  if (
    value.transactionHash !== undefined &&
    (
      typeof value.transactionHash !==
        'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(
        value.transactionHash
      )
    )
  ) {
    return null;
  }

  return {
    direction: 'SELL',
    amount: value.amount,
    rateSnapshot: value.rateSnapshot,
    snapshotAt: value.snapshotAt,
    ...(
      typeof value.transactionHash === 'string'
        ? {
            transactionHash:
              value.transactionHash
          }
        : {}
    ),
    ...(
      typeof value.conversionId === 'string'
        ? {
            conversionId:
              value.conversionId
          }
        : {}
    )
  };
}

export const DEFAULT_QUOTE_LOCK_SECONDS = 60;

export function getQuoteLockRemainingSeconds(
  expiresAtMs: number,
  nowMs: number
): number {
  if (expiresAtMs <= nowMs) {
    return 0;
  }

  return Math.ceil((expiresAtMs - nowMs) / 1_000);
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
