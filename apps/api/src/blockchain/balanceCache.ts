export interface BalanceCacheOptions {
  ttlMs: number;
  staleMaxAgeMs: number;
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
}

export interface BalanceCache<T> {
  getOrLoad(
    key: string,
    loader: () => Promise<T>,
    options?: { force?: boolean }
  ): Promise<T>;
  invalidate(key: string): void;
}

export function createBalanceCache<T>({
  ttlMs,
  staleMaxAgeMs,
  now = () => Date.now()
}: BalanceCacheOptions): BalanceCache<T> {
  const entries = new Map<string, CacheEntry<T>>();
  const inFlight = new Map<string, Promise<T>>();

  return {
    getOrLoad(key, loader, options) {
      const normalizedKey = key.toLowerCase();
      const force = options?.force ?? false;
      const existingEntry = entries.get(normalizedKey);

      if (!force && existingEntry && now() < existingEntry.expiresAt) {
        return Promise.resolve(existingEntry.value);
      }

      if (!force) {
        const pending = inFlight.get(normalizedKey);
        if (pending) {
          return pending;
        }
      }

      const promise = loader()
        .then((value) => {
          const timestamp = now();
          entries.set(normalizedKey, {
            value,
            expiresAt: timestamp + ttlMs,
            staleUntil: timestamp + staleMaxAgeMs
          });
          return value;
        })
        .catch((error: unknown) => {
          const fallback = entries.get(normalizedKey);
          if (fallback && now() < fallback.staleUntil) {
            return fallback.value;
          }
          throw error;
        })
        .finally(() => {
          if (inFlight.get(normalizedKey) === promise) {
            inFlight.delete(normalizedKey);
          }
        });

      inFlight.set(normalizedKey, promise);
      return promise;
    },

    invalidate(key) {
      entries.delete(key.toLowerCase());
    }
  };
}
