import { getAuthToken, useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { encodeFunctionData, type Address } from 'viem';
import {
  CryptoPayApiError,
  cryptoPayApi,
  type CryptoPayConversionConfig,
  type CryptoPayConversionRecord,
  type CryptoPayOnchainBalances
} from '../api/client';
import {
  estimateNetIdrAtRate,
  getQrisConservativeRate
} from './qrisFlow';

const transferAbi = [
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

interface PendingSell {
  amount: string;
  transactionHash?: string;
  rateSnapshot: number;
  snapshotAt: string;
  conversionId?: string;
  expectedUsdcAmountAtomic?: string;
  sellIntentExpiresAt?: string;
}

export interface QrisSellOptions {
  paymentAmount: number;
  alreadySoldIdr: number;
  rateSnapshot: number;
  snapshotAt: string;
  initialAmount: string;
  idempotencyKey: string;
  submitted: boolean;
  autoSubmit: boolean;
  autoSubmitAttempt: number;
  onAmountChange: (amount: string) => void;
  onSubmitStarted: () => void;
  onSettled: (conversion: CryptoPayConversionRecord) => void;
  onError: (message: string) => void;
  canGoBack: boolean;
}

function parseUsdcAmount(value: string, decimals: number): bigint | null {
  const normalized = value.trim().replace(',', '.');
  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 18 ||
    !new RegExp(`^\\d+(?:\\.\\d{0,${decimals}})?$`).test(normalized)
  ) {
    return null;
  }

  const scale = 10n ** BigInt(decimals);
  const [whole, fraction = ''] = normalized.split('.');
  return (
    BigInt(whole) * scale +
    BigInt(fraction.padEnd(decimals, '0') || '0')
  );
}

function parseAtomicAmount(value: string): bigint | null {
  return /^\d+$/.test(value) ? BigInt(value) : null;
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

function formatUsdcInput(amountAtomic: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = (amountAtomic / scale).toString();
  const fraction = (amountAtomic % scale)
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

function formatIdr(amount: bigint): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function estimateNetIdr(
  amountAtomic: bigint,
  config: CryptoPayConversionConfig
): bigint | null {
  const { idrPerUsdc, sellTaxBps } = config.conversion;
  if (
    !Number.isSafeInteger(idrPerUsdc) ||
    idrPerUsdc <= 0 ||
    !Number.isSafeInteger(sellTaxBps) ||
    sellTaxBps < 0 ||
    sellTaxBps > 10_000
  ) {
    return null;
  }
  const gross =
    (amountAtomic * BigInt(idrPerUsdc)) /
    10n ** BigInt(config.token.decimals);
  const tax =
    (gross * BigInt(sellTaxBps)) / 10_000n;
  return gross - tax;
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
      'Wallet Dynamic yang terhubung tidak mendukung transaksi ERC-20.'
    );
  }

  const walletClient = await wallet.getWalletClient(String(chainId));
  return walletClient.sendTransaction({
    account: wallet.address as Address,
    to: tokenAddress as Address,
    data: encodeFunctionData({
      abi: transferAbi,
      functionName: 'transfer',
      args: [treasuryAddress as Address, amountAtomic]
    }),
    value: 0n
  });
}

function statusLabel(status: CryptoPayConversionRecord['status']): string {
  switch (status) {
    case 'COMPLETED':
      return 'Berhasil';
    case 'PROCESSING':
      return 'Diproses';
    case 'PENDING':
      return 'Menunggu konfirmasi';
    case 'FAILED':
      return 'Gagal';
  }
}

export function ConversionSellForm({
  onBack,
  onSessionExpired,
  qris
}: {
  onBack: () => void;
  onSessionExpired: () => void;
  qris?: QrisSellOptions;
}) {
  const { user, primaryWallet } = useDynamicContext();
  const walletAddress = primaryWallet?.address ?? '';
  const isAuthenticated = Boolean(user);
  const [config, setConfig] = useState<CryptoPayConversionConfig | null>(null);
  const [balances, setBalances] =
    useState<CryptoPayOnchainBalances | null>(null);
  const [amount, setAmount] = useState(qris?.initialAmount ?? '');
  const [pendingSell, setPendingSell] = useState<PendingSell | null>(null);
  const [conversion, setConversion] =
    useState<CryptoPayConversionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const autoSubmitStarted = useRef(false);
  const previousAutoSubmitAttempt = useRef(qris?.autoSubmitAttempt ?? 0);
  const notifiedConversionId = useRef<string | null>(null);
  const shouldRecoverQrisSell = useRef(qris?.submitted ?? false);

  useEffect(() => {
    let cancelled = false;
    setPendingSell(null);
    setConversion(null);

    async function loadSellData(): Promise<void> {
      if (!isAuthenticated || !primaryWallet) {
        const message = 'Hubungkan wallet Dynamic untuk menjual USDC.';
        setError(message);
        qris?.onError(message);
        setLoading(false);
        return;
      }

      const token = getAuthToken();
      if (!token) {
        const message = 'Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.';
        setError(message);
        qris?.onError(message);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError('');
      try {
        const [loadedConfig] = await Promise.all([
          cryptoPayApi.getConversionConfig(token),
          cryptoPayApi.synchronizeAccount(token, primaryWallet.address)
        ]);
        const [loadedBalances, pendingConversions] = await Promise.all([
          cryptoPayApi.getOnchainBalances(token),
          cryptoPayApi.getPendingConversions(token)
        ]);
        if (parseAtomicAmount(loadedBalances.usdcAtomic) === null) {
          throw new Error('API mengembalikan saldo USDC yang tidak valid.');
        }

        let pendingConversion = pendingConversions.find(
          (item) => item.direction === 'USDC_TO_IDR'
        );
        if (
          shouldRecoverQrisSell.current &&
          qris &&
          qris.initialAmount &&
          qris.idempotencyKey
        ) {
          const expectedAmount = parseUsdcAmount(
            qris.initialAmount,
            loadedConfig.token.decimals
          );
          if (expectedAmount === null || expectedAmount <= 0n) {
            throw new Error('Jumlah sell QRIS tersimpan tidak valid.');
          }
          shouldRecoverQrisSell.current = false;
          pendingConversion = await cryptoPayApi.createSellIntent(
            token,
            expectedAmount.toString(),
            qris.rateSnapshot,
            qris.snapshotAt,
            qris.idempotencyKey
          );
        }

        if (!cancelled) {
          setConfig(loadedConfig);
          setBalances(loadedBalances);
          if (pendingConversion) {
            const atomicAmount =
              pendingConversion.expectedUsdcAmountAtomic ??
              pendingConversion.usdcAmountAtomic ??
              undefined;
            const operation: PendingSell = {
              amount:
                atomicAmount && /^\d+$/.test(atomicAmount)
                  ? formatUsdcInput(
                      BigInt(atomicAmount),
                      loadedConfig.token.decimals
                    )
                  : '',
              rateSnapshot: Number(pendingConversion.rateSnapshot),
              snapshotAt:
                pendingConversion.rateSnapshotAt ??
                pendingConversion.createdAt,
              conversionId: pendingConversion.id,
              transactionHash:
                pendingConversion.sourceTransactionHash ?? undefined,
              expectedUsdcAmountAtomic:
                pendingConversion.expectedUsdcAmountAtomic ?? undefined,
              sellIntentExpiresAt:
                pendingConversion.sellIntentExpiresAt ?? undefined
            };
            if (
              pendingConversion.status === 'COMPLETED' ||
              pendingConversion.status === 'FAILED'
            ) {
              setConversion(pendingConversion);
            } else {
              setPendingSell(operation);
            }
            if (
              operation.transactionHash &&
              pendingConversion.status !== 'COMPLETED' &&
              pendingConversion.status !== 'FAILED'
            ) {
              void resumePendingOperation(token, operation);
            }
          }
        }
      } catch (loadError: unknown) {
        if (!cancelled) {
          if (
            loadError instanceof CryptoPayApiError &&
            loadError.status === 401 &&
            /xopay/i.test(loadError.message)
          ) {
            onSessionExpired();
            return;
          }
          setError(
            loadError instanceof Error
              ? loadError.message
              : 'Gagal menyiapkan transaksi jual.'
          );
          qris?.onError(
            loadError instanceof Error
              ? loadError.message
              : 'Gagal menyiapkan transaksi jual.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadSellData();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, onSessionExpired, walletAddress]);

  useEffect(() => {
    if (previousAutoSubmitAttempt.current !== qris?.autoSubmitAttempt) {
      previousAutoSubmitAttempt.current = qris?.autoSubmitAttempt ?? 0;
      autoSubmitStarted.current = false;
    }

    if (
      !qris?.autoSubmit ||
      loading ||
      processing ||
      autoSubmitStarted.current ||
      !formRef.current
    ) {
      return;
    }

    autoSubmitStarted.current = true;
    formRef.current.requestSubmit();
  }, [
    loading,
    processing,
    qris?.autoSubmit,
    qris?.autoSubmitAttempt
  ]);

  const amountAtomic =
    config === null ? null : parseUsdcAmount(amount, config.token.decimals);
  const balanceAtomic =
    balances === null ? null : parseAtomicAmount(balances.usdcAtomic);
  const amountExceedsBalance =
    amountAtomic !== null &&
    balanceAtomic !== null &&
    amountAtomic > balanceAtomic;
  const estimatedNetIdr =
    amountAtomic !== null && config !== null
      ? estimateNetIdr(amountAtomic, config)
      : null;
  const qrisRemainingIdr = qris
    ? Math.max(0, qris.paymentAmount - qris.alreadySoldIdr)
    : 0;
  const qrisRate = qris
    ? getQrisConservativeRate(qris.rateSnapshot)
    : null;
  const qrisEstimatedNetIdr =
    amountAtomic !== null &&
    config !== null &&
    qrisRate !== null
      ? estimateNetIdrAtRate(
          amountAtomic,
          qrisRate,
          config.conversion.sellTaxBps,
          config.token.decimals
        )
      : null;
  const qrisAmountInsufficient =
    qris !== undefined &&
    (qrisEstimatedNetIdr === null ||
      qrisEstimatedNetIdr < BigInt(qrisRemainingIdr));

  useEffect(() => {
    if (
      qris &&
      conversion &&
      (conversion.status === 'COMPLETED' ||
        conversion.status === 'FAILED') &&
      notifiedConversionId.current !== conversion.id
    ) {
      notifiedConversionId.current = conversion.id;
      qris.onSettled(conversion);
    }
  }, [conversion, qris]);

  async function submitAndPoll(
    token: string,
    operation: PendingSell
  ): Promise<void> {
    if (!operation.conversionId) {
      throw new Error('Sell intent tidak tersedia untuk diperiksa.');
    }

    let currentConversion = await cryptoPayApi.getConversionStatus(
      token,
      operation.conversionId
    );
    setConversion(currentConversion);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (
        currentConversion.status !== 'PENDING' &&
        currentConversion.status !== 'PROCESSING'
      ) {
        break;
      }

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 2_000);
      });
      currentConversion = await cryptoPayApi.getConversionStatus(
        token,
        currentConversion.id
      );
      setConversion(currentConversion);
    }

    if (
      currentConversion.status === 'COMPLETED' ||
      currentConversion.status === 'FAILED'
    ) {
      setPendingSell(null);
    }
  }

  async function sendPendingIntentAndPoll(
    token: string,
    operation: PendingSell
  ): Promise<void> {
    if (!config || !primaryWallet || !operation.conversionId) {
      throw new Error('Data sell intent belum lengkap.');
    }
    if (
      operation.sellIntentExpiresAt &&
      Date.now() >= Date.parse(operation.sellIntentExpiresAt)
    ) {
      throw new Error(
        'Sell intent sudah kedaluwarsa. Muat ulang status sebelum membuat transaksi baru.'
      );
    }

    const expectedAmount =
      operation.expectedUsdcAmountAtomic !== undefined
        ? BigInt(operation.expectedUsdcAmountAtomic)
        : parseUsdcAmount(operation.amount, config.token.decimals);
    if (expectedAmount === null || expectedAmount <= 0n) {
      throw new Error('Jumlah pada sell intent tidak valid.');
    }

    const currentBalances = await cryptoPayApi.getOnchainBalances(
      token,
      true
    );
    setBalances(currentBalances);
    const currentBalanceAtomic = parseAtomicAmount(
      currentBalances.usdcAtomic
    );
    if (currentBalanceAtomic === null) {
      throw new Error('API mengembalikan saldo USDC yang tidak valid.');
    }
    if (expectedAmount > currentBalanceAtomic) {
      throw new Error('Saldo USDC tidak mencukupi.');
    }

    const treasuryAddress =
      config.conversion.treasuryWalletAddress;
    if (!treasuryAddress) {
      throw new Error('Treasury wallet belum dikonfigurasi.');
    }

    const transactionHash = await sendUsdc(
      primaryWallet,
      config.token.contractAddress,
      treasuryAddress,
      expectedAmount,
      config.network.chainId
    );
    if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
      throw new Error('Wallet tidak mengembalikan hash transaksi yang valid.');
    }

    const operationWithHash = { ...operation, transactionHash };
    setPendingSell(operationWithHash);
    const linkedConversion =
      await cryptoPayApi.submitSellIntentTransaction(
        token,
        operation.conversionId,
        transactionHash
      );
    setConversion(linkedConversion);
    await submitAndPoll(token, operationWithHash);
  }

  async function resumePendingOperation(
    token: string,
    operation: PendingSell
  ): Promise<void> {
    setProcessing(true);
    setError('');
    try {
      if (operation.transactionHash) {
        await submitAndPoll(token, operation);
      } else {
        await sendPendingIntentAndPoll(token, operation);
      }
    } catch (resumeError: unknown) {
      if (
        resumeError instanceof CryptoPayApiError &&
        resumeError.status === 401 &&
        /xopay/i.test(resumeError.message)
      ) {
        onSessionExpired();
        return;
      }
      setError(
        resumeError instanceof Error
          ? resumeError.message
          : 'Status transaksi belum dapat diperiksa.'
      );
      qris?.onError(
        resumeError instanceof Error
          ? resumeError.message
          : 'Status transaksi belum dapat diperiksa.'
      );
    } finally {
      setProcessing(false);
    }
  }

  async function handleResumePending(): Promise<void> {
    if (!pendingSell || processing) {
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    await resumePendingOperation(token, pendingSell);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (processing || loading || !primaryWallet) {
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    setProcessing(true);
    setError('');
    try {
      if (pendingSell) {
        if (pendingSell.transactionHash) {
          await submitAndPoll(token, pendingSell);
        } else {
          await sendPendingIntentAndPoll(token, pendingSell);
        }
        return;
      }
      if (
        !config ||
        !balances ||
        !config.conversion.treasuryWalletAddress ||
        amountAtomic === null ||
        amountAtomic <= 0n
      ) {
        throw new Error('Masukkan jumlah USDC yang valid.');
      }
      if (amountExceedsBalance) {
        throw new Error('Saldo USDC tidak mencukupi.');
      }

      const currentConfig = await cryptoPayApi.getConversionConfig(token);
      if (
        currentConfig.conversion.idrPerUsdc !==
          config.conversion.idrPerUsdc ||
        currentConfig.conversion.snapshotAt !==
          config.conversion.snapshotAt
      ) {
        setConfig(currentConfig);
        throw new Error(
          'Kurs berubah. Periksa estimasi terbaru sebelum melanjutkan.'
        );
      }

      const currentBalances = await cryptoPayApi.getOnchainBalances(
        token,
        true
      );
      setBalances(currentBalances);
      const currentBalanceAtomic = parseAtomicAmount(
        currentBalances.usdcAtomic
      );
      if (currentBalanceAtomic === null) {
        throw new Error('API mengembalikan saldo USDC yang tidak valid.');
      }
      if (amountAtomic > currentBalanceAtomic) {
        throw new Error('Saldo USDC tidak mencukupi.');
      }

      qris?.onSubmitStarted();
      const sellIntent = await cryptoPayApi.createSellIntent(
        token,
        amountAtomic.toString(),
        qris?.rateSnapshot ?? currentConfig.conversion.idrPerUsdc,
        qris?.snapshotAt ?? currentConfig.conversion.snapshotAt,
        qris?.idempotencyKey ??
          `cryptopay-sell:${window.crypto.randomUUID()}`
      );

      const operation: PendingSell = {
        amount,
        rateSnapshot: currentConfig.conversion.idrPerUsdc,
        snapshotAt: currentConfig.conversion.snapshotAt,
        conversionId: sellIntent.id,
        expectedUsdcAmountAtomic:
          sellIntent.expectedUsdcAmountAtomic ?? amountAtomic.toString(),
        sellIntentExpiresAt:
          sellIntent.sellIntentExpiresAt ?? undefined
      };
      setPendingSell(operation);
      setConversion(null);
      await sendPendingIntentAndPoll(token, operation);
    } catch (submitError: unknown) {
      if (
        submitError instanceof CryptoPayApiError &&
        submitError.status === 401 &&
        /xopay/i.test(submitError.message)
      ) {
        onSessionExpired();
        return;
      }
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'Transaksi jual gagal diproses.'
      );
      qris?.onError(
        submitError instanceof Error
          ? submitError.message
          : 'Transaksi jual gagal diproses.'
      );
    } finally {
      setProcessing(false);
    }
  }

  const terminal =
    conversion?.status === 'COMPLETED' || conversion?.status === 'FAILED';

  return (
    <div className="crypto-pay-card crypto-pay-confirmation">
      <div className="crypto-pay-card-heading">
        <span className="crypto-pay-step">CONVERSIONS SELL</span>
        <h2>Jual USDC</h2>
      </div>
      {loading ? (
        <p className="crypto-pay-note">Memuat saldo dan kurs USDC...</p>
      ) : conversion ? (
        <>
          {error ? (
            <p className="crypto-pay-error" role="alert">{error}</p>
          ) : null}
          <div className="crypto-pay-receipt">
            <div className="crypto-pay-receipt-amount">
              <span>Status transaksi</span>
              <strong>{statusLabel(conversion.status)}</strong>
            </div>
            <dl>
              <div>
                <dt>Jumlah USDC</dt>
                <dd>
                  {conversion.usdcAmountAtomic && config
                    ? formatUsdc(
                        BigInt(conversion.usdcAmountAtomic),
                        config.token.decimals
                      )
                    : amount}
                </dd>
              </div>
              <div>
                <dt>IDR diterima</dt>
                <dd>
                  {conversion.idrAmount !== null
                    ? formatIdr(
                        BigInt(conversion.idrAmount) -
                        BigInt(conversion.taxAmountIdr)
                      )
                    : 'Menunggu konfirmasi'}
                </dd>
              </div>
              {conversion.failureReason ? (
                <div>
                  <dt>Keterangan</dt>
                  <dd>{conversion.failureReason}</dd>
                </div>
              ) : null}
            </dl>
          </div>
          {terminal ? (
            <button
              type="button"
              className="crypto-pay-primary"
              onClick={() => {
                setConversion(null);
                setAmount('');
              }}
            >
              Jual USDC lagi
            </button>
          ) : (
            <button
              type="button"
              className="crypto-pay-primary"
              disabled={processing}
              onClick={() => void handleResumePending()}
            >
              {processing ? 'Memeriksa status...' : 'Periksa status'}
            </button>
          )}
        </>
      ) : (
        <>
          {error ? (
            <p className="crypto-pay-error" role="alert">{error}</p>
          ) : null}
          <form
            ref={formRef}
            className="crypto-pay-sell-form"
            onSubmit={handleSubmit}
          >
            <p className="crypto-pay-note">
              Wallet: {primaryWallet?.address ?? 'Belum terhubung'}
            </p>
            <p className="crypto-pay-note">
              Saldo tersedia:{' '}
              {balances && config
                ? balanceAtomic === null
                  ? 'Saldo tidak valid'
                  : formatUsdc(balanceAtomic, config.token.decimals)
                : '—'}
            </p>
            {pendingSell ? (
              <p className="crypto-pay-note" role="status">
                Transaksi jual {pendingSell.amount} USDC masih diproses.
                Nominal baru bisa dimasukkan setelah status transaksi selesai.
              </p>
            ) : null}
            <label htmlFor="cryptopay-sell-amount">Jumlah USDC</label>
            <input
              id="cryptopay-sell-amount"
              inputMode="decimal"
              placeholder="Contoh: 10"
              value={amount}
              disabled={processing || Boolean(pendingSell)}
              onChange={(event) => {
                setAmount(event.target.value);
                qris?.onAmountChange(event.target.value);
                setError('');
              }}
            />
            {amount !== '' && amountAtomic === null ? (
              <p className="crypto-pay-error" role="alert">
                Masukkan jumlah USDC dengan maksimal{' '}
                {config?.token.decimals ?? 6} angka desimal.
              </p>
            ) : null}
            {amountExceedsBalance ? (
              <p className="crypto-pay-error" role="alert">
                Jumlah melebihi saldo USDC yang tersedia.
              </p>
            ) : null}
            <div className="crypto-pay-fixed-amount">
              <span>Estimasi diterima</span>
              <strong>
                {estimatedNetIdr !== null
                  ? formatIdr(estimatedNetIdr)
                  : 'Masukkan jumlah USDC'}
              </strong>
            </div>
            {config ? (
              <p className="crypto-pay-note">
                {qris && qrisRate !== null
                  ? `Kurs konservatif QRIS 1 USDC ≈ Rp ${qrisRate.toLocaleString('id-ID')} · slippage 1% · pajak jual ${config.conversion.sellTaxBps / 100}%`
                  : `Kurs 1 USDC = ${config.conversion.idrPerUsdc.toLocaleString('id-ID')} IDR · pajak jual ${config.conversion.sellTaxBps / 100}%`}
              </p>
            ) : null}
            {qris ? (
              <p
                className={
                  qrisAmountInsufficient
                    ? 'crypto-pay-error'
                    : 'crypto-pay-note'
                }
                role={qrisAmountInsufficient ? 'alert' : 'status'}
              >
                {qrisEstimatedNetIdr !== null
                  ? `Estimasi net konservatif ${formatIdr(qrisEstimatedNetIdr)} dari kebutuhan ${formatIdr(BigInt(qrisRemainingIdr))}.`
                  : `Nominal sell harus menutup sisa QR ${formatIdr(BigInt(qrisRemainingIdr))}.`}
              </p>
            ) : null}
            <button
              type="submit"
              className="crypto-pay-primary"
              disabled={
                processing ||
                loading ||
                !config ||
                !balances ||
                (
                  !pendingSell &&
                  (
                    balanceAtomic === null ||
                    amountAtomic === null ||
                    amountAtomic <= 0n ||
                    amountExceedsBalance ||
                    estimatedNetIdr === null ||
                    qrisAmountInsufficient ||
                    !config.conversion.treasuryWalletAddress
                  )
                )
              }
            >
              {processing
                ? 'Menunggu transaksi...'
                : pendingSell
                  ? pendingSell.transactionHash
                    ? 'Periksa status transaksi'
                    : 'Lanjutkan transfer USDC'
                  : 'Konfirmasi Jual USDC'}
            </button>
          </form>
        </>
      )}
      <button
        type="button"
        className="crypto-pay-secondary"
        onClick={onBack}
        disabled={
          (processing && !pendingSell) ||
          (qris !== undefined && !qris.canGoBack)
        }
      >
        {processing && pendingSell
          ? 'Kembali (transaksi tetap berjalan)'
          : 'Kembali'}
      </button>
    </div>
  );
}
