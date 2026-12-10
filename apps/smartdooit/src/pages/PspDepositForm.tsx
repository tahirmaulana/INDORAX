import { getAuthToken, useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { useEffect, useState, type FormEvent } from 'react';
import {
  CryptoPayApiError,
  cryptoPayApi,
  type CryptoPayPspRecord
} from '../api/client';

function parseAmount(value: string): number | null {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    return null;
  }
  const amount = Number(normalized);
  return Number.isSafeInteger(amount) ? amount : null;
}

function isActive(deposit: CryptoPayPspRecord): boolean {
  return deposit.status === 'PENDING' || deposit.status === 'PROCESSING';
}

function statusLabel(status: CryptoPayPspRecord['status']): string {
  switch (status) {
    case 'PENDING':
      return 'Menunggu proses';
    case 'PROCESSING':
      return 'Diproses';
    case 'COMPLETED':
      return 'Berhasil';
    case 'FAILED':
      return 'Gagal';
  }
}

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

export function PspDepositForm({
  onBack,
  onSessionExpired
}: {
  onBack: () => void;
  onSessionExpired: () => void;
}) {
  const { user, primaryWallet } = useDynamicContext();
  const walletAddress = primaryWallet?.address ?? '';
  const [amount, setAmount] = useState('');
  const [pendingDeposits, setPendingDeposits] = useState<
    CryptoPayPspRecord[]
  >([]);
  const [deposit, setDeposit] = useState<CryptoPayPspRecord | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [recoveryComplete, setRecoveryComplete] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');

  async function loadPendingDeposits(
    token: string
  ): Promise<CryptoPayPspRecord[]> {
    const records = await cryptoPayApi.getPendingPspDeposits(token);
    setPendingDeposits(records);
    setDeposit((current) => {
      if (current && isActive(current)) {
        return records.find((item) => item.id === current.id) ??
          records[0] ??
          current;
      }
      return records[0] ?? current;
    });
    return records;
  }

  useEffect(() => {
    let cancelled = false;
    setPendingDeposits([]);
    setDeposit(null);
    setIdempotencyKey(null);

    async function initialize(): Promise<void> {
      if (!user || !primaryWallet) {
        setError('Hubungkan wallet Dynamic untuk deposit ke Indorax.');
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
        await cryptoPayApi.synchronizeAccount(token, primaryWallet.address);
        const records = await cryptoPayApi.getPendingPspDeposits(token);
        if (!cancelled) {
          setPendingDeposits(records);
          setDeposit(records[0] ?? null);
          setRecoveryComplete(true);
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

  const activeDeposit = pendingDeposits.find(isActive) ??
    (deposit && isActive(deposit) ? deposit : null);

  useEffect(() => {
    if (!activeDeposit) {
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    const sessionToken: string = token;
    let cancelled = false;
    let requestInFlight = false;
    const activeDepositId = activeDeposit.id;

    async function refreshStatus(): Promise<void> {
      if (cancelled || requestInFlight) {
        return;
      }
      requestInFlight = true;
      try {
        const current = await cryptoPayApi.getPspDepositStatus(
          sessionToken,
          activeDepositId
        );
        if (cancelled) {
          return;
        }
        setDeposit(current);
        if (!isActive(current)) {
          const records = await loadPendingDeposits(sessionToken);
          if (records.length === 0) {
            setDeposit(current);
          }
          setIdempotencyKey(null);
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

    const intervalId = window.setInterval(() => {
      void refreshStatus();
    }, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeDeposit?.id, onSessionExpired]);

  async function handleRefresh(): Promise<void> {
    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    setProcessing(true);
    setError('');
    try {
      const records = await loadPendingDeposits(token);
      setRecoveryComplete(true);
      const current = activeDeposit ?? deposit;
      if (current && isActive(current)) {
        const latest = await cryptoPayApi.getPspDepositStatus(
          token,
          current.id
        );
        setDeposit(latest);
      } else if (records.length === 0 && current) {
        setDeposit(current);
      }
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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      activeDeposit ||
      processing ||
      loading ||
      !recoveryComplete
    ) {
      return;
    }

    const parsedAmount = parseAmount(amount);
    if (parsedAmount === null) {
      setError('Masukkan nominal IDR dalam bilangan bulat yang valid.');
      return;
    }

    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    const requestKey =
      idempotencyKey ?? `cryptopay-deposit:${window.crypto.randomUUID()}`;
    setIdempotencyKey(requestKey);
    setProcessing(true);
    setError('');
    try {
      const result = await cryptoPayApi.submitPspDeposit(
        token,
        parsedAmount,
        requestKey
      );
      setDeposit(result);
      setAmount('');
      if (isActive(result)) {
        setPendingDeposits((current) => [
          result,
          ...current.filter((item) => item.id !== result.id)
        ]);
      } else {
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

  return (
    <div className="crypto-pay-card crypto-pay-sell-form">
      <div className="crypto-pay-card-heading">
        <span className="crypto-pay-step">PSP DEPOSIT</span>
        <h2>Deposit IDR ke Indorax</h2>
      </div>
      <p className="crypto-pay-note">
        Dana dikirim dari akun XoPay ke saldo IDR Indorax dengan email
        terverifikasi yang sama.
      </p>

      {error ? (
        <p className="crypto-pay-error" role="alert">{error}</p>
      ) : null}

      {loading ? (
        <p className="crypto-pay-note">Memeriksa status deposit...</p>
      ) : !recoveryComplete ? (
        <div>
          <p className="crypto-pay-note">
            Periksa status deposit sebelum membuat transaksi baru.
          </p>
          {user && primaryWallet ? (
            <button
              type="button"
              className="crypto-pay-secondary"
              onClick={() => void handleRefresh()}
              disabled={processing}
            >
              Coba periksa lagi
            </button>
          ) : null}
        </div>
      ) : activeDeposit ? (
        <div className="crypto-pay-card-heading" aria-live="polite">
          <strong>
            {formatIdr(activeDeposit.amount)} —{' '}
            {statusLabel(activeDeposit.status)}
          </strong>
          <p className="crypto-pay-note">
            Deposit yang masih diproses akan diperiksa kembali otomatis.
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
          {deposit ? (
            <p
              className={
                deposit.status === 'COMPLETED'
                  ? 'crypto-pay-success'
                  : 'crypto-pay-error'
              }
              role="status"
            >
              {formatIdr(deposit.amount)} — {statusLabel(deposit.status)}
              {deposit.failureReason ? `: ${deposit.failureReason}` : ''}
            </p>
          ) : null}
          <form
            className="crypto-pay-sell-form"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <label htmlFor="cryptopay-deposit-amount">
              Nominal deposit (IDR)
            </label>
            <input
              id="cryptopay-deposit-amount"
              inputMode="numeric"
              autoComplete="off"
              required
              value={amount}
              disabled={idempotencyKey !== null || processing}
              onChange={(event) =>
                setAmount(event.target.value.replace(/\D/g, ''))
              }
            />
            <button
              type="submit"
              className="crypto-pay-primary"
              disabled={
                processing ||
                loading ||
                !recoveryComplete ||
                !user ||
                !primaryWallet
              }
            >
              {processing
                ? 'Memproses...'
                : idempotencyKey
                  ? 'Ulangi permintaan dengan aman'
                  : 'Konfirmasi deposit'}
            </button>
          </form>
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
