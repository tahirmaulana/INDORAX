import { timingSafeEqual } from 'node:crypto';
import type { TransactionOrigin } from '../database/transaction-origin.js';

const originHeader = 'X-SmartDooit-Transaction-Origin';
const internalKeyHeader = 'X-SmartDooit-Internal-Key';

export function resolveTransactionOrigin(
  headers: Headers,
  expectedInternalKey = process.env.SMARTDOOIT_INTERNAL_API_KEY?.trim()
): TransactionOrigin | null {
  const requestedOrigin = headers.get(originHeader);
  if (requestedOrigin === null) {
    return 'INDORAX';
  }
  if (requestedOrigin !== 'CRYPTOPAY' || !expectedInternalKey) {
    return null;
  }

  const suppliedKey = headers.get(internalKeyHeader);
  if (!suppliedKey) {
    return null;
  }

  const expected = Buffer.from(expectedInternalKey);
  const supplied = Buffer.from(suppliedKey);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return null;
  }

  return 'CRYPTOPAY';
}
