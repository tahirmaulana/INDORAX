import type { SmartDooitApiConfig } from '../config.js';

export interface IndoraxApiConnector {
  request(path: string, init: RequestInit): Promise<Response | null>;
}

export function createIndoraxApiConnector(
  config: SmartDooitApiConfig,
  fetcher: typeof fetch = fetch
): IndoraxApiConnector {
  return {
    async request(path, init) {
      const headers = new Headers(init.headers);
      headers.set('Accept', 'application/json');

      try {
        return await fetcher(`${config.indoraxApiBaseUrl}${path}`, {
          ...init,
          headers
        });
      } catch {
        return null;
      }
    }
  };
}
