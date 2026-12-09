import type {
  ConversionRecord,
  DepositRecord,
  WithdrawalRecord
} from '../auth/api';

export type HistoryFilter =
  | 'ALL'
  | 'IDR_TO_USDC'
  | 'USDC_TO_IDR'
  | 'XOPAY_DEPOSIT'
  | 'XOPAY_WITHDRAWAL';

export type TransactionHistoryItem =
  | { kind: 'CONVERSION'; record: ConversionRecord }
  | { kind: 'DEPOSIT'; record: DepositRecord }
  | { kind: 'WITHDRAWAL'; record: WithdrawalRecord };

export function getTransactionTypeLabel(
  item: TransactionHistoryItem
): string {
  if (item.kind === 'CONVERSION') {
    if (item.record.origin === 'CRYPTOPAY') {
      return item.record.direction === 'IDR_TO_USDC'
        ? 'CryptoPay: beli USDC'
        : 'CryptoPay: jual USDC';
    }

    return item.record.direction === 'IDR_TO_USDC'
      ? 'Beli USDC'
      : 'Jual USDC';
  }

  if (item.record.origin === 'CRYPTOPAY') {
    return item.kind === 'DEPOSIT'
      ? 'CryptoPay: deposit'
      : 'CryptoPay: withdrawal';
  }

  return item.kind === 'DEPOSIT'
    ? 'Deposit dari XoPay'
    : 'Withdrawal ke XoPay';
}

export function combineTransactionHistory(
  conversions: ConversionRecord[],
  deposits: DepositRecord[],
  withdrawals: WithdrawalRecord[]
): TransactionHistoryItem[] {
  return [
    ...conversions.map((record) => ({ kind: 'CONVERSION' as const, record })),
    ...deposits.map((record) => ({ kind: 'DEPOSIT' as const, record })),
    ...withdrawals.map((record) => ({ kind: 'WITHDRAWAL' as const, record }))
  ].sort(
    (left, right) =>
      Date.parse(right.record.createdAt) - Date.parse(left.record.createdAt)
  );
}

export function filterTransactionHistory(
  records: TransactionHistoryItem[],
  filter: HistoryFilter
): TransactionHistoryItem[] {
  if (filter === 'ALL') {
    return records;
  }

  return records.filter((item) => {
    if (item.kind === 'CONVERSION') {
      return item.record.direction === filter;
    }

    return (
      (item.kind === 'DEPOSIT' && filter === 'XOPAY_DEPOSIT') ||
      (item.kind === 'WITHDRAWAL' && filter === 'XOPAY_WITHDRAWAL')
    );
  });
}

export function formatHistoryIdr(idrAmount: string | null): string {
  if (idrAmount === null) {
    return 'Menunggu konfirmasi';
  }

  return `${BigInt(idrAmount).toLocaleString('id-ID')} IDR`;
}

export function formatHistoryUsdc(
  usdcAmountAtomic: string | null,
  decimals: number
): string {
  if (usdcAmountAtomic === null) {
    return 'Menunggu konfirmasi';
  }

  const amountAtomic = BigInt(usdcAmountAtomic);
  const scale = 10n ** BigInt(decimals);
  const whole = (amountAtomic / scale).toLocaleString('id-ID');
  const fraction = (amountAtomic % scale)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');

  return `${whole}${fraction ? `,${fraction}` : ''} USDC`;
}

export function formatHistoryRate(rateSnapshot: string): string {
  return `1 USDC = ${BigInt(rateSnapshot).toLocaleString('id-ID')} IDR`;
}

export function filterConversions(
  records: ConversionRecord[],
  filter: HistoryFilter
): ConversionRecord[] {
  if (filter === 'ALL') {
    return records;
  }

  if (filter !== 'IDR_TO_USDC' && filter !== 'USDC_TO_IDR') {
    return [];
  }

  return records.filter((record) => record.direction === filter);
}

export function getConversionTxHash(
  record: ConversionRecord
): string | null {
  return record.payoutTransactionHash ?? record.sourceTransactionHash;
}

export function shortenTxHash(hash: string): string {
  if (hash.length <= 14) {
    return hash;
  }

  return `${hash.slice(0, 8)}...${hash.slice(-6)}`;
}

const BPS_DENOMINATOR = 10_000n;

export interface SellTaxBreakdown {
  grossIdr: bigint;
  taxAmountIdr: bigint;
  netIdr: bigint;
  taxRateBps: number;
}

