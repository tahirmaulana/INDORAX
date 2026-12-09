import { createPublicClient, defineChain, http } from 'viem';
import { cryptoDaspConfiguration } from '../crypto-payments/dasp.js';

export function getDooitPublicClient() {
  const configuration = cryptoDaspConfiguration();
  const chain = defineChain({
    id: configuration.chainId,
    name: configuration.networkName,
    nativeCurrency: {
      name: 'Ether',
      symbol: 'ETH',
      decimals: 18
    },
    rpcUrls: {
      default: { http: [configuration.rpcUrl] }
    }
  });
  return createPublicClient({
    chain,
    transport: http(configuration.rpcUrl, {
      retryCount: 2,
      retryDelay: 500,
      timeout: 10_000
    })
  });
}
