import { useEffect, useRef, useState } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  encodeFunctionData,
  type Address,
} from 'viem';
import {
  fetchApiConfig,
  fetchConversionStatus,
  fetchOnchainBalances,
  submitBuyConversion,
  submitSellConversion,
  synchronizeAuthenticatedAccount,
  type ApiConfig,
  type ConversionRecord,
  type OnchainBalances,
  type SynchronizedProfile
} from '../auth/api';
import {
  parsePendingConversionOperation,
  pollConversionUntilTerminal,
  type PendingConversionOperation
} from './conversionFlow';

type Direction = 'BUY' | 'SELL';
type TransactionModalState =
  | { phase: 'loading' }
  | { phase: 'success'; message: string }
  | { phase: 'failure'; message: string };

const erc20TransferAbi = [
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  }
] as const;

function parseIdrInput(value: string): bigint | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }

  const amount = BigInt(value);
  return amount > 0n ? amount : null;
}

function parseUsdcInput(
  value: string,
  decimals: number
): bigint | null {
  const normalized = value.replace(',', '.');

  if (!new RegExp(`^\\d+(?:\\.\\d{0,${decimals}})?$`).test(normalized)) {
    return null;
  }

  const scale = 10n ** BigInt(decimals);
  const [whole, fraction = ''] = normalized.split('.');
  const amount =
    BigInt(whole) * scale +
    BigInt(fraction.padEnd(decimals, '0') || '0');

  return amount > 0n ? amount : null;
}

function formatIdr(amount: bigint): string {
  return `${amount.toLocaleString('id-ID')} IDR`;
}

function formatUsdc(amountAtomic: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = (amountAtomic / scale).toLocaleString('id-ID');
  const fraction = (amountAtomic % scale)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');

  return `${whole}${fraction ? `,${fraction}` : ''} USDC`;
}

