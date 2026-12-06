import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  envDir: '../..',
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
              priority: 30
            },
            {
              name: 'viem-vendor',
              test: /node_modules[\\/](viem|ox|abitype|@noble|@scure)[\\/]/,
              maxSize: 400_000,
              priority: 25
            },
            {
              name: 'dynamic-vendor',
              test: /node_modules[\\/](@dynamic-labs|@dynamic-labs-connectors|@dynamic-labs-wallet)[\\/]/,
              maxSize: 400_000,
              priority: 20
            },
            {
              name: 'wallet-vendor',
              test: /node_modules[\\/](@reown|@walletconnect|@metamask|@coinbase|@solana)[\\/]/,
              maxSize: 400_000,
              priority: 15
            },
            {
              name: 'vendor',
              test: /node_modules/,
              minSize: 50_000,
              maxSize: 400_000,
              priority: 10
            }
          ]
        }
      }
    }
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true
      }
    }
  }
});
