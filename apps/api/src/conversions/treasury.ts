import { getAddress, isAddress, type Address } from 'viem';

export function resolveTreasuryAddress(
  configuredAddress: string | undefined,
  ownerWalletAddress: string | null | undefined
): Address | null {
  const ownerAddress = ownerWalletAddress?.trim();

  if (!ownerAddress || !isAddress(ownerAddress)) {
    return null;
  }

  const configured = configuredAddress?.trim();

  if (
    configured &&
    (!isAddress(configured) ||
      getAddress(configured) !== getAddress(ownerAddress))
  ) {
    return null;
  }

  return getAddress(ownerAddress);
}
