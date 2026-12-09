export type CryptoPayFailureReason =
  | 'WALLET_REJECTED'
  | 'USDC_LOCK_REVERTED';

export async function signAndReportCryptoLock(
  submitAndConfirm: () => Promise<string>,
  reportLock: (transactionHash: string) => Promise<void>,
  markFailed: (
    reason: CryptoPayFailureReason,
    transactionHash?: string
  ) => Promise<void>
): Promise<string> {
  let transactionHash: string;
  try {
    transactionHash = await submitAndConfirm();
  } catch (error) {
    const failedHash =
      typeof error === 'object' &&
      error !== null &&
      'transactionHash' in error &&
      typeof error.transactionHash === 'string'
        ? error.transactionHash
        : undefined;
    const reverted =
      typeof error === 'object' &&
      error !== null &&
      'reverted' in error &&
      error.reverted === true &&
      Boolean(failedHash);
    const rejected =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error.code === 4001 || error.code === 'ACTION_REJECTED');
    if (reverted) {
      await markFailed('USDC_LOCK_REVERTED', failedHash);
    } else if (rejected) {
      await markFailed('WALLET_REJECTED');
    }
    throw error;
  }

  await reportLock(transactionHash);
  return transactionHash;
}
