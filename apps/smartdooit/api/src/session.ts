import {
  createCipheriv,
  createDecipheriv,
  randomBytes
} from 'node:crypto';

interface SessionPayload {
  providerToken: string;
  expiresAt: number;
}

function getProviderExpiry(
  providerToken: string,
  now: number
): number {
  const parts = providerToken.split('.');
  if (parts.length !== 3) {
    throw new Error('XoPay returned an invalid session token.');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8')
    );
  } catch (error) {
    throw new Error('XoPay returned an invalid session token.', {
      cause: error
    });
  }

  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('exp' in payload) ||
    typeof payload.exp !== 'number' ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp * 1000 <= now
  ) {
    throw new Error('XoPay returned a session token without a valid expiry.');
  }

  return payload.exp * 1000;
}

export function createSessionToken(
  providerToken: string,
  encryptionKey: Buffer,
  now = Date.now()
): string {
  const payload: SessionPayload = {
    providerToken,
    expiresAt: getProviderExpiry(providerToken, now)
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    encryptionKey,
    iv
  );
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();

  return [
    'v1',
    iv.toString('base64url'),
    authTag.toString('base64url'),
    ciphertext.toString('base64url')
  ].join('.');
}

export function readSessionToken(
  sessionToken: string,
  encryptionKey: Buffer,
  now = Date.now()
): string | null {
  if (sessionToken.length > 4096) {
    return null;
  }

  const [version, ivValue, tagValue, ciphertextValue, extra] =
    sessionToken.split('.');
  if (
    version !== 'v1' ||
    !ivValue ||
    !tagValue ||
    !ciphertextValue ||
    extra !== undefined
  ) {
    return null;
  }

  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey,
      Buffer.from(ivValue, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertextValue, 'base64url')),
      decipher.final()
    ]).toString('utf8');
    const payload: unknown = JSON.parse(plaintext);

    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('providerToken' in payload) ||
      typeof payload.providerToken !== 'string' ||
      !('expiresAt' in payload) ||
      typeof payload.expiresAt !== 'number' ||
      !Number.isSafeInteger(payload.expiresAt) ||
      payload.expiresAt <= now
    ) {
      return null;
    }

    return payload.providerToken;
  } catch {
    return null;
  }
}
