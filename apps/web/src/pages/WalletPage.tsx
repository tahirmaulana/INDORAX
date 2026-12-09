import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchDepositHistory,
  fetchDepositStatus,
  fetchApiConfig,
  fetchOnchainBalances,
  fetchWithdrawalHistory,
  fetchWithdrawalStatus,
  submitDeposit,
  submitWithdrawal,
  synchronizeAuthenticatedAccount,
  type OnchainBalances,
  type DepositRecord,
  type SynchronizedProfile,
  type WithdrawalRecord
} from '../auth/api';
import idrLogoUrl from '../../assets/images/idr.png';
import usdcLogoUrl from '../../assets/images/usdc.png';
import ethLogoUrl from '../../assets/images/eth.png';

function formatIdr(value: number): string {
  return `${Math.trunc(value).toLocaleString('id-ID')} IDR`;
}

function formatToken(value: string, maximumFractionDigits = 6): string {
  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return '0';
  }

  return parsed.toLocaleString('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits
  });
}

export function WalletPage() {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;

  const [profile, setProfile] =
    useState<SynchronizedProfile | null>(null);
  const [onchain, setOnchain] =
    useState<OnchainBalances | null>(null);
  const [idrPerUsdc, setIdrPerUsdc] = useState<number>(
    INDORAXX_CONFIG.conversion.idrPerUsdc
  );
  const [syncError, setSyncError] =
    useState<string | null>(null);
  const [chainError, setChainError] =
    useState<string | null>(null);
  const [depositAmount, setDepositAmount] = useState('');
  const [deposit, setDeposit] = useState<DepositRecord | null>(null);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [submittingDeposit, setSubmittingDeposit] = useState(false);
  const depositIdempotencyKey = useRef<string | null>(null);
  const [withdrawalAmount, setWithdrawalAmount] = useState('');
  const [withdrawal, setWithdrawal] =
    useState<WithdrawalRecord | null>(null);
  const [withdrawalError, setWithdrawalError] =
    useState<string | null>(null);
  const [submittingWithdrawal, setSubmittingWithdrawal] =
    useState(false);
  const withdrawalIdempotencyKey = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setProfile(null);
      setOnchain(null);
      setSyncError(null);
      setChainError(null);
      setDeposit(null);
      setDepositError(null);
      setWithdrawal(null);
      setWithdrawalError(null);
      return;
    }

    setDeposit(null);
    setDepositError(null);

    void fetchDepositHistory()
      .then((deposits) => {
        if (!cancelled) {
          setDeposit(deposits[0] ?? null);
          setDepositError(null);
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

    setWithdrawal(null);
    setWithdrawalError(null);

    void fetchWithdrawalHistory()
      .then((withdrawals) => {
        if (!cancelled) {
          setWithdrawal(withdrawals[0] ?? null);
          setWithdrawalError(null);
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

    void fetchApiConfig()
      .then((config) => {
        if (!cancelled && Number.isFinite(config.conversion.idrPerUsdc)) {
          setIdrPerUsdc(config.conversion.idrPerUsdc);
        }
      })
      .catch(() => {
        // Fall back to default rate if config fetch fails.
      });

    void synchronizeAuthenticatedAccount(walletAddress)
      .then(async (synchronizedProfile) => {
        if (cancelled) {
          return;
        }

        setProfile(synchronizedProfile);
        setSyncError(null);

        try {
          const balances = await fetchOnchainBalances();

          if (!cancelled) {
            setOnchain(balances);
            setChainError(null);
          }
        } catch (error: unknown) {
          if (!cancelled) {
            setChainError(
              error instanceof Error
                ? error.message
                : 'On-chain balance read failed'
            );
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProfile(null);
          setOnchain(null);
          setSyncError(
            error instanceof Error
              ? error.message
              : 'Account synchronization failed'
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
              }
            } catch (error: unknown) {
              if (!cancelled) {
                setSyncError(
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
              }
            } catch (error: unknown) {
              if (!cancelled) {
                setSyncError(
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
        (submitted.status === 'COMPLETED' ||
          submitted.status === 'FAILED') &&
        walletAddress
      ) {
        try {
          setProfile(
            await synchronizeAuthenticatedAccount(walletAddress)
          );
        } catch (error: unknown) {
          setSyncError(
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

    if (amount > idrAvailable) {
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
        const refreshedProfile =
          await synchronizeAuthenticatedAccount(walletAddress);
        setProfile(refreshedProfile);
      } catch (error: unknown) {
        setSyncError(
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

  const idrAvailable = profile?.idrAvailable ?? 0;
  const idrReserved = profile?.idrReserved ?? 0;
  const usdcBalance = Number(onchain?.usdcFormatted ?? '0');

  const usdcIdrValue = Number.isFinite(usdcBalance)
    ? Math.trunc(usdcBalance * idrPerUsdc)
    : 0;

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Wallet</h1>
        <p>View your available balances and account liquidity.</p>
      </div>

      {syncError && (
        <div className="error-notice">
          IDR synchronization failed: {syncError}
        </div>
      )}

      {chainError && (
        <div className="error-notice">
          OP Sepolia balance read failed: {chainError}
        </div>
      )}

      <div className="asset-table-wrap">
        <table className="asset-table">
          <thead>
            <tr>
              <th>No.</th>
              <th>Asset Name</th>
              <th>Available Balance</th>
              <th>Reserved Balance</th>
              <th>Estimated IDR Value</th>
            </tr>
          </thead>

          <tbody>
            <tr>
              <td>1</td>
              <td>
                <div className="asset-name">
                  <img
                    src={idrLogoUrl}
                    alt="IDR"
                    className="asset-icon-img"
                  />
                  <span>
                    <strong>IDR</strong>
                    <small>Rupiah</small>
                  </span>
                </div>
              </td>
              <td>{formatIdr(idrAvailable)}</td>
              <td>{formatIdr(idrReserved)}</td>
              <td>{formatIdr(idrAvailable)}</td>
            </tr>

            <tr>
              <td>2</td>
              <td>
                <div className="asset-name">
                  <img
                    src={usdcLogoUrl}
                    alt="USDC"
                    className="asset-icon-img"
                  />
                  <span>
                    <strong>USDC</strong>
                    <small>USDC Coin · OP Sepolia</small>
                  </span>
                </div>
              </td>
              <td>
                {onchain
                  ? `${formatToken(onchain.usdcFormatted)} USDC`
                  : 'Loading...'}
              </td>
              <td>0 USDC</td>
              <td>{formatIdr(usdcIdrValue)}</td>
            </tr>

            <tr>
              <td>3</td>
              <td>
                <div className="asset-name">
                  <img
                    src={ethLogoUrl}
                    alt="ETH"
                    className="asset-icon-img"
                  />
                  <span>
                    <strong>ETH</strong>
                    <small>Ethereum · OP Sepolia (Gas)</small>
                  </span>
                </div>
              </td>
              <td>
                {onchain
                  ? `${formatToken(onchain.ethFormatted, 8)} ETH`
                  : 'Loading...'}
              </td>
              <td>0 ETH</td>
              <td>—</td>
            </tr>
          </tbody>
        </table>
      </div>

      {profile?.role === 'USER' && (
        <article className="withdrawal-panel">
          <h2>Setor saldo dari XoPay</h2>
          <p>
            Saldo IDR akan didebit dari akun XoPay dengan email terverifikasi
            ini, lalu dikreditkan ke saldo Indorax setelah transfer dikonfirmasi.
          </p>
          {user?.email && (
            <p className="withdrawal-email">
              Email akun: <strong>{user.email}</strong>
            </p>
          )}
          {!user?.email && (
            <p role="alert">
              Akun Dynamic ini belum menyediakan email untuk pencocokan akun XoPay.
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
              {submittingDeposit ? 'Memproses...' : 'Setor dari XoPay'}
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
                  Menunggu konfirmasi XoPay sebelum saldo Indorax dikreditkan.
                </span>
              ) : null}
              {deposit.failureReason && (
                <span>Kode kegagalan: {deposit.failureReason}</span>
              )}
            </div>
          )}
        </article>
      )}

      {profile?.role === 'USER' && (
        <article className="withdrawal-panel">
          <h2>Tarik saldo IDR ke XoPay</h2>
          <p>
            Saldo akan ditahan selama proses. Email Dynamic dipakai untuk
            mencocokkan akun XoPay dan harus terverifikasi di Google pada XoPay.
          </p>
          {user?.email && (
            <p className="withdrawal-email">
              Email akun: <strong>{user.email}</strong>
            </p>
          )}
          {!user?.email && (
            <p role="alert">
              Akun Dynamic ini belum menyediakan email untuk pencocokan akun XoPay.
            </p>
          )}

          <form
            className="withdrawal-form"
            onSubmit={(event) => void handleWithdrawalSubmit(event)}
          >
            <label htmlFor="withdrawal-idr-amount">
              Nominal IDR
            </label>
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
                : 'Tarik ke XoPay'}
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
                  Dana telah dikembalikan ke saldo tersedia. Kode:
                  {' '}{withdrawal.failureReason}
                </span>
              )}
            </div>
          )}
        </article>
      )}

      {user && primaryWallet?.address && (
        <div className="wallet-address-panel">
          <span>Wallet address</span>
          <code>{primaryWallet.address}</code>

          {onchain && (
            <>
              <span>USDC contract</span>
              <code>{onchain.usdcContractAddress}</code>

              <span>Latest observed block</span>
              <code>{onchain.blockNumber}</code>
            </>
          )}
        </div>
      )}
    </section>
  );
}
