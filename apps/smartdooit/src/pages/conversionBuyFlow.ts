import type {
  CryptoPayConversionConfig,
  CryptoPaySynchronizedAccount
} from '../api/client';

export interface BuyEstimate {
  principalIdr: bigint;
  taxIdr: bigint;
  totalIdr: bigint;
  usdcAtomic: bigint;
}

export function parseIdrAmount(value: string): bigint | null {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    return null;
  }
  return BigInt(normalized);
}

export function estimateBuy(
  principalIdr: bigint,
  config: CryptoPayConversionConfig
): BuyEstimate | null {
  if (principalIdr <= 0n) {
    return null;
  }

  const { idrPerUsdc, buyTaxBps } = config.conversion;
  const decimals = config.token.decimals;
  if (
    !Number.isSafeInteger(idrPerUsdc) ||
    idrPerUsdc <= 0 ||
    !Number.isSafeInteger(buyTaxBps) ||
    buyTaxBps < 0 ||
    buyTaxBps > 10_000 ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18
  ) {
    return null;
  }

  const taxIdr = (principalIdr * BigInt(buyTaxBps)) / 10_000n;
  const usdcAtomic =
    (principalIdr * 10n ** BigInt(decimals)) / BigInt(idrPerUsdc);
  if (usdcAtomic <= 0n) {
    return null;
  }

  return {
    principalIdr,
    taxIdr,
    totalIdr: principalIdr + taxIdr,
    usdcAtomic
  };
}

export function isSafeBuyBalance(
  account: CryptoPaySynchronizedAccount
): boolean {
  return (
    Number.isSafeInteger(account.idrAvailable) &&
    account.idrAvailable >= 0
  );
}
