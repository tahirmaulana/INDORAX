export interface SmartDooitApiConfig {
  xopayApiBaseUrl: string;
  indoraxApiBaseUrl: string;
  internalApiKey: string;
  sessionEncryptionKey: Buffer;
  corsOrigins: string[];
  host: string;
  port: number;
}

function requiredValue(
  env: NodeJS.ProcessEnv,
  name: string
): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured.`);
  }
  return value;
}

function parseXopayApiBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('XOPAY_API_BASE_URL must be a valid URL.', {
      cause: error
    });
  }

  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  const localHttp =
    url.protocol === 'http:' && localHosts.has(url.hostname);
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.replace(/\/+$/, '').endsWith('/api')
  ) {
    throw new Error(
      'XOPAY_API_BASE_URL must use HTTPS and end with /api.'
    );
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parseIndoraxApiBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('INDORAX_API_BASE_URL must be a valid URL.', {
      cause: error
    });
  }

  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  const localHttp =
    url.protocol === 'http:' && localHosts.has(url.hostname);
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password ||
    (url.pathname !== '' && url.pathname !== '/') ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'INDORAX_API_BASE_URL must be an HTTPS origin or a local HTTP origin.'
    );
  }

  return url.origin;
}

function parseInternalApiKey(value: string): string {
  if (!/^[\da-fA-F]{64}$/.test(value)) {
    throw new Error(
      'SMARTDOOIT_INTERNAL_API_KEY must be 64 hexadecimal characters.'
    );
  }
  return value;
}

function parseOrigins(value: string): string[] {
  const origins = value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error('SMARTDOOIT_CORS_ORIGINS must include the web origin.');
  }

  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch (error) {
      throw new Error(
        `SMARTDOOIT_CORS_ORIGINS contains an invalid origin: ${origin}`,
        { cause: error }
      );
    }

    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    if (
      url.origin !== origin ||
      (url.protocol !== 'https:' && !localHosts.has(url.hostname))
    ) {
      throw new Error(
        `SMARTDOOIT_CORS_ORIGINS must contain HTTPS or local origins: ${origin}`
      );
    }
  }

  return origins;
}

function parsePort(value: string | undefined): number {
  const port = Number(value ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer from 1 to 65535.');
  }
  return port;
}

export function readConfig(
  env: NodeJS.ProcessEnv = process.env
): SmartDooitApiConfig {
  const encryptionKey = requiredValue(
    env,
    'SMARTDOOIT_SESSION_ENCRYPTION_KEY'
  );
  if (!/^[\da-fA-F]{64}$/.test(encryptionKey)) {
    throw new Error(
      'SMARTDOOIT_SESSION_ENCRYPTION_KEY must be 64 hexadecimal characters.'
    );
  }

  return {
    xopayApiBaseUrl: parseXopayApiBaseUrl(
      requiredValue(env, 'XOPAY_API_BASE_URL')
    ),
    indoraxApiBaseUrl: parseIndoraxApiBaseUrl(
      requiredValue(env, 'INDORAX_API_BASE_URL')
    ),
    internalApiKey: parseInternalApiKey(
      requiredValue(env, 'SMARTDOOIT_INTERNAL_API_KEY')
    ),
    sessionEncryptionKey: Buffer.from(encryptionKey, 'hex'),
    corsOrigins: parseOrigins(
      requiredValue(env, 'SMARTDOOIT_CORS_ORIGINS')
    ),
    host: env.HOST?.trim() || '0.0.0.0',
    port: parsePort(env.PORT)
  };
}
