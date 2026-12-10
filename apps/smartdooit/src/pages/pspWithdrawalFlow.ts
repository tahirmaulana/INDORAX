import type { CryptoPayPspRecord } from '../api/client';

export function parsePspWithdrawalAmount(value: string): number | null {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    return null;
  }

  const amount = Number(normalized);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function isPspWithdrawalActive(
  withdrawal: CryptoPayPspRecord
): boolean {
  return (
    withdrawal.status === 'PENDING' ||
    withdrawal.status === 'PROCESSING'
  );
}

export function getPspWithdrawalStatusLabel(
  status: CryptoPayPspRecord['status']
): string {
  switch (status) {
    case 'PENDING':
      return 'Menunggu proses';
    case 'PROCESSING':
      return 'Diproses';
    case 'COMPLETED':
      return 'Berhasil';
    case 'FAILED':
      return 'Gagal';
  }
}
