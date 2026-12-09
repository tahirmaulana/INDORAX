export const CRYPTO_PAY_ROUTE_PATH = '/crypto-pay';
export const CRYPTO_PAY_NAVIGATION_LABEL = 'Crypto Pay (QR)';

export function CryptoPayNavigationIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM20 14v2M17 20h4M20 18v3" />
    </svg>
  );
}