function formatUsdcForWallet(
  amountAtomic: bigint,
  decimals: number
): string {
  const scale = 10n ** BigInt(decimals);
  const whole = (amountAtomic / scale).toString();
  const fraction = (amountAtomic % scale)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');

  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

function isExpectedNetwork(
  currentNetwork: string | number | undefined,
  expectedChainId: number
): boolean {
  const network = String(currentNetwork ?? '');

  return (
    network === String(expectedChainId) ||
    network.endsWith(`:${expectedChainId}`)
  );
}

async function sendUsdc(
  wallet: NonNullable<
    ReturnType<typeof useDynamicContext>['primaryWallet']
  >,
  tokenAddress: string,
  treasuryAddress: string,
  amountAtomic: bigint,
  chainId: number
): Promise<string> {
  const walletNetwork = await wallet.getNetwork();

  if (!isExpectedNetwork(walletNetwork, chainId)) {
    await wallet.switchNetwork(chainId);
  }

  if (
    !('getWalletClient' in wallet) ||
    typeof wallet.getWalletClient !== 'function'
  ) {
    throw new Error(
      'The connected wallet does not support ERC-20 transactions.'
    );
  }

  const walletClient = await wallet.getWalletClient(String(chainId));
  const sender = wallet.address as Address;

  return walletClient.sendTransaction({
    account: sender,
    to: tokenAddress as Address,
    data: encodeFunctionData({
      abi: erc20TransferAbi,
      functionName: 'transfer',
      args: [treasuryAddress as Address, amountAtomic]
    }),
    value: 0n
  });
}

export function FundsPage() {
  const { user, primaryWallet } = useDynamicContext();
  const [direction, setDirection] = useState<Direction>('BUY');
  const [amount, setAmount] = useState('');
  const pendingStorageKey = `indorax:pending-conversion:v1:${
    primaryWallet?.address.toLowerCase() ?? 'guest'
  }`;
  const [apiConfig, setApiConfig] = useState<ApiConfig | null>(null);
  const [profile, setProfile] = useState<SynchronizedProfile | null>(null);
  const [onchain, setOnchain] = useState<OnchainBalances | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState('');
  const [pendingOperation, setPendingOperation] =
    useState<PendingConversionOperation | null>(null);
  const [recentConversions, setRecentConversions] =
    useState<ConversionRecord[]>([]);
  const [transactionModal, setTransactionModal] =
    useState<TransactionModalState | null>(null);
  const transactionModalTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (transactionModalTimer.current !== null) {
        window.clearTimeout(transactionModalTimer.current);
      }
    };
  }, []);

  function showTransactionResult(
    result: Exclude<TransactionModalState, { phase: 'loading' }>
  ): void {
    setTransactionModal(result);
    if (transactionModalTimer.current !== null) {
      window.clearTimeout(transactionModalTimer.current);
    }
    transactionModalTimer.current = window.setTimeout(() => {
      setTransactionModal(null);
      transactionModalTimer.current = null;
    }, 1500);
  }

  useEffect(() => {
    let cancelled = false;
    let pending: PendingConversionOperation | null = null;
    let loadError = '';
    setApiConfig(null);
    setProfile(null);
    setOnchain(null);
    setLoading(true);
    setProcessing(false);

    try {
      const saved = window.localStorage.getItem(pendingStorageKey);

      if (saved !== null) {
        pending = parsePendingConversionOperation(saved);

        if (pending) {
          setDirection(pending.direction);
          setAmount(pending.amount);
        } else {
          window.localStorage.removeItem(pendingStorageKey);
          loadError =
            'Saved conversion state was invalid and has been cleared.';
        }
      }
    } catch (error: unknown) {
      loadError =
        error instanceof Error
          ? error.message
          : 'Unable to load the pending conversion state.';
    }

    setPendingOperation(pending);
    setMessage(loadError);

    if (!user || !primaryWallet?.address) {
      setLoading(false);
      setMessage('Connect your Dynamic wallet to convert funds.');
      return () => {
        cancelled = true;
      };
    }

    void synchronizeAuthenticatedAccount(primaryWallet.address)
      .then(async (synchronizedProfile) => {
        if (cancelled) {
          return;
        }

        setProfile(synchronizedProfile);

        const config = await fetchApiConfig();

        if (cancelled) {
          return;
        }

        setApiConfig(config);

        try {
          const balances = await fetchOnchainBalances();

          if (!cancelled) {
            setOnchain(balances);
          }
        } catch (error: unknown) {
          if (!cancelled) {
            setMessage(
              error instanceof Error
                ? error.message
                : 'Unable to read the wallet USDC balance.'
            );
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMessage(
            error instanceof Error
              ? error.message
              : 'Unable to load the conversion account.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [pendingStorageKey, primaryWallet?.address, user]);

  useEffect(() => {
    if (!user || !primaryWallet?.address || processing) {
      return;
    }

    let cancelled = false;
    const interval = window.setInterval(() => {
      void fetchApiConfig()
        .then((config) => {
          if (!cancelled) {
            setApiConfig(config);
          }
        })
        .catch(() => {
          // Keep current rate quote if background refresh fails.
        });
    }, 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [primaryWallet?.address, processing, user]);

  function persistPendingOperation(
    operation: PendingConversionOperation | null
  ): boolean {
    setPendingOperation(operation);

    try {
      if (operation) {
        window.localStorage.setItem(
          pendingStorageKey,
          JSON.stringify(operation)
        );
      } else {
        window.localStorage.removeItem(pendingStorageKey);
      }

      return true;
    } catch {
      return false;
    }
  }

  async function refreshBalances(): Promise<void> {
    if (!primaryWallet?.address) {
      throw new Error('Connect your Dynamic wallet to refresh balances.');
    }

    const synchronizedProfile =
      await synchronizeAuthenticatedAccount(primaryWallet.address);
    const balances = await fetchOnchainBalances();

    setProfile(synchronizedProfile);
    setOnchain(balances);
  }

  function addRecentConversion(conversion: ConversionRecord): void {
    setRecentConversions((current) =>
      [
        conversion,
        ...current.filter((item) => item.id !== conversion.id)
      ].slice(0, 5)
    );
  }

  const decimals =
    apiConfig?.token.decimals ?? INDORAXX_CONFIG.token.decimals;
  const scale = 10n ** BigInt(decimals);
  const rate = BigInt(
    pendingOperation?.rateSnapshot ??
    apiConfig?.conversion.idrPerUsdc ??
    INDORAXX_CONFIG.conversion.idrPerUsdc
  );

  const idrBalance = profile
    ? BigInt(Math.trunc(profile.idrAvailable))
    : 0n;
  const usdcBalance = onchain
    ? BigInt(onchain.usdcAtomic)
    : 0n;
  const transactions = recentConversions;
  const parsedAmount = direction === 'BUY'
    ? parseIdrInput(amount)
    : parseUsdcInput(amount, decimals);
  const receivedAmount =
    parsedAmount === null
      ? null
      : direction === 'BUY'
        ? (parsedAmount * scale) / rate
        : (parsedAmount * rate) / scale;
  const availableBalance =
    direction === 'BUY' ? idrBalance : usdcBalance;
  const availableText =
    direction === 'BUY'
      ? formatIdr(idrBalance)
      : formatUsdc(usdcBalance, decimals);
  const enoughBalance =
    parsedAmount !== null && parsedAmount <= availableBalance;
  const accountReady =
    Boolean(user && primaryWallet?.address && apiConfig && profile) &&
    !loading;
  const canSubmit =
    accountReady &&
    (direction === 'BUY' || onchain !== null) &&
    !processing &&
    (pendingOperation
      ? pendingOperation.direction === direction
      : parsedAmount !== null &&
        receivedAmount !== null &&
        receivedAmount > 0n &&
        enoughBalance);

  const isBuy = direction === 'BUY';

  function changeDirection(nextDirection: Direction): void {
    if (processing || pendingOperation) {
      return;
    }

    setDirection(nextDirection);
    setAmount('');
    setMessage('');
  }

  async function handleSubmit(): Promise<void> {
    if (!canSubmit || !primaryWallet || !apiConfig) {
      return;
    }

    setProcessing(true);
    setMessage('');
    setTransactionModal({ phase: 'loading' });
    let recoveryWarning = '';

    function savePendingOperation(
      operation: PendingConversionOperation | null
    ): void {
      if (!persistPendingOperation(operation)) {
        recoveryWarning =
          ' Pending conversion recovery could not be saved in this browser.';
      }
    }

    try {
      let operation = pendingOperation;

      if (!operation) {
        if (parsedAmount === null) {
          throw new Error('Enter a valid conversion amount.');
        }

        if (isBuy) {
          const currentProfile =
            await synchronizeAuthenticatedAccount(
              primaryWallet.address
            );
          setProfile(currentProfile);

          if (
            parsedAmount >
            BigInt(Math.trunc(currentProfile.idrAvailable))
          ) {
            throw new Error('Insufficient available IDR balance.');
          }

          operation = {
            direction: 'BUY',
            amount: parsedAmount.toString(),
            rateSnapshot:
              apiConfig.conversion.idrPerUsdc,
            snapshotAt:
              apiConfig.conversion.snapshotAt,
            idempotencyKey:
              `buy:${window.crypto.randomUUID()}`
          };
          savePendingOperation(operation);
        } else {
          const treasuryAddress =
            apiConfig.conversion.treasuryWalletAddress;

          if (!treasuryAddress) {
            throw new Error('Treasury wallet is not configured.');
          }

          const currentBalances = await fetchOnchainBalances();
          setOnchain(currentBalances);

          if (parsedAmount > BigInt(currentBalances.usdcAtomic)) {
            throw new Error('Insufficient available USDC balance.');
          }

          const transactionHash = await sendUsdc(
            primaryWallet,
            apiConfig.token.contractAddress,
            treasuryAddress,
            parsedAmount,
            apiConfig.network.chainId
          );

          if (
            typeof transactionHash !== 'string' ||
            !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)
          ) {
            throw new Error(
              'The wallet did not return a valid USDC transaction hash.'
            );
          }

          operation = {
            direction: 'SELL',
            amount: formatUsdcForWallet(
              parsedAmount,
              decimals
            ),
            rateSnapshot:
              apiConfig.conversion.idrPerUsdc,
            snapshotAt:
              apiConfig.conversion.snapshotAt,
            transactionHash
          };
          savePendingOperation(operation);
        }
      }

      if (!operation) {
        throw new Error('Conversion operation could not be initialized.');
      }

      let activeOperation: PendingConversionOperation = operation;
      let conversion: ConversionRecord;

      if (activeOperation.conversionId) {
        conversion = await fetchConversionStatus(
          activeOperation.conversionId
        );
      } else if (activeOperation.direction === 'BUY') {
        if (!activeOperation.idempotencyKey) {
          throw new Error('The pending buy is missing its idempotency key.');
        }

        conversion = await submitBuyConversion(
          activeOperation.amount,
          activeOperation.idempotencyKey,
          activeOperation.rateSnapshot,
          activeOperation.snapshotAt
        );
      } else {
        if (!activeOperation.transactionHash) {
          throw new Error('The pending sell is missing its transaction hash.');
        }

        conversion = await submitSellConversion(
          activeOperation.transactionHash,
          activeOperation.rateSnapshot,
          activeOperation.snapshotAt
        );
      }

      activeOperation = {
        ...activeOperation,
        conversionId: conversion.id
      };
      savePendingOperation(activeOperation);
      addRecentConversion(conversion);

      const finalConversion = await pollConversionUntilTerminal(
        conversion,
        fetchConversionStatus,
        (updatedConversion) => {
          activeOperation = {
            ...activeOperation,
            conversionId: updatedConversion.id
          };
          savePendingOperation(activeOperation);
          addRecentConversion(updatedConversion);
        }
      );

      if (
        finalConversion.status === 'COMPLETED' ||
        finalConversion.status === 'FAILED'
      ) {
        const cleared = persistPendingOperation(null);
        setAmount('');
        const finalMessage =
          finalConversion.status === 'COMPLETED'
            ? 'Conversion completed successfully.'
            : finalConversion.failureReason ?? 'Conversion failed.';

        showTransactionResult(
          finalConversion.status === 'COMPLETED'
            ? {
                phase: 'success',
              message: 'Transaksi berhasil.'
              }
            : {
                phase: 'failure',
              message: 'Transaksi gagal.'
              }
        );

        if (!cleared) {
          recoveryWarning =
            ' Pending conversion state could not be cleared from this browser.';
        }
        setMessage(`${finalMessage}${recoveryWarning}`);

        try {
          await refreshBalances();
        } catch (error: unknown) {
          const refreshError =
            error instanceof Error
              ? error.message
              : 'Balance refresh failed.';
          setMessage((current) => `${current} ${refreshError}`);
        }
      } else {
        setMessage(
          `Conversion ${finalConversion.id} is still ${finalConversion.status.toLowerCase()}. Check again shortly.${recoveryWarning}`
        );
      }
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Conversion could not be submitted.';
      setMessage(
        `${errorMessage}${recoveryWarning}`
      );
      showTransactionResult({
        phase: 'failure',
        message: 'Transaksi gagal.'
      });
    } finally {
      setProcessing(false);
    }
  }

  const receiveText =
    receivedAmount === null
      ? 'â€”'
      : isBuy
        ? formatUsdc(receivedAmount, decimals)
        : formatIdr(receivedAmount);

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Funds</h1>
        <p>Buy and sell USDC using your IDR account balance.</p>
      </div>

      <article className="conversion-panel">
        <dl className="funds-balances">
          <div>
            <dt>IDR balance</dt>
            <dd>{formatIdr(idrBalance)}</dd>
          </div>
          <div>
            <dt>USDC balance</dt>
            <dd>{formatUsdc(usdcBalance, decimals)}</dd>
          </div>
        </dl>

        <div className="segmented-control">
          <button
            type="button"
            className={isBuy ? 'segment segment-active' : 'segment'}
            disabled={processing || pendingOperation !== null}
            onClick={() => changeDirection('BUY')}
          >
            Buy USDC
          </button>
          <button
            type="button"
            className={!isBuy ? 'segment segment-active' : 'segment'}
            disabled={processing || pendingOperation !== null}
            onClick={() => changeDirection('SELL')}
          >
            Sell USDC
          </button>
        </div>

        <div className="conversion-direction">
          <strong>{isBuy ? 'IDR to USDC' : 'USDC to IDR'}</strong>
          <span>
            {isBuy
              ? 'Spend your IDR balance to receive USDC.'
              : 'Spend your USDC balance to receive IDR.'}
          </span>
        </div>

        <label className="field">
          <span>You pay</span>
          <div className="available-balance">
            <span>Available balance</span>
            <strong>{availableText}</strong>
          </div>
          <div className="amount-input">
            <input
              value={amount}
              inputMode="decimal"
              placeholder="0"
              disabled={processing || pendingOperation !== null}
              onChange={(event) => {
                setAmount(event.target.value);
                setMessage('');
              }}
            />
            <strong>{isBuy ? 'IDR' : 'USDC'}</strong>
          </div>
        </label>

        <dl className="quote-summary">
          <div>
            <dt>Rate</dt>
            <dd>
              1 USDC = {rate.toLocaleString('id-ID')} IDR
            </dd>
          </div>
          <div>
            <dt>Fee</dt>
            <dd>0 (%)</dd>
          </div>
          <div className="receive-row">
            <dt>You receive</dt>
            <dd>{receiveText}</dd>
          </div>
        </dl>

        {parsedAmount !== null &&
          !enoughBalance &&
          pendingOperation === null && (
          <div className="error-notice" role="alert">
            Insufficient {isBuy ? 'IDR' : 'USDC'} balance.
          </div>
          )}
        {amount !== '' && parsedAmount === null && (
          <p className="status-message">
            {isBuy
              ? 'Enter a whole-number IDR amount.'
              : 'Enter a USDC amount with up to 6 decimal places.'}
          </p>
        )}
        {parsedAmount !== null && receivedAmount === 0n && (
          <div className="error-notice" role="alert">
            The amount is below the minimum supported by the displayed rate.
          </div>
        )}
        {message && (
          <p className="status-message" role="status">
            {message}
          </p>
        )}

        <button
          type="button"
          className="primary-button"
          disabled={!canSubmit}
          onClick={handleSubmit}
        >
          {processing
            ? 'Processing...'
            : isBuy
              ? pendingOperation
                ? 'Check conversion'
                : 'Buy USDC'
              : pendingOperation
                ? 'Check conversion'
                : 'Sell USDC'}
        </button>

        {transactionModal && (
          <div
            className="transaction-modal-backdrop"
            role="dialog"
            aria-live="polite"
            aria-modal="true"
            aria-label="Conversion status"
          >
            <div className="transaction-modal">
                {transactionModal.phase === 'loading' && (
                  <>
                    <span className="transaction-spinner" aria-hidden="true" />
                    <strong>Memproses transaksi...</strong>
                    <span>Mohon tunggu.</span>
                  </>
                )}
                {transactionModal.phase !== 'loading' && (
                  <>
                    <span
                      className={
                        transactionModal.phase === 'success'
                          ? 'transaction-status transaction-status-success'
                          : 'transaction-status transaction-status-failure'
                      }
                      aria-hidden="true"
                    >
                      {transactionModal.phase === 'success' ? 'âœ“' : '!'}
                    </span>
                    <strong>
                      {transactionModal.phase === 'success'
                        ? 'Berhasil'
                        : 'Gagal'}
                    </strong>
                    <span>{transactionModal.message}</span>
                  </>
                )}
            </div>
          </div>
        )}

        {transactions.length > 0 && (
          <div className="mock-history">
            <h2>Recent trades</h2>
            {transactions.map((transaction) => (
              <div className="mock-transaction" key={transaction.id}>
                <div>
                  <strong>
                    {transaction.direction === 'IDR_TO_USDC'
                      ? 'Buy USDC'
                      : 'Sell USDC'}
                  </strong>
                  <span>
                    {transaction.status === 'COMPLETED'
                      ? new Date(transaction.completedAt ?? transaction.updatedAt)
                          .toLocaleTimeString()
                      : transaction.status}
                  </span>
                </div>
                <div>
                  <strong>
                    {transaction.direction === 'IDR_TO_USDC'
                      ? transaction.usdcAmountAtomic
                        ? formatUsdc(
                            BigInt(transaction.usdcAmountAtomic),
                            decimals
                          )
                        : 'Awaiting payout'
                      : transaction.idrAmount
                        ? formatIdr(BigInt(transaction.idrAmount))
                        : 'Awaiting confirmation'}
                  </strong>
                  <span>
                    Paid{' '}
                    {transaction.direction === 'IDR_TO_USDC'
                      ? transaction.idrAmount
                        ? formatIdr(BigInt(transaction.idrAmount))
                        : 'â€”'
                      : transaction.usdcAmountAtomic
                        ? formatUsdc(
                            BigInt(transaction.usdcAmountAtomic),
                            decimals
                          )
                        : 'â€”'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </article>
    </section>
  );
}
