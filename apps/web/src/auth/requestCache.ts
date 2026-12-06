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
  loader: (force?: boolean) => Promise<T>,
  now: () => number = () => Date.now()
): (force?: boolean) => Promise<T> {
  let cached: { value: T; expiresAt: number } | null = null;
  let inFlight: Promise<T> | null = null;

  return (force = false) => {
    if (!force && cached && now() < cached.expiresAt) {
      return Promise.resolve(cached.value);
    }

    if (!force && inFlight) {
      return inFlight;
    }

    const promise = loader(force)
      .then((value) => {
        cached = { value, expiresAt: now() + ttlMs };
        return value;
      })
      .finally(() => {
        if (inFlight === promise) {
          inFlight = null;
        }
      });

    inFlight = promise;
    return promise;
  };
}
