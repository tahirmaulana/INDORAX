import type { SmartDooitApiConfig } from '../config.js';

export interface PaymentProviderConnector {
  login(username: string, password: string): Promise<Response | null>;
  getWallet(providerToken: string): Promise<Response | null>;
  resolveQr(providerToken: string, qr: string): Promise<Response | null>;
  resolveQrisQr(providerToken: string, qr: string): Promise<Response | null>;
  pay(
    providerToken: string,
    payment: { qr: string; pin: string; amount?: number }
  ): Promise<Response | null>;
  payQris(
    providerToken: string,
    payment: {
      qr: string;
      pin: string;
      amount?: number;
      paymentReference: string;
    }
  ): Promise<Response | null>;
  getQrisPayment(
    providerToken: string,
    paymentReference: string
  ): Promise<Response | null>;
}

export function createXopayConnector(
  config: SmartDooitApiConfig,
  fetcher: typeof fetch = fetch
): PaymentProviderConnector {
  async function request(
    path: string,
    init: RequestInit,
    providerToken?: string
  ): Promise<Response | null> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (providerToken) {
      headers.set('Authorization', `Bearer ${providerToken}`);
    }

    try {
      return await fetcher(`${config.xopayApiBaseUrl}${path}`, {
        ...init,
        headers
      });
    } catch {
      return null;
    }
  }

  return {
    login(username, password) {
      return request('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
    },
    getWallet(providerToken) {
      return request('/me', { method: 'GET' }, providerToken);
    },
    resolveQr(providerToken, qr) {
      return request(
        '/qr/resolve',
        { method: 'POST', body: JSON.stringify({ qr }) },
        providerToken
      );
    },
    resolveQrisQr(providerToken, qr) {
      return request(
        '/psp/cryptopay/qris/resolve',
        { method: 'POST', body: JSON.stringify({ qr }) },
        providerToken
      );
    },
    pay(providerToken, payment) {
      return request(
        '/payments',
        { method: 'POST', body: JSON.stringify(payment) },
        providerToken
      );
    },
    payQris(providerToken, payment) {
      return request(
        '/psp/cryptopay/qris/payments',
        { method: 'POST', body: JSON.stringify(payment) },
        providerToken
      );
    },
    getQrisPayment(providerToken, paymentReference) {
      return request(
        `/psp/cryptopay/qris/payments/${encodeURIComponent(paymentReference)}`,
        { method: 'GET' },
        providerToken
      );
    }
  };
}
