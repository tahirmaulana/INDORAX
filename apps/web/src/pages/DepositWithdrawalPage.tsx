import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import {
  fetchDepositHistory,
  fetchDepositStatus,
  fetchWithdrawalHistory,
  fetchWithdrawalStatus,
  submitDeposit,
  submitWithdrawal,
  synchronizeAuthenticatedAccount,
  type DepositRecord,
  type SynchronizedProfile,
  type WithdrawalRecord
} from '../auth/api';

function formatIdr(value: number): string {
  return `${Math.trunc(value).toLocaleString('id-ID')} IDR`;
}

export function DepositWithdrawalPage() {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const [profile, setProfile] = useState<SynchronizedProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [depositAmount, setDepositAmount] = useState('');
  const [deposit, setDeposit] = useState<DepositRecord | null>(null);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [submittingDeposit, setSubmittingDeposit] = useState(false);
  const depositIdempotencyKey = useRef<string | null>(null);
  const [withdrawalAmount, setWithdrawalAmount] = useState('');
  const [withdrawal, setWithdrawal] =
    useState<WithdrawalRecord | null>(null);
  const [withdrawalError, setWithdrawalError] = useState<string | null>(null);
  const [submittingWithdrawal, setSubmittingWithdrawal] = useState(false);
  const withdrawalIdempotencyKey = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setProfile(null);
      setProfileError(null);
      setDeposit(null);
      setDepositError(null);
      setWithdrawal(null);
      setWithdrawalError(null);
      return;
    }

    setProfile(null);
    setProfileError(null);
    setDeposit(null);
    setDepositError(null);
    setWithdrawal(null);
    setWithdrawalError(null);

    void synchronizeAuthenticatedAccount(walletAddress)
      .then((synchronizedProfile) => {
        if (!cancelled) {
          setProfile(synchronizedProfile);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProfileError(
            error instanceof Error
              ? error.message
              : 'Account synchronization failed'
          );
        }
      });

    void fetchDepositHistory()
      .then((deposits) => {
        if (!cancelled) {
          setDeposit(deposits[0] ?? null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setDepositError(
            error instanceof Error
              ? error.message
              : 'Deposit history could not be loaded'
          );
        }
      });

    void fetchWithdrawalHistory()
      .then((withdrawals) => {
        if (!cancelled) {
          setWithdrawal(withdrawals[0] ?? null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setWithdrawalError(
            error instanceof Error
              ? error.message
              : 'Withdrawal history could not be loaded'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, walletAddress]);

  useEffect(() => {
    if (
      !deposit ||
      deposit.status === 'COMPLETED' ||
      deposit.status === 'FAILED' ||
      !walletAddress
    ) {
      return;
    }

    let cancelled = false;
    let polling = false;
    const interval = window.setInterval(() => {
      if (polling) {
        return;
      }

      polling = true;
      void fetchDepositStatus(deposit.id)
        .then(async (updated) => {
          if (cancelled) {
            return;
          }

          setDeposit(updated);
          setDepositError(null);

          if (
            updated.status === 'COMPLETED' ||
            updated.status === 'FAILED'
          ) {
            window.clearInterval(interval);

            try {
              const refreshedProfile =
                await synchronizeAuthenticatedAccount(walletAddress);

              if (!cancelled) {
                setProfile(refreshedProfile);
                setProfileError(null);
              }
            } catch (error: unknown) {
              if (!cancelled) {
                setProfileError(
                  error instanceof Error
                    ? error.message
                    : 'Account synchronization failed'
                );
              }
            }
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setDepositError(
              error instanceof Error
                ? error.message
                : 'Deposit status could not be refreshed'
            );
          }
        })
        .finally(() => {
          polling = false;
        });
    }, 3_000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [deposit?.id, walletAddress]);

  useEffect(() => {
    if (
      !withdrawal ||
      withdrawal.status === 'COMPLETED' ||
      withdrawal.status === 'FAILED' ||
      !walletAddress
    ) {
      return;
    }

    let cancelled = false;
    let polling = false;
    const interval = window.setInterval(() => {
      if (polling) {
        return;
      }

      polling = true;
      void fetchWithdrawalStatus(withdrawal.id)
        .then(async (updated) => {
          if (cancelled) {
            return;
          }

          setWithdrawal(updated);
          setWithdrawalError(null);

          if (
            updated.status === 'COMPLETED' ||
            updated.status === 'FAILED'
          ) {
            window.clearInterval(interval);

            try {
              const refreshedProfile =
                await synchronizeAuthenticatedAccount(walletAddress);

              if (!cancelled) {
                setProfile(refreshedProfile);
                setProfileError(null);
              }
            } catch (error: unknown) {
              if (!cancelled) {
                setProfileError(
                  error instanceof Error
                    ? error.message
                    : 'Account synchronization failed'
                );
              }
            }
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setWithdrawalError(
              error instanceof Error
                ? error.message
                : 'Withdrawal status could not be refreshed'
            );
          }
        })
        .finally(() => {
          polling = false;
        });
    }, 3_000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [withdrawal?.id, walletAddress]);

  async function handleDepositSubmit(
    event: FormEvent<HTMLFormElement>
  ): Promise<void> {
    event.preventDefault();
    const amount = Number(depositAmount);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setDepositError('Masukkan nominal IDR berupa bilangan bulat positif.');
      return;
    }

    if (!walletAddress || !user?.email || profile?.role !== 'USER') {
      setDepositError(
        'Deposit memerlukan akun customer dengan email yang tersedia.'
      );
      return;
    }

    if (!depositIdempotencyKey.current) {
      try {
        depositIdempotencyKey.current = globalThis.crypto.randomUUID();
      } catch {
        setDepositError(
          'Perangkat ini tidak dapat membuat kunci deposit yang aman.'
        );
        return;
      }
    }

    setSubmittingDeposit(true);
    setDepositError(null);

    try {
      const submitted = await submitDeposit(
        amount,
        depositIdempotencyKey.current
      );
      setDeposit(submitted);
      setDepositAmount('');
      depositIdempotencyKey.current = null;

      if (
        submitted.status === 'COMPLETED' ||
        submitted.status === 'FAILED'
      ) {
        try {
          setProfile(await synchronizeAuthenticatedAccount(walletAddress));
          setProfileError(null);
        } catch (error: unknown) {
          setProfileError(
            error instanceof Error
              ? error.message
              : 'Account synchronization failed'
          );
        }
      }
    } catch (error: unknown) {
      setDepositError(
        error instanceof Error
          ? error.message
          : 'Deposit could not be submitted'
      );
    } finally {
      setSubmittingDeposit(false);
    }
  }

  async function handleWithdrawalSubmit(
    event: FormEvent<HTMLFormElement>
  ): Promise<void> {
    event.preventDefault();
    const amount = Number(withdrawalAmount);

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setWithdrawalError('Masukkan nominal IDR berupa bilangan bulat positif.');
      return;
    }

    if (amount > (profile?.idrAvailable ?? 0)) {
      setWithdrawalError('Saldo IDR yang tersedia tidak mencukupi.');
      return;
    }

    if (!walletAddress || !user?.email || profile?.role !== 'USER') {
      setWithdrawalError(
        'Withdrawal memerlukan akun customer dengan email yang tersedia.'
      );
      return;
    }

    if (!withdrawalIdempotencyKey.current) {
      try {
        withdrawalIdempotencyKey.current =
          globalThis.crypto.randomUUID();
      } catch {
        setWithdrawalError(
          'Perangkat ini tidak dapat membuat kunci withdrawal yang aman.'
        );
        return;
      }
    }

    setSubmittingWithdrawal(true);
    setWithdrawalError(null);

    try {
      const submitted = await submitWithdrawal(
        amount,
        withdrawalIdempotencyKey.current
      );
      setWithdrawal(submitted);
      setWithdrawalAmount('');
      withdrawalIdempotencyKey.current = null;

      try {
        setProfile(await synchronizeAuthenticatedAccount(walletAddress));
        setProfileError(null);
      } catch (error: unknown) {
        setProfileError(
          error instanceof Error
            ? error.message
            : 'Account synchronization failed'
        );
      }
    } catch (error: unknown) {
      setWithdrawalError(
        error instanceof Error
          ? error.message
          : 'Withdrawal could not be submitted'
      );
    } finally {
      setSubmittingWithdrawal(false);
    }
  }

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Deposit / Withdrawal IDR</h1>
        <p>
          Deposit memindahkan saldo dari XoPay ke Indorax. Withdrawal
          memindahkan saldo dari Indorax ke XoPay.
        </p>
      </div>

      {profileError && (
        <div className="error-notice" role="alert">
          Account synchronization failed: {profileError}
        </div>
      )}

      {profile?.role === 'USER' && (
        <>
          <div className="transfer-balance-summary">
            <div>
              <span>Saldo IDR tersedia</span>
              <strong>{formatIdr(profile.idrAvailable)}</strong>
            </div>
            <div>
              <span>Saldo IDR ditahan</span>
              <strong>{formatIdr(profile.idrReserved)}</strong>
            </div>
          </div>

          <div className="deposit-withdrawal-grid">
            <article className="withdrawal-panel">
              <h2>Deposit dari XoPay</h2>
              <p>
                Saldo IDR akan didebit dari akun XoPay dengan email
                terverifikasi ini, lalu dikreditkan ke saldo Indorax setelah
                transfer dikonfirmasi.
              </p>
              {user?.email ? (
                <p className="withdrawal-email">
                  Email akun: <strong>{user.email}</strong>
                </p>
              ) : (
                <p role="alert">
                  Akun Dynamic ini belum menyediakan email untuk pencocokan
                  akun XoPay.
                </p>
              )}

              <form
                className="withdrawal-form"
                onSubmit={(event) => void handleDepositSubmit(event)}
              >
                <label htmlFor="deposit-idr-amount">Nominal IDR</label>
                <input
                  id="deposit-idr-amount"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={depositAmount}
                  onChange={(event) => {
                    depositIdempotencyKey.current = null;
                    setDepositAmount(event.target.value);
                  }}
                  placeholder="Contoh: 50000"
                  disabled={submittingDeposit}
                  required
                />
                <button
                  type="submit"
                  className="indodax-btn-primary"
                  disabled={
                    submittingDeposit ||
                    !user?.email ||
                    deposit?.status === 'PENDING' ||
                    deposit?.status === 'PROCESSING'
                  }
                >
                  {submittingDeposit ? 'Memproses...' : 'Deposit dari XoPay'}
                </button>
              </form>

              {depositError && (
                <div className="error-notice" role="alert">
                  {depositError}
                </div>
              )}

              {deposit && (
                <div className="withdrawal-status" role="status">
                  <strong>Deposit {deposit.status.toLowerCase()}</strong>
                  <span>{formatIdr(deposit.amount)}</span>
                  {deposit.status === 'PENDING' ||
                  deposit.status === 'PROCESSING' ? (
                    <span>
                      Menunggu konfirmasi XoPay sebelum saldo Indorax
                      dikreditkan.
                    </span>
                  ) : null}
                  {deposit.failureReason && (
                    <span>Kode kegagalan: {deposit.failureReason}</span>
                  )}
                </div>
              )}
            </article>

            <article className="withdrawal-panel">
              <h2>Withdrawal ke XoPay</h2>
              <p>
                Saldo Indorax akan ditahan selama proses. Email Dynamic dipakai
                untuk mencocokkan akun XoPay dan harus terverifikasi di Google
                pada XoPay.
              </p>
              {user?.email ? (
                <p className="withdrawal-email">
                  Email akun: <strong>{user.email}</strong>
                </p>
              ) : (
                <p role="alert">
                  Akun Dynamic ini belum menyediakan email untuk pencocokan
                  akun XoPay.
                </p>
              )}

              <form
                className="withdrawal-form"
                onSubmit={(event) => void handleWithdrawalSubmit(event)}
              >
                <label htmlFor="withdrawal-idr-amount">Nominal IDR</label>
                <input
                  id="withdrawal-idr-amount"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={withdrawalAmount}
                  onChange={(event) => {
                    withdrawalIdempotencyKey.current = null;
                    setWithdrawalAmount(event.target.value);
                  }}
                  placeholder="Contoh: 50000"
                  disabled={submittingWithdrawal}
                  required
                />
                <button
                  type="submit"
                  className="indodax-btn-primary"
                  disabled={submittingWithdrawal || !user?.email}
                >
                  {submittingWithdrawal
                    ? 'Memproses...'
                    : 'Withdrawal ke XoPay'}
                </button>
              </form>

              {withdrawalError && (
                <div className="error-notice" role="alert">
                  {withdrawalError}
                </div>
              )}

              {withdrawal && (
                <div className="withdrawal-status" role="status">
                  <strong>
                    Withdrawal {withdrawal.status.toLowerCase()}
                  </strong>
                  <span>{formatIdr(withdrawal.amount)}</span>
                  {withdrawal.status === 'PENDING' ||
                  withdrawal.status === 'PROCESSING' ? (
                    <span>
                      Dana sedang ditahan sampai konfirmasi XoPay diterima.
                    </span>
                  ) : null}
                  {withdrawal.failureReason && (
                    <span>
                      Dana telah dikembalikan ke saldo tersedia. Kode:{' '}
                      {withdrawal.failureReason}
                    </span>
                  )}
                </div>
              )}
            </article>
          </div>
        </>
      )}

      {!profile && !profileError && (
        <p className="status-message">Memuat saldo akun...</p>
      )}
    </section>
  );
}
