import { INDORAXX_CONFIG } from '@indoraxx/shared';

const USDC_SCALE = 10n ** BigInt(
  INDORAXX_CONFIG.token.decimals
);

const POSTGRES_BIGINT_MAX =
  9_223_372_036_854_775_807n;

function requirePositiveRate(idrPerUsdc: bigint): bigint {
  if (idrPerUsdc <= 0n) {
    throw new Error('Conversion rate must be positive');
  }

  return idrPerUsdc;
}

export function parseIdrAmount(
  value: unknown
): bigint {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d*$/.test(value)
  ) {
    throw new Error(
      'Enter a positive whole-number IDR amount'
    );
  }

  const amount = BigInt(value);

  if (amount > POSTGRES_BIGINT_MAX) {
    throw new Error('IDR amount is too large');
  }

  return amount;
}

export function idrToUsdcAtomic(
  idrAmount: bigint,
  idrPerUsdc: bigint
): bigint {
  return (idrAmount * USDC_SCALE) / requirePositiveRate(idrPerUsdc);
}

export function usdcAtomicToIdr(
  usdcAmountAtomic: bigint,
  idrPerUsdc: bigint
): bigint {
  return (usdcAmountAtomic * requirePositiveRate(idrPerUsdc)) / USDC_SCALE;
}

export function parseHistoryLimit(
  rawLimit: string | undefined
): number {
  if (rawLimit === undefined || rawLimit === '') {
    return 50;
  }

  if (!/^[1-9]\d*$/.test(rawLimit)) {
    throw new Error('Limit must be an integer between 1 and 100');
  }

  const limit = Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit > 100) {
    throw new Error('Limit must be an integer between 1 and 100');
  }

  return limit;
}
