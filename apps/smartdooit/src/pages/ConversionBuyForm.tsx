import { getAuthToken, useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { useEffect, useState, type FormEvent } from 'react';
import {
  CryptoPayApiError,
  cryptoPayApi,
  type CryptoPayConversionConfig,
  type CryptoPayConversionRecord,
  type CryptoPaySynchronizedAccount
} from '../api/client';
import {
  estimateBuy,
  isSafeBuyBalance,
  parseIdrAmount
} from './conversionBuyFlow';

function formatIdr(amount: bigint): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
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

function isActive(record: CryptoPayConversionRecord): boolean {
  return record.status === 'PENDING' || record.status === 'PROCESSING';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

export function ConversionBuyForm({
  onBack,
  onSessionExpired
}: {
  onBack: () => void;
  onSessionExpired: () => void;
}) {
  const { user, primaryWallet } = useDynamicContext();
  const walletAddress = primaryWallet?.address ?? '';
  const [config, setConfig] = useState<CryptoPayConversionConfig | null>(null);
  const [account, setAccount] =
    useState<CryptoPaySynchronizedAccount | null>(null);
  const [amount, setAmount] = useState('');
  const [conversion, setConversion] =
    useState<CryptoPayConversionRecord | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [recoveryComplete, setRecoveryComplete] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setConfig(null);
    setAccount(null);
    setConversion(null);
    setIdempotencyKey(null);
    setAmount('');

    async function initialize(): Promise<void> {
      if (!user || !primaryWallet) {
        setError('Hubungkan wallet Dynamic untuk membeli USDC.');
        setLoading(false);
        return;
      }

      const token = getAuthToken();
      if (!token) {
        setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
        setLoading(false);
        return;
      }

      setLoading(true);
      setRecoveryComplete(false);
      setError('');
      try {
        const [loadedConfig, loadedAccount, pendingConversions] =
          await Promise.all([
            cryptoPayApi.getConversionConfig(token),
            cryptoPayApi.synchronizeAccount(token, primaryWallet.address),
            cryptoPayApi.getPendingConversions(token)
          ]);
        if (cancelled) {
          return;
        }

        setConfig(loadedConfig);
        setAccount(loadedAccount);
        const pendingBuy = pendingConversions.find(
          (item) =>
            item.direction === 'IDR_TO_USDC' &&
            (item.status === 'PENDING' || item.status === 'PROCESSING')
        );
        setConversion(pendingBuy ?? null);
        setRecoveryComplete(true);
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
          setError(getErrorMessage(loadError));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void initialize();
    return () => {
      cancelled = true;
    };
  }, [onSessionExpired, user, walletAddress]);

  useEffect(() => {
    if (!conversion || !isActive(conversion)) {
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    const sessionToken: string = token;
    const conversionId = conversion.id;
    let cancelled = false;
    let requestInFlight = false;

    async function refreshStatus(): Promise<void> {
      if (cancelled || requestInFlight) {
        return;
      }
      requestInFlight = true;
      try {
        const current = await cryptoPayApi.getConversionStatus(
          sessionToken,
          conversionId
        );
        if (!cancelled) {
          setConversion(current);
        }
      } catch (statusError: unknown) {
        if (!cancelled) {
          if (
            statusError instanceof CryptoPayApiError &&
            statusError.status === 401 &&
            /xopay/i.test(statusError.message)
          ) {
            onSessionExpired();
            return;
          }
          setError(getErrorMessage(statusError));
        }
      } finally {
        requestInFlight = false;
      }
    }

    void refreshStatus();
    const intervalId = window.setInterval(() => {
      void refreshStatus();
    }, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [conversion?.id, conversion?.status, onSessionExpired]);

  const principalIdr = parseIdrAmount(amount);
  const estimate =
    principalIdr !== null && config !== null
      ? estimateBuy(principalIdr, config)
      : null;
  const availableBalance =
    account && isSafeBuyBalance(account)
      ? BigInt(account.idrAvailable)
      : null;
  const balanceExceeded =
    estimate !== null &&
    availableBalance !== null &&
    estimate.totalIdr > availableBalance;

  async function refreshConversion(token: string): Promise<void> {
    if (!conversion) {
      return;
    }
    const current = await cryptoPayApi.getConversionStatus(
      token,
      conversion.id
    );
    setConversion(current);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (processing || loading || !recoveryComplete) {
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
      if (conversion && isActive(conversion)) {
        await refreshConversion(token);
        return;
      }
      if (!config || !account || principalIdr === null || !estimate) {
        throw new Error('Masukkan nominal IDR yang valid untuk membeli USDC.');
      }
      if (availableBalance === null) {
        throw new Error(
          'Saldo IDR tidak dapat diverifikasi secara presisi. Hubungi dukungan.'
        );
      }
      if (balanceExceeded) {
        throw new Error('Saldo IDR tersedia tidak mencukupi.');
      }

      const currentConfig = await cryptoPayApi.getConversionConfig(token);
      if (
        currentConfig.conversion.idrPerUsdc !==
          config.conversion.idrPerUsdc ||
        currentConfig.conversion.buyTaxBps !==
          config.conversion.buyTaxBps ||
        currentConfig.conversion.snapshotAt !==
          config.conversion.snapshotAt
      ) {
        setConfig(currentConfig);
        throw new Error(
          'Kurs berubah. Periksa estimasi terbaru sebelum melanjutkan.'
        );
      }

      const currentAccount = await cryptoPayApi.synchronizeAccount(
        token,
        primaryWallet?.address ?? ''
      );
      setAccount(currentAccount);
      if (!isSafeBuyBalance(currentAccount)) {
        throw new Error(
          'Saldo IDR tidak dapat diverifikasi secara presisi. Hubungi dukungan.'
        );
      }
      if (estimate.totalIdr > BigInt(currentAccount.idrAvailable)) {
        throw new Error('Saldo IDR tersedia tidak mencukupi.');
      }

      const requestKey =
        idempotencyKey ?? `cryptopay-buy:${window.crypto.randomUUID()}`;
      setIdempotencyKey(requestKey);
      const result = await cryptoPayApi.buyUsdc(
        token,
        principalIdr.toString(),
        requestKey,
        currentConfig.conversion.idrPerUsdc,
        currentConfig.conversion.snapshotAt
      );
      setConversion(result);
      if (!isActive(result)) {
        setIdempotencyKey(null);
      }
    } catch (submitError: unknown) {
      if (
        submitError instanceof CryptoPayApiError &&
        submitError.status === 401 &&
        /xopay/i.test(submitError.message)
      ) {
        onSessionExpired();
        return;
      }
      if (
        submitError instanceof CryptoPayApiError &&
        submitError.status >= 400 &&
        submitError.status < 500
      ) {
        setIdempotencyKey(null);
      }
      setError(getErrorMessage(submitError));
    } finally {
      setProcessing(false);
    }
  }

  async function handleRefresh(): Promise<void> {
    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    setProcessing(true);
    setError('');
    try {
      await refreshConversion(token);
    } catch (refreshError: unknown) {
      if (
        refreshError instanceof CryptoPayApiError &&
        refreshError.status === 401 &&
        /xopay/i.test(refreshError.message)
      ) {
        onSessionExpired();
        return;
      }
      setError(getErrorMessage(refreshError));
    } finally {
      setProcessing(false);
    }
  }

  const activeConversion =
    conversion && isActive(conversion) ? conversion : null;
  const terminalConversion =
    conversion && !isActive(conversion) ? conversion : null;
  const canSubmit =
    !processing &&
    !loading &&
    recoveryComplete &&
    Boolean(config) &&
    principalIdr !== null &&
    estimate !== null &&
    availableBalance !== null &&
    !balanceExceeded;

  return (
    <div className="crypto-pay-card crypto-pay-sell-form">
      <div className="crypto-pay-card-heading">
        <span className="crypto-pay-step">CONVERSIONS BUY</span>
        <h2>Beli USDC</h2>
      </div>

      {error ? (
        <p className="crypto-pay-error" role="alert">{error}</p>
      ) : null}

      {loading ? (
        <p className="crypto-pay-note">Memeriksa saldo, kurs, dan transaksi...</p>
      ) : !recoveryComplete ? (
        <p className="crypto-pay-note">
          Status transaksi belum dapat dipulihkan. Coba muat ulang flow ini.
        </p>
      ) : activeConversion ? (
        <div className="crypto-pay-card-heading" aria-live="polite">
          <strong>
            Pembelian {activeConversion.idrAmount
              ? formatIdr(BigInt(activeConversion.idrAmount))
              : ''} — {statusLabel(activeConversion.status)}
          </strong>
          <p className="crypto-pay-note">
            Status pembelian diperiksa kembali otomatis.
          </p>
          <button
            type="button"
            className="crypto-pay-secondary"
            onClick={() => void handleRefresh()}
            disabled={processing}
          >
            Periksa status
          </button>
        </div>
      ) : (
        <>
          {terminalConversion ? (
            <div className="crypto-pay-receipt" aria-live="polite">
              <div className="crypto-pay-receipt-amount">
                <span>Status transaksi</span>
                <strong>{statusLabel(terminalConversion.status)}</strong>
              </div>
              <dl>
                <div>
                  <dt>Nominal IDR</dt>
                  <dd>
                    {terminalConversion.idrAmount
                      ? formatIdr(BigInt(terminalConversion.idrAmount))
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>USDC diterima</dt>
                  <dd>
                    {terminalConversion.usdcAmountAtomic && config
                      ? formatUsdc(
                          BigInt(terminalConversion.usdcAmountAtomic),
                          config.token.decimals
                        )
                      : 'Menunggu konfirmasi'}
                  </dd>
                </div>
                <div>
                  <dt>Pajak</dt>
                  <dd>
                    {formatIdr(BigInt(terminalConversion.taxAmountIdr))}
                  </dd>
                </div>
                <div>
                  <dt>Total IDR digunakan</dt>
                  <dd>
                    {terminalConversion.idrAmount
                      ? formatIdr(
                          BigInt(terminalConversion.idrAmount) +
                            BigInt(terminalConversion.taxAmountIdr)
                        )
                      : '—'}
                  </dd>
                </div>
                {terminalConversion.failureReason ? (
                  <div>
                    <dt>Keterangan</dt>
                    <dd>{terminalConversion.failureReason}</dd>
                  </div>
                ) : null}
              </dl>
              <button
                type="button"
                className="crypto-pay-primary"
                onClick={() => {
                  setConversion(null);
                  setAmount('');
                  setIdempotencyKey(null);
                }}
              >
                Beli USDC lagi
              </button>
            </div>
          ) : (
            <form
              className="crypto-pay-sell-form"
              onSubmit={(event) => void handleSubmit(event)}
            >
              <p className="crypto-pay-note">
                Saldo IDR tersedia:{' '}
                {availableBalance === null
                  ? 'Tidak dapat diverifikasi'
                  : formatIdr(availableBalance)}
              </p>
              <label htmlFor="cryptopay-buy-amount">
                Nominal pembelian (IDR)
              </label>
              <input
                id="cryptopay-buy-amount"
                inputMode="numeric"
                autoComplete="off"
                required
                value={amount}
                disabled={processing || idempotencyKey !== null}
                onChange={(event) =>
                  setAmount(event.target.value.replace(/\D/g, ''))
                }
              />
              {amount && principalIdr === null ? (
                <p className="crypto-pay-error" role="alert">
                  Masukkan nominal IDR sebagai bilangan bulat positif.
                </p>
              ) : null}
              {balanceExceeded ? (
                <p className="crypto-pay-error" role="alert">
                  Saldo IDR tidak mencukupi untuk nominal dan pajak.
                </p>
              ) : null}
              <div className="crypto-pay-fixed-amount">
                <span>Estimasi USDC diterima</span>
                <strong>
                  {estimate && config
                    ? formatUsdc(estimate.usdcAtomic, config.token.decimals)
                    : 'Masukkan nominal IDR'}
                </strong>
              </div>
              {estimate && config ? (
                <dl>
                  <div>
                    <dt>Nominal pembelian</dt>
                    <dd>{formatIdr(estimate.principalIdr)}</dd>
                  </div>
                  <div>
                    <dt>Estimasi pajak</dt>
                    <dd>{formatIdr(estimate.taxIdr)}</dd>
                  </div>
                  <div>
                    <dt>Total saldo IDR digunakan</dt>
                    <dd>{formatIdr(estimate.totalIdr)}</dd>
                  </div>
                </dl>
              ) : null}
              {config ? (
                <p className="crypto-pay-note">
                  Kurs 1 USDC ={' '}
                  {config.conversion.idrPerUsdc.toLocaleString('id-ID')} IDR
                  {' · pajak beli '}
                  {config.conversion.buyTaxBps / 100}%
                </p>
              ) : null}
              <button
                type="submit"
                className="crypto-pay-primary"
                disabled={!canSubmit}
              >
                {processing
                  ? 'Memproses...'
                  : idempotencyKey
                    ? 'Ulangi permintaan dengan aman'
                    : 'Konfirmasi Beli USDC'}
              </button>
            </form>
          )}
        </>
      )}

      <button
        type="button"
        className="crypto-pay-secondary"
        onClick={onBack}
        disabled={processing}
      >
        Kembali
      </button>
    </div>
  );
}
