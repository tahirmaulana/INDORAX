import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  encodeFunctionData,
  type Address,
} from 'viem';
import {
  ApiError,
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
  DEFAULT_QUOTE_LOCK_SECONDS,
  getQuoteLockRemainingSeconds,
  parsePendingConversionOperation,
  pollConversionUntilTerminal,
  type PendingConversionOperation
} from './conversionFlow';
import {
  estimateBuyBreakdown,
  estimateSellBreakdown,
  formatTaxRatePercent,
  getHistoryIdrBreakdown,
  maxBuyPrincipalForBalance
} from './historyFormat';
import idrLogoUrl from '../../assets/images/idr.png';
import usdcLogoUrl from '../../assets/images/usdc.png';

type Direction = 'BUY' | 'SELL';
type StepNumber = 1 | 2 | 3;
type TransactionModalState =
  | { phase: 'loading' }
  | { phase: 'success'; message: string }
  | { phase: 'failure'; message: string };

interface StepResult {
  success: boolean;
  title: string;
  detail: string;
}

interface LockedQuote {
  rateSnapshot: number;
  snapshotAt: string;
  expiresAtMs: number;
}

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
  const cleaned = value.trim();
  if (!/^\d+$/.test(cleaned)) {
    return null;
  }

  const amount = BigInt(cleaned);
  return amount > 0n ? amount : null;
}

