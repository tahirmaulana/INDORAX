import { INDORAXX_CONFIG } from '@indoraxx/shared';

const USDC_SCALE = 10n ** BigInt(
  INDORAXX_CONFIG.token.decimals
);

const POSTGRES_BIGINT_MAX =
  9_223_372_036_854_775_807n;

export const DEFAULT_BUY_TAX_BPS = 0;
export const DEFAULT_SELL_TAX_BPS = 21;
const BPS_DENOMINATOR = 10_000n;

export interface ConversionTaxConfig {
  buyTaxBps: number;
  sellTaxBps: number;
}

export interface IdrTaxBreakdown {
  taxAmountIdr: bigint;
  netIdr: bigint;
}

export function parseTaxBps(
  rawValue: string | undefined,
  defaultBps: number,
  envName = 'TAX_BPS'
): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    if (
      !Number.isSafeInteger(defaultBps) ||
      defaultBps < 0 ||
      defaultBps > 10_000
    ) {
      throw new Error(
        `${envName} must be an integer between 0 and 10000 (got "${defaultBps}")`
      );
    }

    return defaultBps;
  }

  const trimmed = rawValue.trim();

  if (!/^(0|[1-9]\d*)$/.test(trimmed)) {
    throw new Error(
      `${envName} must be an integer between 0 and 10000 (got "${rawValue}")`
    );
  }

  const bps = Number(trimmed);

  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    throw new Error(
      `${envName} must be an integer between 0 and 10000 (got "${rawValue}")`
    );
  }

  return bps;
}

export function loadTaxConfig(
  env: Record<string, string | undefined> = process.env
): ConversionTaxConfig {
  return {
    buyTaxBps: parseTaxBps(
      env.BUY_TAX_BPS,
      DEFAULT_BUY_TAX_BPS,
      'BUY_TAX_BPS'
    ),
    sellTaxBps: parseTaxBps(
      env.SELL_TAX_BPS,
      DEFAULT_SELL_TAX_BPS,
      'SELL_TAX_BPS'
    )
  };
}

export function calculateIdrTax(
  grossIdr: bigint,
  taxRateBps: number
): IdrTaxBreakdown {
  if (grossIdr < 0n) {
    throw new Error('Gross IDR amount must be non-negative');
  }

  if (
    !Number.isSafeInteger(taxRateBps) ||
    taxRateBps < 0 ||
    taxRateBps > 10_000
  ) {
    throw new Error(
      `Tax rate bps must be an integer between 0 and 10000 (got "${taxRateBps}")`
    );
  }

  const taxAmountIdr =
    (grossIdr * BigInt(taxRateBps)) / BPS_DENOMINATOR;
  const netIdr = grossIdr - taxAmountIdr;

  return { taxAmountIdr, netIdr };
}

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
