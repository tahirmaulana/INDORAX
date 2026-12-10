import type { CryptoPayPaymentResolution } from '../api/client';

const BASIS_POINTS = 10_000n;

export const QRIS_SLIPPAGE_TOLERANCE_BPS = 100;

export type QrisFlowStage =
  | 'RESOLVED'
  | 'SELL'
  | 'WITHDRAWAL'
  | 'PAYMENT'
  | 'EXPIRED';

export interface QrisFlowState {
  version: 1;
  mode: 'CLASSIC' | 'ONE_BUTTON';
  paymentMethod: 'QRIS' | 'GPN_DEBIT';
  gpnDebitCardLast4: string | null;
  sellConfirmationRequired: boolean;
  stage: QrisFlowStage;
  qr: string;
  resolution: CryptoPayPaymentResolution;
  amountInput: string;
  paymentAmount: number | null;
  rateSnapshot: number;
  rateSnapshotAt: string;
  tokenDecimals: number;
  sellTaxBps: number;
  sellAmount: string;
  sellIdempotencyKey: string;
  sellSubmitted: boolean;
  netProceedsIdr: number;
  completedSellIds: string[];
  sellTransactionHashes: string[];
  withdrawalIdempotencyKey: string;
  withdrawalSubmitted: boolean;
  paymentReference: string;
  paymentSubmitted: boolean;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isQrisStage(value: unknown): value is QrisFlowStage {
  return (
    value === 'RESOLVED' ||
    value === 'SELL' ||
    value === 'WITHDRAWAL' ||
    value === 'PAYMENT' ||
    value === 'EXPIRED'
  );
}

export function parseQrisFlow(value: unknown): QrisFlowState {
  if (!isRecord(value)) {
    throw new Error('Data flow QRIS tersimpan tidak valid.');
  }

  const record = value;
  const resolution = record.resolution;
  if (!isRecord(resolution)) {
    throw new Error('Data hasil resolve QRIS tersimpan tidak valid.');
  }

  const paymentIntent = resolution.paymentIntent;
  if (!isRecord(paymentIntent)) {
    throw new Error('Payment intent QRIS tersimpan tidak valid.');
  }

  const payee = paymentIntent.payee;
  if (!isRecord(payee)) {
    throw new Error('Penerima QRIS tersimpan tidak valid.');
  }

  if (
    record.version !== 1 ||
    (record.mode !== undefined &&
      record.mode !== 'CLASSIC' &&
      record.mode !== 'ONE_BUTTON') ||
    (record.sellConfirmationRequired !== undefined &&
      typeof record.sellConfirmationRequired !== 'boolean') ||
    (record.paymentMethod !== undefined &&
      record.paymentMethod !== 'QRIS' &&
      record.paymentMethod !== 'GPN_DEBIT') ||
    (record.gpnDebitCardLast4 !== undefined &&
      record.gpnDebitCardLast4 !== null &&
      (typeof record.gpnDebitCardLast4 !== 'string' ||
        !/^[a-z0-9]{4}$/i.test(record.gpnDebitCardLast4))) ||
    !isQrisStage(record.stage) ||
    typeof record.qr !== 'string' ||
    ((record.paymentMethod ?? 'QRIS') === 'QRIS' && !record.qr) ||
    ((record.paymentMethod ?? 'QRIS') === 'GPN_DEBIT' &&
      (typeof record.gpnDebitCardLast4 !== 'string' ||
        !/^[a-z0-9]{4}$/i.test(record.gpnDebitCardLast4))) ||
    typeof paymentIntent.id !== 'string' ||
    typeof payee.username !== 'string' ||
    typeof payee.displayName !== 'string' ||
    (paymentIntent.amount !== null &&
      (typeof paymentIntent.amount !== 'number' ||
        !Number.isSafeInteger(paymentIntent.amount) ||
        paymentIntent.amount <= 0)) ||
    typeof paymentIntent.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(paymentIntent.expiresAt)) ||
    typeof record.amountInput !== 'string' ||
    (record.paymentAmount !== null &&
      (typeof record.paymentAmount !== 'number' ||
        !Number.isSafeInteger(record.paymentAmount) ||
        record.paymentAmount <= 0)) ||
    typeof record.rateSnapshot !== 'number' ||
    !Number.isSafeInteger(record.rateSnapshot) ||
    record.rateSnapshot <= 0 ||
    typeof record.rateSnapshotAt !== 'string' ||
    !Number.isFinite(Date.parse(record.rateSnapshotAt)) ||
    typeof record.tokenDecimals !== 'number' ||
    !Number.isInteger(record.tokenDecimals) ||
    record.tokenDecimals < 0 ||
    record.tokenDecimals > 36 ||
    typeof record.sellTaxBps !== 'number' ||
    !Number.isSafeInteger(record.sellTaxBps) ||
    record.sellTaxBps < 0 ||
    record.sellTaxBps >= Number(BASIS_POINTS) ||
    typeof record.sellAmount !== 'string' ||
    !isUuid(record.sellIdempotencyKey) ||
    typeof record.sellSubmitted !== 'boolean' ||
    typeof record.netProceedsIdr !== 'number' ||
    !Number.isSafeInteger(record.netProceedsIdr) ||
    record.netProceedsIdr < 0 ||
    !Array.isArray(record.completedSellIds) ||
    !record.completedSellIds.every((id) => typeof id === 'string') ||
    (record.sellTransactionHashes !== undefined &&
      (!Array.isArray(record.sellTransactionHashes) ||
        !record.sellTransactionHashes.every(
          (hash) =>
            typeof hash === 'string' &&
            /^0x[0-9a-f]{64}$/i.test(hash)
        ))) ||
    !isUuid(record.withdrawalIdempotencyKey) ||
    typeof record.withdrawalSubmitted !== 'boolean' ||
    !isUuid(record.paymentReference) ||
    typeof record.paymentSubmitted !== 'boolean'
  ) {
    throw new Error('Data flow QRIS tersimpan tidak lengkap.');
  }