export interface BuyTaxBreakdown {
  principalIdr: bigint;
  taxAmountIdr: bigint;
  totalIdr: bigint;
  taxRateBps: number;
}

export interface HistoryIdrBreakdown {
  grossLabel: string;
  grossFormatted: string;
  taxLabel: string;
  taxFormatted: string;
  netLabel: string;
  netIdr: bigint;
  netFormatted: string;
}

export function formatTaxRatePercent(taxRateBps: number): string {
  if (
    !Number.isSafeInteger(taxRateBps) ||
    taxRateBps < 0 ||
    taxRateBps > 10_000
  ) {
    throw new Error(`Invalid tax rate bps: ${taxRateBps}`);
  }

  const bps = BigInt(taxRateBps);
  const whole = bps / 100n;
  const fraction = (bps % 100n)
    .toString()
    .padStart(2, '0')
    .replace(/0+$/, '');

  return `${whole.toLocaleString('id-ID')}${fraction ? `,${fraction}` : ''}%`;
}

function normalizeTaxBps(value: number | null | undefined): number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 10_000
    ? value
    : 0;
}

export function estimateSellBreakdown(
  grossIdr: bigint,
  sellTaxBps: number
): SellTaxBreakdown {
  const safeBps = normalizeTaxBps(sellTaxBps);
  const taxAmountIdr =
    (grossIdr * BigInt(safeBps)) / BPS_DENOMINATOR;
  const netIdr = grossIdr - taxAmountIdr;

  return {
    grossIdr,
    taxAmountIdr,
    netIdr,
    taxRateBps: safeBps
  };
}

export function estimateBuyBreakdown(
  principalIdr: bigint,
  buyTaxBps: number
): BuyTaxBreakdown {
  const safeBps = normalizeTaxBps(buyTaxBps);
  const taxAmountIdr =
    (principalIdr * BigInt(safeBps)) / BPS_DENOMINATOR;
  const totalIdr = principalIdr + taxAmountIdr;

  return {
    principalIdr,
    taxAmountIdr,
    totalIdr,
    taxRateBps: safeBps
  };
}

export function maxBuyPrincipalForBalance(
  balance: bigint,
  buyTaxBps: number
): bigint {
  if (balance <= 0n) {
    return 0n;
  }

  const safeBps = normalizeTaxBps(buyTaxBps);
  return (balance * BPS_DENOMINATOR) / (BPS_DENOMINATOR + BigInt(safeBps));
}

export function formatTaxTypeLabel(
  taxType: string | null,
  direction: ConversionRecord['direction']
): string {
  if (taxType === 'PPH22_FINAL') {
    return 'PPh 22 Final';
  }
  if (taxType === 'PPN') {
    return 'PPN';
  }
  return taxType ?? (direction === 'USDC_TO_IDR' ? 'PPh 22 Final' : 'PPN');
}

export function getHistoryIdrBreakdown(
  record: ConversionRecord
): HistoryIdrBreakdown | null {
  if (record.idrAmount === null || record.idrAmount === undefined) {
    return null;
  }

  const grossIdr = BigInt(record.idrAmount);
  const taxAmountIdr = BigInt(record.taxAmountIdr ?? '0');
  const taxRateBps = normalizeTaxBps(record.taxRateBps);
  const taxType = record.taxType ?? null;
  const taxLabel =
    taxRateBps > 0
      ? `${formatTaxTypeLabel(taxType, record.direction)} (${formatTaxRatePercent(taxRateBps)})`
      : 'Pajak (0%)';

  if (record.direction === 'USDC_TO_IDR') {
    const netIdr = grossIdr - taxAmountIdr;
    return {
      grossLabel: 'Bruto',
      grossFormatted: formatHistoryIdr(grossIdr.toString()),
      taxLabel,
      taxFormatted:
        taxAmountIdr > 0n
          ? `-${formatHistoryIdr(taxAmountIdr.toString())}`
          : formatHistoryIdr('0'),
      netLabel: 'Neto',
      netIdr,
      netFormatted: formatHistoryIdr(netIdr.toString())
    };
  }

  const netIdr = grossIdr + taxAmountIdr;
  return {
    grossLabel: 'Pokok',
    grossFormatted: formatHistoryIdr(grossIdr.toString()),
    taxLabel,
    taxFormatted:
      taxAmountIdr > 0n
        ? `+${formatHistoryIdr(taxAmountIdr.toString())}`
        : formatHistoryIdr('0'),
    netLabel: 'Total',
    netIdr,
    netFormatted: formatHistoryIdr(netIdr.toString())
  };
}
