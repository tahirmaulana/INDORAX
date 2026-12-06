import type { ConversionRecord } from '../auth/api';

export type HistoryFilter = 'ALL' | 'IDR_TO_USDC' | 'USDC_TO_IDR';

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