  const amount = paymentIntent.amount;
  const paymentAmount = record.paymentAmount;
  const completedSellIds = record.completedSellIds.filter(
    (id): id is string => typeof id === 'string'
  );
  const sellTransactionHashes =
    record.sellTransactionHashes === undefined
      ? []
      : record.sellTransactionHashes.filter(
          (hash): hash is string =>
            typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash)
        );

  if (
    typeof record.stage !== 'string' ||
    typeof record.rateSnapshot !== 'number' ||
    typeof record.netProceedsIdr !== 'number' ||
    typeof record.sellSubmitted !== 'boolean' ||
    typeof record.withdrawalSubmitted !== 'boolean' ||
    typeof record.sellAmount !== 'string' ||
    typeof record.amountInput !== 'string' ||
    typeof record.rateSnapshotAt !== 'string' ||
    typeof record.qr !== 'string' ||
    !isUuid(record.sellIdempotencyKey) ||
    !isUuid(record.withdrawalIdempotencyKey) ||
    !isUuid(record.paymentReference)
  ) {
    throw new Error('Data flow QRIS tersimpan tidak lengkap.');
  }

  return {
    version: 1,
    mode: record.mode === 'ONE_BUTTON' ? 'ONE_BUTTON' : 'CLASSIC',
    paymentMethod:
      record.paymentMethod === 'GPN_DEBIT' ? 'GPN_DEBIT' : 'QRIS',
    gpnDebitCardLast4:
      typeof record.gpnDebitCardLast4 === 'string'
        ? record.gpnDebitCardLast4
        : null,
    sellConfirmationRequired: record.sellConfirmationRequired === true,
    stage: record.stage,
    qr: record.qr,
    resolution: {
      paymentIntent: {
        id: paymentIntent.id,
        payee: {
          username: payee.username,
          displayName: payee.displayName
        },
        amount,
        expiresAt: paymentIntent.expiresAt
      }
    },
    amountInput: record.amountInput,
    paymentAmount,
    rateSnapshot: record.rateSnapshot,
    rateSnapshotAt: record.rateSnapshotAt,
    tokenDecimals: record.tokenDecimals,
    sellTaxBps: record.sellTaxBps,
    sellAmount: record.sellAmount,
    sellIdempotencyKey: record.sellIdempotencyKey,
    sellSubmitted: record.sellSubmitted,
    netProceedsIdr: record.netProceedsIdr,
    completedSellIds,
    sellTransactionHashes,
    withdrawalIdempotencyKey: record.withdrawalIdempotencyKey,
    withdrawalSubmitted: record.withdrawalSubmitted,
    paymentReference: record.paymentReference,
    paymentSubmitted: record.paymentSubmitted
  };
}

