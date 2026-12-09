export function normalizeWithdrawalEmail(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const email = value.trim().toLowerCase();

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return null;
  }

  return email;
}

export function parseWithdrawalAmount(value: unknown): bigint | null {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    return null;
  }

  return BigInt(value);
}

export function parseWithdrawalIdempotencyKey(
  value: string | undefined
): string | null {
  const key = value?.trim();

  if (!key || key.length > 128) {
    return null;
  }

  return key;
}
