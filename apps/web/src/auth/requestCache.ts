export function dedupeInFlight<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  factory: () => Promise<T>
): Promise<T> {
  const existing = cache.get(key);
  if (existing) {
    return existing;
  }

  const promise = factory().finally(() => {
    cache.delete(key);
  });

  cache.set(key, promise);
  return promise;
}

export function createTtlLoader<T>(
  ttlMs: number,
  loader: () => Promise<T>,
  now: () => number = () => Date.now()
): () => Promise<T> {
  let cached: { value: T; expiresAt: number } | null = null;
  let inFlight: Promise<T> | null = null;

  return () => {
    if (cached && now() < cached.expiresAt) {
      return Promise.resolve(cached.value);
    }

    if (inFlight) {
      return inFlight;
    }

    inFlight = loader()
      .then((value) => {
        cached = { value, expiresAt: now() + ttlMs };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });

    return inFlight;
  };
}