export function getQrisConservativeRate(
  activeRateIdrPerUsdc: number
): number | null {
  if (!Number.isSafeInteger(activeRateIdrPerUsdc) || activeRateIdrPerUsdc <= 0) {
    return null;
  }

  const rate =
    (BigInt(activeRateIdrPerUsdc) *
      BigInt(BASIS_POINTS - BigInt(QRIS_SLIPPAGE_TOLERANCE_BPS))) /
    BASIS_POINTS;

  return rate > 0n && rate <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(rate)
    : null;
}

export function estimateNetIdrAtRate(
  amountAtomic: bigint,
  rateIdrPerUsdc: number,
  sellTaxBps: number,
  tokenDecimals: number
): bigint | null {
  if (
    amountAtomic < 0n ||
    !Number.isSafeInteger(rateIdrPerUsdc) ||
    rateIdrPerUsdc <= 0 ||
    !Number.isSafeInteger(sellTaxBps) ||
    sellTaxBps < 0 ||
    sellTaxBps >= Number(BASIS_POINTS) ||
    !Number.isInteger(tokenDecimals) ||
    tokenDecimals < 0 ||
    tokenDecimals > 36
  ) {
    return null;
  }

  const gross =
    (amountAtomic * BigInt(rateIdrPerUsdc)) /
    10n ** BigInt(tokenDecimals);
  const tax = (gross * BigInt(sellTaxBps)) / BASIS_POINTS;
  return gross - tax;
}

export function minimumUsdcAtomicForNetIdr(
  targetNetIdr: number,
  activeRateIdrPerUsdc: number,
  sellTaxBps: number,
  tokenDecimals: number
): bigint | null {
  const conservativeRate = getQrisConservativeRate(activeRateIdrPerUsdc);
  if (
    !Number.isSafeInteger(targetNetIdr) ||
    targetNetIdr <= 0 ||
    conservativeRate === null ||
    !Number.isSafeInteger(sellTaxBps) ||
    sellTaxBps < 0 ||
    sellTaxBps >= Number(BASIS_POINTS) ||
    !Number.isInteger(tokenDecimals) ||
    tokenDecimals < 0 ||
    tokenDecimals > 36
  ) {
    return null;
  }

  const target = BigInt(targetNetIdr);
  let low = 0n;
  let high = 1n;
  let foundUpperBound = false;

  for (let attempt = 0; attempt < 256; attempt += 1) {
    const net = estimateNetIdrAtRate(
      high,
      conservativeRate,
      sellTaxBps,
      tokenDecimals
    );
    if (net !== null && net >= target) {
      foundUpperBound = true;
      break;
    }
    high *= 2n;
  }

  if (!foundUpperBound) {
    return null;
  }

  while (low < high) {
    const middle = (low + high) / 2n;
    const net = estimateNetIdrAtRate(
      middle,
      conservativeRate,
      sellTaxBps,
      tokenDecimals
    );
    if (net !== null && net >= target) {
      high = middle;
    } else {
      low = middle + 1n;
    }
  }

  return low;
}

export function formatUsdcAtomicInput(
  amountAtomic: bigint,
  tokenDecimals: number
): string {
  if (
    amountAtomic < 0n ||
    !Number.isInteger(tokenDecimals) ||
    tokenDecimals < 0 ||
    tokenDecimals > 36
  ) {
    throw new Error('Jumlah USDC untuk QRIS tidak valid.');
  }

  const scale = 10n ** BigInt(tokenDecimals);
  const whole = (amountAtomic / scale).toString();
  const fraction = (amountAtomic % scale)
    .toString()
    .padStart(tokenDecimals, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
