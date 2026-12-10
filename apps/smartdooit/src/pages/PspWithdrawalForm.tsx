import { getAuthToken, useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CryptoPayApiError,
  cryptoPayApi,
  type CryptoPayPspRecord
} from '../api/client';
import {
  getPspWithdrawalStatusLabel,
  isPspWithdrawalActive,
  parsePspWithdrawalAmount
} from './pspWithdrawalFlow';

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

export interface QrisWithdrawalOptions {
  amount: number;
  idempotencyKey: string;
  submitted: boolean;
  autoSubmit: boolean;
  autoSubmitAttempt: number;
  canGoBack: boolean;
  onSubmitStarted: () => void;
  onCompleted: (withdrawal: CryptoPayPspRecord) => void;
  onError: (message: string) => void;
}

export function PspWithdrawalForm({
  onBack,
  onSessionExpired,
  qris
}: {
  onBack: () => void;
  onSessionExpired: () => void;
  qris?: QrisWithdrawalOptions;
}) {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? '';
  const [amount, setAmount] = useState(
    qris ? String(qris.amount) : ''
  );
  const [pendingWithdrawals, setPendingWithdrawals] = useState<
    CryptoPayPspRecord[]
  >([]);
  const [withdrawal, setWithdrawal] =
    useState<CryptoPayPspRecord | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingRecoveryComplete, setPendingRecoveryComplete] =
    useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const autoSubmitStarted = useRef(false);
  const previousAutoSubmitAttempt = useRef(qris?.autoSubmitAttempt ?? 0);
  const shouldRecoverQrisWithdrawal = useRef(qris?.submitted ?? false);
  const notifiedWithdrawalId = useRef<string | null>(null);

  async function loadPendingWithdrawals(
    token: string
  ): Promise<CryptoPayPspRecord[]> {
    const records = await cryptoPayApi.getPendingPspWithdrawals(token);
    setPendingWithdrawals(records);
    setWithdrawal((current) => {
      if (current && isPspWithdrawalActive(current)) {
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

    async function initialize(): Promise<void> {
      if (!isAuthenticated || !primaryWallet) {
        const message = 'Hubungkan wallet Dynamic untuk menarik saldo IDR Indorax.';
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
        await cryptoPayApi.synchronizeAccount(token, primaryWallet.address);
        const records = await cryptoPayApi.getPendingPspWithdrawals(token);
        if (!cancelled) {
          setPendingWithdrawals(records);
          setWithdrawal(records[0] ?? null);
          setPendingRecoveryComplete(true);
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
          qris?.onError(getErrorMessage(loadError));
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
  }, [isAuthenticated, onSessionExpired, walletAddress]);

  const activeWithdrawal = pendingWithdrawals.find(
    isPspWithdrawalActive
  ) ?? (withdrawal && isPspWithdrawalActive(withdrawal)
    ? withdrawal
    : null);

  useEffect(() => {
    const retryRequested =
      previousAutoSubmitAttempt.current !== qris?.autoSubmitAttempt;
    if (retryRequested) {
      previousAutoSubmitAttempt.current = qris?.autoSubmitAttempt ?? 0;
      autoSubmitStarted.current = false;
    }

    if (
      !qris?.autoSubmit ||
      (qris.submitted && !retryRequested) ||
      loading ||
      !pendingRecoveryComplete ||
      activeWithdrawal ||
      processing ||
      autoSubmitStarted.current ||
      !formRef.current
    ) {
      return;
    }

    autoSubmitStarted.current = true;
    formRef.current.requestSubmit();
  }, [
    activeWithdrawal,
    loading,
    pendingRecoveryComplete,
    processing,
    qris?.autoSubmit,
    qris?.autoSubmitAttempt,
    qris?.submitted
  ]);

  useEffect(() => {
    if (
      qris &&
      withdrawal?.status === 'COMPLETED' &&
      notifiedWithdrawalId.current !== withdrawal.id
    ) {
      notifiedWithdrawalId.current = withdrawal.id;
      qris.onCompleted(withdrawal);
    }
  }, [qris, withdrawal]);

  useEffect(() => {
    if (
      !qris ||
      !shouldRecoverQrisWithdrawal.current ||
      !pendingRecoveryComplete ||
      processing
    ) {
      return;
    }

    shouldRecoverQrisWithdrawal.current = false;
    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    let cancelled = false;
    setProcessing(true);
    setError('');
    void cryptoPayApi
      .submitPspWithdrawal(token, qris.amount, qris.idempotencyKey)
      .then((result) => {
        if (cancelled) {
          return;
        }
        setWithdrawal(result);
        if (isPspWithdrawalActive(result)) {
          setPendingWithdrawals((current) => [
            result,
            ...current.filter((item) => item.id !== result.id)
          ]);
        }
      })
      .catch((recoveryError: unknown) => {
        if (cancelled) {
          return;
        }
        if (
          recoveryError instanceof CryptoPayApiError &&
          recoveryError.status === 401 &&
          /xopay/i.test(recoveryError.message)
        ) {
          onSessionExpired();
          return;
        }
        setError(getErrorMessage(recoveryError));
        qris.onError(getErrorMessage(recoveryError));
      })
      .finally(() => {
        if (!cancelled) {
          setProcessing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    onSessionExpired,
    pendingRecoveryComplete,
    processing,
    qris
  ]);

  useEffect(() => {
    if (!activeWithdrawal) {
      return;
    }
    const activeWithdrawalId = activeWithdrawal.id;

    let cancelled = false;
    let requestInFlight = false;
    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }
    const sessionToken: string = token;

    async function refreshStatus(): Promise<void> {
      if (cancelled || requestInFlight) {
        return;
      }
      requestInFlight = true;
      try {
        const current = await cryptoPayApi.getPspWithdrawalStatus(
          sessionToken,
          activeWithdrawalId
        );
        if (cancelled) {
          return;
        }
        setWithdrawal(current);
        if (!isPspWithdrawalActive(current)) {
          const records = await loadPendingWithdrawals(sessionToken);
          setIdempotencyKey(null);
          if (records.length === 0) {
            setWithdrawal(current);
          }
        }
      } catch (statusError: unknown) {
        if (cancelled) {
          return;
        }
        if (
          statusError instanceof CryptoPayApiError &&
          statusError.status === 401 &&
          /xopay/i.test(statusError.message)
        ) {
          onSessionExpired();
          return;
        }
        setError(getErrorMessage(statusError));
        qris?.onError(getErrorMessage(statusError));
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
  }, [activeWithdrawal?.id, onSessionExpired]);

  async function handleRefresh(): Promise<void> {
    const token = getAuthToken();
    if (!token) {
      setError('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      return;
    }

    setProcessing(true);
    setError('');
    try {
      await loadPendingWithdrawals(token);
      setPendingRecoveryComplete(true);
      if (withdrawal && isPspWithdrawalActive(withdrawal)) {
        const current = await cryptoPayApi.getPspWithdrawalStatus(
          token,
          withdrawal.id
        );
        setWithdrawal(current);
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
      qris?.onError(getErrorMessage(refreshError));
    } finally {
      setProcessing(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      activeWithdrawal ||
      processing ||
      !pendingRecoveryComplete
    ) {
      return;
    }

    const parsedAmount = parsePspWithdrawalAmount(amount);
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
      qris?.idempotencyKey ?? idempotencyKey ?? crypto.randomUUID();
    setIdempotencyKey(requestKey);
    qris?.onSubmitStarted();
    setProcessing(true);
    setError('');
    try {
      const result = await cryptoPayApi.submitPspWithdrawal(
        token,
        parsedAmount,
        requestKey
      );
      setWithdrawal(result);
      setAmount('');
      if (isPspWithdrawalActive(result)) {
        setPendingWithdrawals((current) => [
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
      qris?.onError(getErrorMessage(submitError));
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="crypto-pay-card crypto-pay-sell-form">
      <div className="crypto-pay-card-heading">
        <span className="crypto-pay-step">PSP WITHDRAWAL</span>
        <h2>Tarik saldo IDR Indorax</h2>
      </div>
      <p className="crypto-pay-note">
        Saldo IDR Indorax akan dikirim ke akun XoPay dengan email yang sama.
      </p>

      {error ? (
        <p className="crypto-pay-error" role="alert">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="crypto-pay-note">Memeriksa status withdrawal...</p>
      ) : !pendingRecoveryComplete ? (
        <div>
          <p className="crypto-pay-note">
            Periksa status withdrawal sebelum membuat transaksi baru.
          </p>
          {isAuthenticated && primaryWallet ? (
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
      ) : activeWithdrawal ? (
        <div className="crypto-pay-card-heading" aria-live="polite">
          <strong>
            {formatIdr(activeWithdrawal.amount)} —{' '}
            {getPspWithdrawalStatusLabel(activeWithdrawal.status)}
          </strong>
          <p className="crypto-pay-note">
            Withdrawal yang masih diproses akan diperiksa kembali otomatis.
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
          {withdrawal ? (
            <p
              className={
                withdrawal.status === 'COMPLETED'
                  ? 'crypto-pay-success'
                  : 'crypto-pay-error'
              }
              role="status"
            >
              {formatIdr(withdrawal.amount)} —{' '}
              {getPspWithdrawalStatusLabel(withdrawal.status)}
              {withdrawal.failureReason
                ? `: ${withdrawal.failureReason}`
                : ''}
            </p>
          ) : null}
          <form
            ref={formRef}
            className="crypto-pay-sell-form"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <label htmlFor="cryptopay-withdrawal-amount">
              Nominal withdrawal (IDR)
            </label>
            <input
              id="cryptopay-withdrawal-amount"
              inputMode="numeric"
              autoComplete="off"
              required
              value={amount}
              disabled={
                qris !== undefined ||
                idempotencyKey !== null ||
                processing
              }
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
                !pendingRecoveryComplete ||
                !isAuthenticated ||
                !primaryWallet
              }
            >
              {processing
                ? 'Memproses...'
                : idempotencyKey
                  ? 'Ulangi permintaan dengan aman'
                  : 'Konfirmasi withdrawal'}
            </button>
          </form>
        </>
      )}

      <button
        type="button"
        className="crypto-pay-secondary"
        onClick={onBack}
        disabled={
          processing || (qris !== undefined && !qris.canGoBack)
        }
      >
        Kembali
      </button>
    </div>
  );
}