function parseUsdcInput(
  value: string,
  decimals: number
): bigint | null {
  const normalized = value.trim().replace(',', '.');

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

function StepperBar({ step }: { step: StepNumber }) {
  return (
    <div className="indodax-stepper" aria-label="Tahapan transaksi">
      <div className={`indodax-step ${step === 1 ? 'indodax-step-active' : ''}`}>
        <span>Step 1: Input</span>
      </div>
      <div className={`indodax-step ${step === 2 ? 'indodax-step-active' : ''}`}>
        <span>Step 2: Konfirmasi</span>
      </div>
      <div className={`indodax-step ${step === 3 ? 'indodax-step-active' : ''}`}>
        <span>Step 3: Hasil</span>
      </div>
    </div>
  );
}

export function FundsPage() {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const [buyAmount, setBuyAmount] = useState('');
  const [sellAmount, setSellAmount] = useState('');
  const [buyStep, setBuyStep] = useState<StepNumber>(1);
  const [sellStep, setSellStep] = useState<StepNumber>(1);
  const [buyResult, setBuyResult] = useState<StepResult | null>(null);
  const [sellResult, setSellResult] = useState<StepResult | null>(null);
  const [buyNotice, setBuyNotice] = useState('');
  const [sellNotice, setSellNotice] = useState('');
  const [buyLockedQuote, setBuyLockedQuote] = useState<LockedQuote | null>(null);
  const [sellLockedQuote, setSellLockedQuote] = useState<LockedQuote | null>(null);
  const [refreshingQuoteDirection, setRefreshingQuoteDirection] =
    useState<Direction | null>(null);
  const [quoteNowMs, setQuoteNowMs] = useState(() => Date.now());

  const pendingStorageKey = `indorax:pending-conversion:v1:${
    walletAddress?.toLowerCase() ?? 'guest'
  }`;
  const [apiConfig, setApiConfig] = useState<ApiConfig | null>(null);
  const [profile, setProfile] = useState<SynchronizedProfile | null>(null);
  const [onchain, setOnchain] = useState<OnchainBalances | null>(null);
  const [loading, setLoading] = useState(true);
  const [processingDirection, setProcessingDirection] =
    useState<Direction | null>(null);
  const [globalError, setGlobalError] = useState('');
  const [pendingOperation, setPendingOperation] =
    useState<PendingConversionOperation | null>(null);
  const [recentConversions, setRecentConversions] =
    useState<ConversionRecord[]>([]);
  const [transactionModal, setTransactionModal] =
    useState<TransactionModalState | null>(null);
  const transactionModalTimer = useRef<number | null>(null);
  const loadedWalletRef = useRef<string | null>(null);

  const processing = processingDirection !== null;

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
    setProcessingDirection(null);

    try {
      const saved = window.localStorage.getItem(pendingStorageKey);

      if (saved !== null) {
        pending = parsePendingConversionOperation(saved);

        if (pending) {
          if (pending.direction === 'BUY') {
            setBuyAmount(pending.amount);
            setBuyStep(2);
          } else {
            setSellAmount(pending.amount);
            setSellStep(2);
          }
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
    setGlobalError(loadError);

    if (!isAuthenticated || !walletAddress) {
      loadedWalletRef.current = null;
      setProfile(null);
      setOnchain(null);
      setLoading(false);
      setGlobalError('Connect your Dynamic wallet to convert funds.');
      return () => {
        cancelled = true;
      };
    }

    if (loadedWalletRef.current !== walletAddress) {
      setProfile(null);
      setOnchain(null);
      setLoading(true);
    }

    void fetchApiConfig()
      .then((config) => {
        if (!cancelled) {
          setApiConfig(config);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setGlobalError(
            error instanceof Error
              ? error.message
              : 'Unable to load API configuration.'
          );
        }
      });

    void synchronizeAuthenticatedAccount(walletAddress)
      .then(async (synchronizedProfile) => {
        if (cancelled) {
          return;
        }

        loadedWalletRef.current = walletAddress;
        setProfile(synchronizedProfile);

        try {
          const balances = await fetchOnchainBalances();

          if (!cancelled) {
            setOnchain(balances);
          }
        } catch (error: unknown) {
          if (!cancelled) {
            setGlobalError(
              error instanceof Error
                ? error.message
                : 'Unable to read the wallet USDC balance.'
            );
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setGlobalError(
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
  }, [isAuthenticated, pendingStorageKey, walletAddress]);

  useEffect(() => {
    if (buyLockedQuote === null && sellLockedQuote === null) {
      return;
    }

    setQuoteNowMs(Date.now());
    const timer = window.setInterval(() => {
      setQuoteNowMs(Date.now());
    }, 1_000);

    return () => {
      window.clearInterval(timer);
    };
  }, [buyLockedQuote, sellLockedQuote]);

  useEffect(() => {
    if (!isAuthenticated || !walletAddress || processing) {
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
  }, [isAuthenticated, processing, walletAddress]);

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
    const balances = await fetchOnchainBalances(true);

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
  const quoteLockSeconds =
    apiConfig?.conversion.quoteLockSeconds ?? DEFAULT_QUOTE_LOCK_SECONDS;
  const liveRate = BigInt(
    apiConfig?.conversion.idrPerUsdc ??
    INDORAXX_CONFIG.conversion.idrPerUsdc
  );
  const buyRate = BigInt(
    pendingOperation?.direction === 'BUY'
      ? pendingOperation.rateSnapshot
      : buyStep === 2 && buyLockedQuote !== null
        ? buyLockedQuote.rateSnapshot
        : apiConfig?.conversion.idrPerUsdc ??
          INDORAXX_CONFIG.conversion.idrPerUsdc
  );
  const sellRate = BigInt(
    pendingOperation?.direction === 'SELL'
      ? pendingOperation.rateSnapshot
      : sellStep === 2 && sellLockedQuote !== null
        ? sellLockedQuote.rateSnapshot
        : apiConfig?.conversion.idrPerUsdc ??
          INDORAXX_CONFIG.conversion.idrPerUsdc
  );

  const buyLockRemainingSeconds =
    buyLockedQuote === null
      ? 0
      : getQuoteLockRemainingSeconds(buyLockedQuote.expiresAtMs, quoteNowMs);
  const buyLockExpired =
    buyStep === 2 &&
    pendingOperation?.direction !== 'BUY' &&
    buyLockedQuote !== null &&
    buyLockRemainingSeconds === 0;
  const buyMarketRateChanged =
    buyStep === 2 &&
    pendingOperation?.direction !== 'BUY' &&
    buyLockedQuote !== null &&
    apiConfig !== null &&
    apiConfig.conversion.idrPerUsdc !== buyLockedQuote.rateSnapshot;

  const sellLockRemainingSeconds =
    sellLockedQuote === null
      ? 0
      : getQuoteLockRemainingSeconds(sellLockedQuote.expiresAtMs, quoteNowMs);
  const sellLockExpired =
    sellStep === 2 &&
    pendingOperation?.direction !== 'SELL' &&
    sellLockedQuote !== null &&
    sellLockRemainingSeconds === 0;
  const sellMarketRateChanged =
    sellStep === 2 &&
    pendingOperation?.direction !== 'SELL' &&
    sellLockedQuote !== null &&
    apiConfig !== null &&
    apiConfig.conversion.idrPerUsdc !== sellLockedQuote.rateSnapshot;

  const idrBalance = profile
    ? BigInt(Math.trunc(profile.idrAvailable))
    : 0n;
  const usdcBalance = onchain
    ? BigInt(onchain.usdcAtomic)
    : 0n;

  const buyTaxBps = apiConfig?.conversion.buyTaxBps ?? 0;
  const sellTaxBps = apiConfig?.conversion.sellTaxBps ?? 0;

  const parsedBuyAmount = parseIdrInput(buyAmount);
  const buyBreakdown =
    parsedBuyAmount === null
      ? null
      : estimateBuyBreakdown(parsedBuyAmount, buyTaxBps);
  const buyReceiveAmount =
    parsedBuyAmount === null ? null : (parsedBuyAmount * scale) / buyRate;
  const buyEnoughBalance =
    buyBreakdown !== null && buyBreakdown.totalIdr <= idrBalance;

  const parsedSellAmount = parseUsdcInput(sellAmount, decimals);
  const sellGrossIdr =
    parsedSellAmount === null ? null : (parsedSellAmount * sellRate) / scale;
  const sellBreakdown =
    sellGrossIdr === null
      ? null
      : estimateSellBreakdown(sellGrossIdr, sellTaxBps);
  const sellReceiveAmount = sellBreakdown?.netIdr ?? null;
  const sellEnoughBalance =
    parsedSellAmount !== null && parsedSellAmount <= usdcBalance;

  const accountReady =
    Boolean(user && primaryWallet?.address && apiConfig && profile) &&
    !loading;

  function createLockedQuote(config: ApiConfig): LockedQuote {
    const lockSeconds =
      config.conversion.quoteLockSeconds ?? DEFAULT_QUOTE_LOCK_SECONDS;
    return {
      rateSnapshot: config.conversion.idrPerUsdc,
      snapshotAt: config.conversion.snapshotAt,
      expiresAtMs: Date.now() + lockSeconds * 1_000
    };
  }

  // Always lock a freshly fetched snapshot: the API's lock window starts when
  // a snapshot is superseded, so a cached one would expire before the countdown.
  async function handleRefreshLockedQuote(direction: Direction): Promise<boolean> {
    if (processing || refreshingQuoteDirection !== null) {
      return false;
    }

    const setNotice = direction === 'BUY' ? setBuyNotice : setSellNotice;
    const setLockedQuote =
      direction === 'BUY' ? setBuyLockedQuote : setSellLockedQuote;

    setRefreshingQuoteDirection(direction);
    setNotice('');

    try {
      const freshConfig = await fetchApiConfig(true);
      setApiConfig(freshConfig);
      setLockedQuote(createLockedQuote(freshConfig));
      setQuoteNowMs(Date.now());
      return true;
    } catch (error: unknown) {
      setNotice(
        error instanceof Error
          ? error.message
          : 'Gagal memperbarui kurs terbaru.'
      );
      return false;
    } finally {
      setRefreshingQuoteDirection(null);
    }
  }

  function handleContinueBuy(): void {
    setBuyNotice('');
    if (pendingOperation?.direction === 'BUY') {
      setBuyStep(2);
      return;
    }
    if (!apiConfig) {
      setBuyNotice('Kurs belum tersedia. Silakan coba beberapa saat lagi.');
      return;
    }
    if (parsedBuyAmount === null) {
      setBuyNotice('Masukkan jumlah Rupiah dalam angka bulat yang valid.');
      return;
    }
    if (!buyEnoughBalance) {
      setBuyNotice('Saldo Rupiah tidak mencukupi.');
      return;
    }
    if (buyReceiveAmount === null || buyReceiveAmount <= 0n) {
      setBuyNotice('Jumlah terlalu kecil untuk rate saat ini.');
      return;
    }
    void handleRefreshLockedQuote('BUY').then((locked) => {
      if (locked) {
        setBuyStep(2);
      }
    });
  }

  function handleContinueSell(): void {
    setSellNotice('');
    if (pendingOperation?.direction === 'SELL') {
      setSellStep(2);
      return;
    }
    if (!apiConfig) {
      setSellNotice('Kurs belum tersedia. Silakan coba beberapa saat lagi.');
      return;
    }
    if (parsedSellAmount === null) {
      setSellNotice('Masukkan jumlah USDC yang valid (maksimal 6 desimal).');
      return;
    }
    if (!sellEnoughBalance) {
      setSellNotice('Saldo USDC tidak mencukupi.');
      return;
    }
    if (sellReceiveAmount === null || sellReceiveAmount <= 0n) {
      setSellNotice('Jumlah terlalu kecil untuk rate saat ini.');
      return;
    }
    void handleRefreshLockedQuote('SELL').then((locked) => {
      if (locked) {
        setSellStep(2);
      }
    });
  }

  async function executeConversion(direction: Direction): Promise<void> {
    const isBuy = direction === 'BUY';
    const parsedAmount = isBuy ? parsedBuyAmount : parsedSellAmount;
    const setNotice = isBuy ? setBuyNotice : setSellNotice;
    const setStep = isBuy ? setBuyStep : setSellStep;
    const setResult = isBuy ? setBuyResult : setSellResult;
    const lockedQuote = isBuy ? buyLockedQuote : sellLockedQuote;
    const setLockedQuote = isBuy ? setBuyLockedQuote : setSellLockedQuote;

    if (!accountReady || !primaryWallet || !apiConfig || processing) {
      setNotice('Akun atau koneksi API belum siap. Silakan coba beberapa saat lagi.');
      return;
    }

    if (!isBuy && onchain === null) {
      setNotice('Saldo USDC on-chain belum tersedia.');
      return;
    }

    const existingPending =
      pendingOperation?.direction === direction ? pendingOperation : null;

    if (
      !existingPending &&
      lockedQuote !== null &&
      getQuoteLockRemainingSeconds(lockedQuote.expiresAtMs, Date.now()) === 0
    ) {
      setNotice('Kunci kurs sudah habis. Klik Perbarui Kurs untuk melanjutkan.');
      return;
    }

    setProcessingDirection(direction);
    setNotice('');
    setTransactionModal({ phase: 'loading' });
    let recoveryWarning = '';
    let submittedOperation: PendingConversionOperation | null = null;

    function savePendingOperation(
      operation: PendingConversionOperation | null
    ): void {
      if (!persistPendingOperation(operation)) {
        recoveryWarning =
          ' Pending conversion recovery could not be saved in this browser.';
      }
    }

    try {
      let operation =
        pendingOperation?.direction === direction ? pendingOperation : null;

      if (!operation) {
        if (parsedAmount === null) {
          throw new Error('Masukkan nominal konversi yang valid.');
        }

        if (isBuy) {
          const currentProfile =
            await synchronizeAuthenticatedAccount(
              primaryWallet.address
            );
          setProfile(currentProfile);

          const buyRequiredIdr = estimateBuyBreakdown(
            parsedAmount,
            apiConfig.conversion.buyTaxBps ?? 0
          ).totalIdr;

          if (
            buyRequiredIdr >
            BigInt(Math.trunc(currentProfile.idrAvailable))
          ) {
            throw new Error('Saldo IDR tersedia tidak mencukupi.');
          }

          operation = {
            direction: 'BUY',
            amount: parsedAmount.toString(),
            rateSnapshot:
              lockedQuote?.rateSnapshot ?? apiConfig.conversion.idrPerUsdc,
            snapshotAt:
              lockedQuote?.snapshotAt ?? apiConfig.conversion.snapshotAt,
            idempotencyKey: `buy:${window.crypto.randomUUID()}`
          };
          savePendingOperation(operation);
        } else {
          const treasuryAddress =
            apiConfig.conversion.treasuryWalletAddress;

          if (!treasuryAddress) {
            throw new Error('Treasury wallet belum dikonfigurasi.');
          }

          const currentBalances = await fetchOnchainBalances(true);
          setOnchain(currentBalances);

          if (parsedAmount > BigInt(currentBalances.usdcAtomic)) {
            throw new Error('Saldo USDC tersedia tidak mencukupi.');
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
              'Wallet tidak mengembalikan hash transaksi USDC yang valid.'
            );
          }

          operation = {
            direction: 'SELL',
            amount: formatUsdcForWallet(parsedAmount, decimals),
            rateSnapshot:
              lockedQuote?.rateSnapshot ?? apiConfig.conversion.idrPerUsdc,
            snapshotAt:
              lockedQuote?.snapshotAt ?? apiConfig.conversion.snapshotAt,
            transactionHash
          };
          savePendingOperation(operation);
        }
      }

      if (!operation) {
        throw new Error('Operasi konversi tidak dapat diinisialisasi.');
      }

      let activeOperation: PendingConversionOperation = operation;
      submittedOperation = activeOperation;
      let conversion: ConversionRecord;

      if (activeOperation.conversionId) {
        conversion = await fetchConversionStatus(
          activeOperation.conversionId
        );
      } else if (activeOperation.direction === 'BUY') {
        if (!activeOperation.idempotencyKey) {
          throw new Error('Pending buy kehilangan idempotency key.');
        }

        conversion = await submitBuyConversion(
          activeOperation.amount,
          activeOperation.idempotencyKey,
          activeOperation.rateSnapshot,
          activeOperation.snapshotAt
        );
      } else {
        if (!activeOperation.transactionHash) {
          throw new Error('Pending sell kehilangan transaction hash.');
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
        if (isBuy) {
          setBuyAmount('');
        } else {
          setSellAmount('');
        }

        const isSuccess = finalConversion.status === 'COMPLETED';
        const finalMessage = isSuccess
          ? isBuy
            ? 'Pembelian USDC berhasil diproses.'
            : 'Penjualan USDC berhasil diproses.'
          : finalConversion.failureReason ?? 'Konversi gagal diproses.';

        showTransactionResult(
          isSuccess
            ? { phase: 'success', message: 'Transaksi berhasil.' }
            : { phase: 'failure', message: 'Transaksi gagal.' }
        );

        if (!cleared) {
          recoveryWarning =
            ' State konversi lokal gagal dibersihkan.';
        }

        setResult({
          success: isSuccess,
          title: isSuccess ? 'Transaksi Berhasil' : 'Transaksi Gagal',
          detail: `${finalMessage}${recoveryWarning}`
        });
        setLockedQuote(null);
        setStep(3);

        try {
          await refreshBalances();
        } catch (error: unknown) {
          const refreshError =
            error instanceof Error
              ? error.message
              : 'Gagal menyegarkan saldo.';
          setNotice(refreshError);
        }
      } else {
        setResult({
          success: true,
          title: 'Transaksi Sedang Diproses',
          detail: `Konversi ${finalConversion.id} masih berstatus ${finalConversion.status.toLowerCase()}. Periksa kembali sebentar lagi.${recoveryWarning}`
        });
        setStep(3);
      }
    } catch (error: unknown) {
      let errorMessage =
        error instanceof Error
          ? error.message
          : 'Konversi gagal dikirim.';

      if (
        error instanceof ApiError &&
        error.code === 'QUOTE_REJECTED' &&
        submittedOperation !== null &&
        !submittedOperation.conversionId
      ) {
        if (isBuy) {
          // The API refuses a stale quote before reserving any IDR, and a buy it
          // already accepted is found by its idempotency key first, so this
          // pending buy never moved money: drop it so the user is not stuck.
          persistPendingOperation(null);
          setLockedQuote(null);
          errorMessage =
            'Kurs sudah kedaluwarsa sehingga transaksi tidak diproses. Silakan ulangi dengan kurs terbaru.';
        } else {
          // USDC is already on-chain: keep the pending sell so it can be retried.
          errorMessage =
            `USDC sudah terkirim (tx ${submittedOperation.transactionHash ?? '-'}), tetapi kurs tidak dapat diverifikasi server. Simpan hash ini dan hubungi admin.`;
        }
      }

      setNotice(`${errorMessage}${recoveryWarning}`);
      setResult({
        success: false,
        title: 'Transaksi Gagal',
        detail: `${errorMessage}${recoveryWarning}`
      });
      setStep(3);
      showTransactionResult({
        phase: 'failure',
        message: 'Transaksi gagal.'
      });
    } finally {
      setProcessingDirection(null);
    }
  }

  return (
    <section className="instant-page">
      {/* Top Hero Balance Cards */}
      <div className="hero-balance-grid">
        <article className="hero-balance-card hero-card-usdc">
          <div className="hero-card-top">
            <div className="hero-card-icon">
              <img src={usdcLogoUrl} alt="USDC" className="hero-card-icon-img" />
            </div>
            <div className="hero-card-info">
              <span className="hero-card-label">SALDO USDC</span>
              <strong className="hero-card-value">
                {formatUsdc(usdcBalance, decimals)}
              </strong>
            </div>
          </div>
          <div className="hero-card-divider" />
          <div className="hero-card-actions">
            <Link to="/wallet" className="hero-card-btn">
              Terima / Kirim USDC
            </Link>
          </div>
        </article>

        <article className="hero-balance-card hero-card-idr">
          <div className="hero-card-top">
            <div className="hero-card-icon">
              <img src={idrLogoUrl} alt="IDR" className="hero-card-icon-img" />
            </div>
            <div className="hero-card-info">
              <span className="hero-card-label">SALDO RUPIAH</span>
              <strong className="hero-card-value">
                {formatIdr(idrBalance)}
              </strong>
            </div>
          </div>
          <div className="hero-card-divider" />
          <div className="hero-card-actions">
            <Link to="/wallet" className="hero-card-btn">
              Setor / Tarik Rupiah
            </Link>
          </div>
        </article>
      </div>

      {/* Info Notice Banner */}
      <div className="instant-info-banner">
        Anda sedang berada di halaman Beli / Jual USDC Mode Cepat. Untuk detail aset dan alamat wallet silakan buka{' '}
        <Link to="/wallet" className="instant-info-link">
          Wallet
        </Link>{' '}
        atau lihat{' '}
        <Link to="/history" className="instant-info-link">
          Riwayat Pembayaran
        </Link>
        .
      </div>

      {globalError && (
        <div className="error-notice" role="alert">
          {globalError}
        </div>
      )}

      {/* Side-by-side BELI & JUAL Cards */}
      <div className="instant-trade-grid">
        {/* LEFT: BELI USDC */}
        <div className="trade-column">
          <div className="trade-heading">
            <div className="trade-title-row">
              <img src={usdcLogoUrl} alt="" aria-hidden="true" className="trade-coin-img" />
              <h2>BELI USDC</h2>
            </div>
            <p>Gunakan isian di bawah untuk membeli USDC secara instan.</p>
          </div>

          <article className="trade-card">
            <StepperBar step={buyStep} />

            <div className="trade-card-body">
              {buyStep === 1 && (
                <>
                  <div className="trade-form-row">
                    <span className="trade-form-label">Saldo Rupiah:</span>
                    <div className="trade-form-value">
                      <span className="trade-balance-num">
                        {idrBalance.toLocaleString('id-ID')}
                      </span>{' '}
                      <span className="trade-balance-action">
                        [ <Link to="/wallet">lihat saldo di Wallet</Link> ]
                      </span>
                    </div>
                  </div>

                  <div className="trade-form-row trade-form-row-input">
                    <label htmlFor="buy-idr-input" className="trade-form-label">
                      Jumlah Rupiah:
                    </label>
                    <div className="trade-input-group">
                      <input
                        id="buy-idr-input"
                        type="text"
                        inputMode="numeric"
                        placeholder="Jumlah Rupiah"
                        value={buyAmount}
                        disabled={processing || pendingOperation?.direction === 'BUY'}
                        onChange={(event) => {
                          setBuyAmount(event.target.value);
                          setBuyNotice('');
                        }}
                      />
                      <button
                        type="button"
                        className="trade-input-addon"
                        title="Gunakan seluruh saldo Rupiah"
                        disabled={processing || idrBalance <= 0n}
                        onClick={() => {
                          setBuyAmount(
                            maxBuyPrincipalForBalance(
                              idrBalance,
                              buyTaxBps
                            ).toString()
                          );
                          setBuyNotice('');
                        }}
                      >
                        ◀
                      </button>
                    </div>
                  </div>

                  <div className="trade-form-row">
                    <span className="trade-form-label">Harga 1 USDC:</span>
                    <div className="trade-form-value trade-rate-desc">
                      Harga akan dikalkulasi sesuai rate saat order dipasang (1 USDC ={' '}
                      <strong>{liveRate.toLocaleString('id-ID')} IDR</strong>, biaya 0%). Klik
                      &quot;Lanjutkan&quot; untuk mendapatkan konfirmasi estimasi.
                      {buyBreakdown !== null &&
                        buyReceiveAmount !== null &&
                        buyReceiveAmount > 0n && (
                          <div className="trade-estimate-pill">
                            <div className="trade-estimate-breakdown">
                              <div className="trade-estimate-row">
                                <span>Pokok</span>
                                <strong>
                                  {formatIdr(buyBreakdown.principalIdr)}
                                </strong>
                              </div>
                              {buyTaxBps > 0 && (
                                <div className="trade-estimate-row">
                                  <span>
                                    Estimasi PPN (
                                    {formatTaxRatePercent(buyTaxBps)})
                                  </span>
                                  <strong>
                                    {buyBreakdown.taxAmountIdr > 0n
                                      ? `+${formatIdr(buyBreakdown.taxAmountIdr)}`
                                      : formatIdr(0n)}
                                  </strong>
                                </div>
                              )}
                              <div className="trade-estimate-row">
                                <span>Estimasi total dibayar</span>
                                <strong>
                                  {formatIdr(buyBreakdown.totalIdr)}
                                </strong>
                              </div>
                              <div className="trade-estimate-row">
                                <span>Estimasi terima</span>
                                <strong>
                                  {formatUsdc(buyReceiveAmount, decimals)}
                                </strong>
                              </div>
                            </div>
                            <div className="trade-estimate-note">
                              Estimasi saja; nilai akhir ditetapkan saat
                              settlement.
                            </div>
                          </div>
                        )}
                    </div>
                  </div>

                  {buyAmount !== '' && parsedBuyAmount === null && (
                    <div className="trade-inline-error" role="alert">
                      Masukkan angka bulat untuk nominal Rupiah.
                    </div>
                  )}
                  {parsedBuyAmount !== null && !buyEnoughBalance && (
                    <div className="trade-inline-error" role="alert">
                      Saldo Rupiah tidak mencukupi.
                    </div>
                  )}
                  {buyNotice && (
                    <div className="trade-inline-error" role="alert">
                      {buyNotice}
                    </div>
                  )}
                </>
              )}

              {buyStep === 2 && (
                <div className="trade-confirm-box">
                  {pendingOperation?.direction !== 'BUY' &&
                    buyLockedQuote !== null && (
                      <div
                        className={
                          buyLockExpired
                            ? 'trade-lock-banner trade-lock-banner-expired'
                            : 'trade-lock-banner'
                        }
                        role="status"
                      >
                        <div>
                          {buyLockExpired
                            ? `Kunci kurs ${quoteLockSeconds} detik sudah habis. Perbarui kurs untuk melanjutkan.`
                            : `Kurs terkunci selama ${buyLockRemainingSeconds} detik`}
                        </div>
                        {!buyLockExpired && buyMarketRateChanged && apiConfig && (
                          <div className="trade-lock-market-note">
                            Kurs pasar terbaru: 1 USDC ={' '}
                            {apiConfig.conversion.idrPerUsdc.toLocaleString('id-ID')}{' '}
                            IDR (transaksi tetap memakai kurs terkunci).
                          </div>
                        )}
                      </div>
                    )}
                  <div className="trade-confirm-row">
                    <span>Pokok Rupiah</span>
                    <strong>
                      {buyBreakdown !== null
                        ? formatIdr(buyBreakdown.principalIdr)
                        : '—'}
                    </strong>
                  </div>
                  <div className="trade-confirm-row">
                    <span>Rate</span>
                    <strong>1 USDC = {buyRate.toLocaleString('id-ID')} IDR</strong>
                  </div>
                  <div className="trade-confirm-row">
                    <span>Biaya Transaksi</span>
                    <strong>0%</strong>
                  </div>
                  {buyTaxBps > 0 && (
                    <div className="trade-confirm-row">
                      <span>
                        Estimasi PPN ({formatTaxRatePercent(buyTaxBps)})
                      </span>
                      <strong>
                        {buyBreakdown !== null
                          ? buyBreakdown.taxAmountIdr > 0n
                            ? `+${formatIdr(buyBreakdown.taxAmountIdr)}`
                            : formatIdr(0n)
                          : '—'}
                      </strong>
                    </div>
                  )}
                  <div className="trade-confirm-row">
                    <span>Estimasi Total Dibayar</span>
                    <strong>
                      {buyBreakdown !== null
                        ? formatIdr(buyBreakdown.totalIdr)
                        : '—'}
                    </strong>
                  </div>
                  <div className="trade-confirm-row trade-confirm-highlight">
                    <span>Estimasi Diterima</span>
                    <strong>
                      {buyReceiveAmount !== null
                        ? formatUsdc(buyReceiveAmount, decimals)
                        : '—'}
                    </strong>
                  </div>
                  <div className="trade-estimate-note">
                    Estimasi saja; pajak dan jumlah akhir ditetapkan saat
                    settlement.
                  </div>
                  {buyNotice && (
                    <div className="trade-inline-error" role="alert">
                      {buyNotice}
                    </div>
                  )}
                </div>
              )}

              {buyStep === 3 && buyResult && (
                <div className="trade-result-box">
                  <span
                    className={`trade-result-badge ${
                      buyResult.success
                        ? 'trade-result-badge-success'
                        : 'trade-result-badge-error'
                    }`}
                  >
                    {buyResult.success ? '✓' : '!'}
                  </span>
                  <strong>{buyResult.title}</strong>
                  <p>{buyResult.detail}</p>
                </div>
              )}
            </div>

            <div className="trade-card-footer">
              {buyStep === 1 && (
                <button
                  type="button"
                  className="indodax-btn-primary"
                  disabled={processing || refreshingQuoteDirection !== null}
                  onClick={handleContinueBuy}
                >
                  {pendingOperation?.direction === 'BUY'
                    ? 'Cek Konversi'
                    : refreshingQuoteDirection === 'BUY'
                      ? 'Memuat kurs...'
                      : 'Lanjutkan'}
                </button>
              )}

              {buyStep === 2 && (
                <>
                  <button
                    type="button"
                    className="indodax-btn-secondary"
                    disabled={processing}
                    onClick={() => {
                      setBuyStep(1);
                      setBuyLockedQuote(null);
                      setBuyNotice('');
                    }}
                  >
                    Kembali
                  </button>
                  {buyLockExpired ? (
                    <button
                      type="button"
                      className="indodax-btn-primary"
                      disabled={
                        processing || refreshingQuoteDirection !== null
                      }
                      onClick={() => void handleRefreshLockedQuote('BUY')}
                    >
                      {refreshingQuoteDirection === 'BUY'
                        ? 'Memperbarui...'
                        : 'Perbarui Kurs'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="indodax-btn-primary"
                      disabled={!accountReady || processing}
                      onClick={() => void executeConversion('BUY')}
                    >
                      {processingDirection === 'BUY'
                        ? 'Memproses...'
                        : 'Konfirmasi Beli'}
                    </button>
                  )}
                </>
              )}

              {buyStep === 3 && (
                <button
                  type="button"
                  className="indodax-btn-primary"
                  onClick={() => {
                    setBuyStep(1);
                    setBuyResult(null);
                    setBuyNotice('');
                  }}
                >
                  Transaksi Baru
                </button>
              )}
            </div>
          </article>
        </div>

        {/* RIGHT: JUAL USDC */}
        <div className="trade-column">
          <div className="trade-heading">
            <div className="trade-title-row">
              <img src={usdcLogoUrl} alt="" aria-hidden="true" className="trade-coin-img" />
              <h2>JUAL USDC</h2>
            </div>
            <p>Gunakan isian di bawah untuk menjual USDC secara instan.</p>
          </div>

          <article className="trade-card">
            <StepperBar step={sellStep} />

            <div className="trade-card-body">
              {sellStep === 1 && (
                <>
                  <div className="trade-form-row">
                    <span className="trade-form-label">Saldo USDC:</span>
                    <div className="trade-form-value">
                      <span className="trade-balance-num">
                        {formatUsdc(usdcBalance, decimals).replace(' USDC', '')}
                      </span>{' '}
                      <span className="trade-balance-action">
                        [ <Link to="/wallet">lihat saldo di Wallet</Link> ]
                      </span>
                    </div>
                  </div>

                  <div className="trade-form-row trade-form-row-input">
                    <label htmlFor="sell-usdc-input" className="trade-form-label">
                      Jumlah USDC:
                    </label>
                    <div className="trade-input-group">
                      <input
                        id="sell-usdc-input"
                        type="text"
                        inputMode="decimal"
                        placeholder="Jumlah USDC"
                        value={sellAmount}
                        disabled={processing || pendingOperation?.direction === 'SELL'}
                        onChange={(event) => {
                          setSellAmount(event.target.value);
                          setSellNotice('');
                        }}
                      />
                      <button
                        type="button"
                        className="trade-input-addon"
                        title="Gunakan seluruh saldo USDC"
                        disabled={processing || usdcBalance <= 0n}
                        onClick={() => {
                          setSellAmount(formatUsdcForWallet(usdcBalance, decimals));
                          setSellNotice('');
                        }}
                      >
                        ◀
                      </button>
                    </div>
                  </div>

                  <div className="trade-form-row">
                    <span className="trade-form-label">Harga 1 USDC:</span>
                    <div className="trade-form-value trade-rate-desc">
                      Harga akan dikalkulasi sesuai rate saat order dipasang (1 USDC ={' '}
                      <strong>{liveRate.toLocaleString('id-ID')} IDR</strong>, biaya 0%). Klik
                      &quot;Lanjutkan&quot; untuk mendapatkan konfirmasi estimasi.
                      {sellBreakdown !== null && sellBreakdown.grossIdr > 0n && (
                        <div className="trade-estimate-pill">
                          <div className="trade-estimate-breakdown">
                            <div className="trade-estimate-row">
                              <span>Estimasi bruto</span>
                              <strong>
                                {formatIdr(sellBreakdown.grossIdr)}
                              </strong>
                            </div>
                            {sellTaxBps > 0 && (
                              <div className="trade-estimate-row">
                                <span>
                                  Estimasi PPh 22 (
                                  {formatTaxRatePercent(sellTaxBps)})
                                </span>
                                <strong>
                                  {sellBreakdown.taxAmountIdr > 0n
                                    ? `-${formatIdr(sellBreakdown.taxAmountIdr)}`
                                    : formatIdr(0n)}
                                </strong>
                              </div>
                            )}
                            <div className="trade-estimate-row">
                              <span>Estimasi terima neto</span>
                              <strong>{formatIdr(sellBreakdown.netIdr)}</strong>
                            </div>
                          </div>
                          <div className="trade-estimate-note">
                            Estimasi saja; nilai akhir ditetapkan saat
                            settlement.
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {sellAmount !== '' && parsedSellAmount === null && (
                    <div className="trade-inline-error" role="alert">
                      Masukkan jumlah USDC dengan maksimal 6 angka desimal.
                    </div>
                  )}
                  {parsedSellAmount !== null && !sellEnoughBalance && (
                    <div className="trade-inline-error" role="alert">
                      Saldo USDC tidak mencukupi.
                    </div>
                  )}
                  {sellNotice && (
                    <div className="trade-inline-error" role="alert">
                      {sellNotice}
                    </div>
                  )}
                </>
              )}

              {sellStep === 2 && (
                <div className="trade-confirm-box">
                  {pendingOperation?.direction !== 'SELL' &&
                    sellLockedQuote !== null && (
                      <div
                        className={
                          sellLockExpired
                            ? 'trade-lock-banner trade-lock-banner-expired'
                            : 'trade-lock-banner'
                        }
                        role="status"
                      >
                        <div>
                          {sellLockExpired
                            ? `Kunci kurs ${quoteLockSeconds} detik sudah habis. Perbarui kurs untuk melanjutkan.`
                            : `Kurs terkunci selama ${sellLockRemainingSeconds} detik`}
                        </div>
                        {!sellLockExpired &&
                          sellMarketRateChanged &&
                          apiConfig && (
                            <div className="trade-lock-market-note">
                              Kurs pasar terbaru: 1 USDC ={' '}
                              {apiConfig.conversion.idrPerUsdc.toLocaleString(
                                'id-ID'
                              )}{' '}
                              IDR (transaksi tetap memakai kurs terkunci).
                            </div>
                          )}
                      </div>
                    )}
                  <div className="trade-confirm-row">
                    <span>Jumlah USDC</span>
                    <strong>
                      {parsedSellAmount !== null
                        ? formatUsdc(parsedSellAmount, decimals)
                        : '—'}
                    </strong>
                  </div>
                  <div className="trade-confirm-row">
                    <span>Rate</span>
                    <strong>1 USDC = {sellRate.toLocaleString('id-ID')} IDR</strong>
                  </div>
                  <div className="trade-confirm-row">
                    <span>Biaya Transaksi</span>
                    <strong>0%</strong>
                  </div>
                  <div className="trade-confirm-row">
                    <span>Estimasi Nilai Bruto</span>
                    <strong>
                      {sellBreakdown !== null
                        ? formatIdr(sellBreakdown.grossIdr)
                        : '—'}
                    </strong>
                  </div>
                  {sellTaxBps > 0 && (
                    <div className="trade-confirm-row">
                      <span>
                        Estimasi PPh 22 ({formatTaxRatePercent(sellTaxBps)})
                      </span>
                      <strong>
                        {sellBreakdown !== null
                          ? sellBreakdown.taxAmountIdr > 0n
                            ? `-${formatIdr(sellBreakdown.taxAmountIdr)}`
                            : formatIdr(0n)
                          : '—'}
                      </strong>
                    </div>
                  )}
                  <div className="trade-confirm-row trade-confirm-highlight">
                    <span>Estimasi Diterima (Neto)</span>
                    <strong>
                      {sellBreakdown !== null
                        ? formatIdr(sellBreakdown.netIdr)
                        : '—'}
                    </strong>
                  </div>
                  <div className="trade-estimate-note">
                    Estimasi saja; pajak dan jumlah akhir ditetapkan saat
                    settlement.
                  </div>
                  {sellNotice && (
                    <div className="trade-inline-error" role="alert">
                      {sellNotice}
                    </div>
                  )}
                </div>
              )}

              {sellStep === 3 && sellResult && (
                <div className="trade-result-box">
                  <span
                    className={`trade-result-badge ${
                      sellResult.success
                        ? 'trade-result-badge-success'
                        : 'trade-result-badge-error'
                    }`}
                  >
                    {sellResult.success ? '✓' : '!'}
                  </span>
                  <strong>{sellResult.title}</strong>
                  <p>{sellResult.detail}</p>
                </div>
              )}
            </div>

            <div className="trade-card-footer">
              {sellStep === 1 && (
                <button
                  type="button"
                  className="indodax-btn-primary"
                  disabled={processing || refreshingQuoteDirection !== null}
                  onClick={handleContinueSell}
                >
                  {pendingOperation?.direction === 'SELL'
                    ? 'Cek Konversi'
                    : refreshingQuoteDirection === 'SELL'
                      ? 'Memuat kurs...'
                      : 'Lanjutkan'}
                </button>
              )}

              {sellStep === 2 && (
                <>
                  <button
                    type="button"
                    className="indodax-btn-secondary"
                    disabled={processing}
                    onClick={() => {
                      setSellStep(1);
                      setSellLockedQuote(null);
                      setSellNotice('');
                    }}
                  >
                    Kembali
                  </button>
                  {sellLockExpired ? (
                    <button
                      type="button"
                      className="indodax-btn-primary"
                      disabled={
                        processing || refreshingQuoteDirection !== null
                      }
                      onClick={() => void handleRefreshLockedQuote('SELL')}
                    >
                      {refreshingQuoteDirection === 'SELL'
                        ? 'Memperbarui...'
                        : 'Perbarui Kurs'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="indodax-btn-primary"
                      disabled={!accountReady || onchain === null || processing}
                      onClick={() => void executeConversion('SELL')}
                    >
                      {processingDirection === 'SELL'
                        ? 'Memproses...'
                        : 'Konfirmasi Jual'}
                    </button>
                  )}
                </>
              )}

              {sellStep === 3 && (
                <button
                  type="button"
                  className="indodax-btn-primary"
                  onClick={() => {
                    setSellStep(1);
                    setSellResult(null);
                    setSellNotice('');
                  }}
                >
                  Transaksi Baru
                </button>
              )}
            </div>
          </article>
        </div>
      </div>

      {/* Recent Trades */}
      {recentConversions.length > 0 && (
        <article className="recent-trades-card">
          <div className="recent-trades-header">
            <h3>Riwayat Transaksi Terakhir</h3>
            <Link to="/history" className="instant-info-link">
              Lihat semua
            </Link>
          </div>
          <div className="recent-trades-list">
            {recentConversions.map((transaction) => {
              const idrBreakdown = getHistoryIdrBreakdown(transaction);

              return (
                <div className="mock-transaction" key={transaction.id}>
                  <div>
                    <strong>
                      {transaction.direction === 'IDR_TO_USDC'
                        ? 'Beli USDC'
                        : 'Jual USDC'}
                    </strong>
                    <span>
                      {transaction.status === 'COMPLETED'
                        ? new Date(
                            transaction.completedAt ?? transaction.updatedAt
                          ).toLocaleTimeString()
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
                          : 'Menunggu payout'
                        : idrBreakdown
                          ? formatIdr(idrBreakdown.netIdr)
                          : 'Menunggu konfirmasi'}
                    </strong>
                    <span>
                      Bayar{' '}
                      {transaction.direction === 'IDR_TO_USDC'
                        ? idrBreakdown
                          ? formatIdr(idrBreakdown.netIdr)
                          : '—'
                        : transaction.usdcAmountAtomic
                          ? formatUsdc(
                              BigInt(transaction.usdcAmountAtomic),
                              decimals
                            )
                          : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      )}

      {/* Transaction Progress Modal */}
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
                  {transactionModal.phase === 'success' ? '✓' : '!'}
                </span>
                <strong>
                  {transactionModal.phase === 'success' ? 'Berhasil' : 'Gagal'}
                </strong>
                <span>{transactionModal.message}</span>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
