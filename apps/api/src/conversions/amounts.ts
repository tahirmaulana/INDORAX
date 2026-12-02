import { INDORAXX_CONFIG } from '@indoraxx/shared';

const IDR_PER_USDC = BigInt(
  INDORAXX_CONFIG.conversion.idrPerUsdc
);
const USDC_SCALE = 10n ** BigInt(
  INDORAXX_CONFIG.token.decimals
);
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;

export function parseIdrAmount(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d*$/.test(value)
  ) {
    throw new Error('Enter a positive whole-number IDR amount');
  }

  const amount = BigInt(value);

  if (amount > POSTGRES_BIGINT_MAX) {
    throw new Error('IDR amount is too large');
  }

  return amount;
}

export function idrToUsdcAtomic(
  idrAmount: bigint
): bigint {
  return (idrAmount * USDC_SCALE) / IDR_PER_USDC;
}

export function usdcAtomicToIdr(
  usdcAmountAtomic: bigint
): bigint {
  return (usdcAmountAtomic * IDR_PER_USDC) / USDC_SCALE;
}
