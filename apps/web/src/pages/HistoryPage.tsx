import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchConversionHistory,
  fetchConversionStatus,
  fetchDepositHistory,
  fetchDepositStatus,
  fetchWithdrawalHistory,
  fetchWithdrawalStatus,
  synchronizeAuthenticatedAccount,
  type ConversionRecord,
  type DepositRecord,
  type WithdrawalRecord
} from '../auth/api';
import {
  combineTransactionHistory,
  filterTransactionHistory,
  formatHistoryIdr,
  formatHistoryRate,
  formatHistoryUsdc,
  getConversionTxHash,
  getHistoryIdrBreakdown,
  shortenTxHash,
  type HistoryFilter,
  type TransactionHistoryItem
} from './historyFormat';

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short'
  });
}

function getStatusLabel(status: ConversionRecord['status']): string {
  switch (status) {
    case 'COMPLETED':
      return 'Berhasil';
    case 'PROCESSING':
      return 'Diproses';
    case 'PENDING':
      return 'Menunggu';
    case 'FAILED':
      return 'Gagal';
  }
}

function getStatusClass(status: ConversionRecord['status']): string {
  switch (status) {
    case 'COMPLETED':
      return 'history-badge history-badge-completed';
    case 'PROCESSING':
    case 'PENDING':
      return 'history-badge history-badge-pending';
    case 'FAILED':
      return 'history-badge history-badge-failed';
  }
}

async function loadTransactionHistory(): Promise<TransactionHistoryItem[]> {
  const [conversions, deposits, withdrawals] = await Promise.all([
    fetchConversionHistory(),
    fetchDepositHistory(),
    fetchWithdrawalHistory()
  ]);

  return combineTransactionHistory(conversions, deposits, withdrawals);
}

export function HistoryPage() {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const [records, setRecords] = useState<TransactionHistoryItem[]>([]);
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setRecords([]);
      setLoading(false);
      setErrorMessage(null);
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    void synchronizeAuthenticatedAccount(walletAddress)
      .then(loadTransactionHistory)
      .then((history) => {
        if (!cancelled) {
          setRecords(history);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Gagal memuat riwayat transaksi.'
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
  }, [isAuthenticated, walletAddress]);

  async function handleRefresh(): Promise<void> {
    if (!user || !primaryWallet?.address || refreshing) {
      return;
    }

    setRefreshing(true);
    setErrorMessage(null);

    try {
      await synchronizeAuthenticatedAccount(primaryWallet.address);
      setRecords(await loadTransactionHistory());
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Gagal memuat ulang riwayat transaksi.'
      );
    } finally {
      setRefreshing(false);
    }
  }

  async function handleReconcile(
    item: TransactionHistoryItem
  ): Promise<void> {
    const requestId = `${item.kind}:${item.record.id}`;

    if (reconcilingId !== null) {
      return;
    }

    setReconcilingId(requestId);
    setErrorMessage(null);

    try {
      let updated: TransactionHistoryItem;

      if (item.kind === 'CONVERSION') {
        updated = {
          kind: 'CONVERSION',
          record: await fetchConversionStatus(item.record.id)
        };
      } else if (item.kind === 'DEPOSIT') {
        updated = {
          kind: 'DEPOSIT',
          record: await fetchDepositStatus(item.record.id)
        };
      } else {
        updated = {
          kind: 'WITHDRAWAL',
          record: await fetchWithdrawalStatus(item.record.id)
        };
      }

      setRecords((current) =>
        current.map((record) =>
          record.kind === updated.kind &&
          record.record.id === updated.record.id
            ? updated
            : record
        )
      );
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Gagal memeriksa status transaksi.'
      );
    } finally {
      setReconcilingId(null);
    }
  }

  const filteredRecords = filterTransactionHistory(records, filter);
  const decimals = INDORAXX_CONFIG.token.decimals;

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Riwayat Transaksi</h1>
        <p>
          Pantau pembelian dan penjualan USDC serta setoran dari XoPay dan
          penarikan ke XoPay.
        </p>
      </div>

      {errorMessage && (
        <div className="error-notice" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="history-toolbar">
        <div
          className="history-filter-group"
          role="group"
          aria-label="Filter tipe transaksi"
        >
          {([
            ['ALL', 'Semua'],
            ['IDR_TO_USDC', 'Beli USDC'],
            ['USDC_TO_IDR', 'Jual USDC'],
            ['XOPAY_DEPOSIT', 'Deposit XoPay'],
            ['XOPAY_WITHDRAWAL', 'Withdrawal XoPay']
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={
                filter === value
                  ? 'history-filter-btn history-filter-btn-active'
                  : 'history-filter-btn'
              }
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="indodax-btn-secondary"
          disabled={loading || refreshing}
          onClick={() => void handleRefresh()}
        >
          {refreshing ? 'Memuat...' : 'Muat Ulang'}
        </button>
      </div>

      <div className="asset-table-wrap">
        <table className="asset-table">
          <thead>
            <tr>
              <th>No.</th>
              <th>Waktu</th>
              <th>Tipe</th>
              <th>Nominal Rupiah</th>
              <th>Jumlah USDC</th>
              <th>Kurs</th>
              <th>Status</th>
              <th>Hash Transaksi</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="history-empty">
                  Memuat riwayat transaksi...
                </td>
              </tr>
            ) : filteredRecords.length === 0 ? (
              <tr>
                <td colSpan={8} className="history-empty">
                  Belum ada riwayat transaksi.{' '}
                  <Link to="/funds" className="instant-info-link">
                    Mulai transaksi di Beli / Jual USDC Instan
                  </Link>
                </td>
              </tr>
            ) : (
              filteredRecords.map((item, index) => {
                const conversion =
                  item.kind === 'CONVERSION' ? item.record : null;
                const record = item.record;
                const txHash = conversion
                  ? getConversionTxHash(conversion)
                  : null;
                const idrBreakdown = conversion
                  ? getHistoryIdrBreakdown(conversion)
                  : null;
                const typeLabel =
                  item.kind === 'DEPOSIT'
                    ? 'Deposit dari XoPay'
                    : item.kind === 'WITHDRAWAL'
                      ? 'Withdrawal ke XoPay'
                      : item.record.direction === 'IDR_TO_USDC'
                        ? 'Beli USDC'
                        : 'Jual USDC';
                const badgeClass =
                  item.kind === 'DEPOSIT'
                    ? 'history-badge history-badge-buy'
                    : item.kind === 'WITHDRAWAL'
                      ? 'history-badge history-badge-sell'
                      : item.record.direction === 'USDC_TO_IDR'
                        ? 'history-badge history-badge-sell'
                        : 'history-badge history-badge-buy';
                const isPending =
                  record.status === 'PENDING' ||
                  record.status === 'PROCESSING';
                const reconcileId = `${item.kind}:${record.id}`;
                const idrAmount =
                  item.kind === 'CONVERSION'
                    ? idrBreakdown?.netFormatted ?? 'Menunggu konfirmasi'
                    : formatHistoryIdr(String(item.record.amount));

                return (
                  <tr key={reconcileId}>
                    <td>{index + 1}</td>
                    <td>{formatTimestamp(record.completedAt ?? record.createdAt)}</td>
                    <td>
                      <span className={badgeClass}>{typeLabel}</span>
                    </td>
                    <td>
                      {idrBreakdown ? (
                        <div className="history-idr-breakdown">
                          <div className="history-idr-row">
                            <span>{idrBreakdown.grossLabel}</span>
                            <span>{idrBreakdown.grossFormatted}</span>
                          </div>
                          <div className="history-idr-row history-idr-tax">
                            <span>{idrBreakdown.taxLabel}</span>
                            <span>{idrBreakdown.taxFormatted}</span>
                          </div>
                          <div className="history-idr-row history-idr-net">
                            <span>{idrBreakdown.netLabel}</span>
                            <strong>{idrBreakdown.netFormatted}</strong>
                          </div>
                        </div>
                      ) : (
                        idrAmount
                      )}
                    </td>
                    <td>
                      {conversion
                        ? formatHistoryUsdc(
                            conversion.usdcAmountAtomic,
                            decimals
                          )
                        : '—'}
                    </td>
                    <td>
                      {conversion
                        ? formatHistoryRate(conversion.rateSnapshot)
                        : '—'}
                    </td>
                    <td>
                      <div className="history-status-cell">
                        <span className={getStatusClass(record.status)}>
                          {getStatusLabel(record.status)}
                        </span>
                        {isPending && (
                          <button
                            type="button"
                            className="history-reconcile-btn"
                            disabled={reconcilingId !== null}
                            onClick={() => void handleReconcile(item)}
                          >
                            {reconcilingId === reconcileId
                              ? 'Memeriksa...'
                              : 'Cek Status'}
                          </button>
                        )}
                        {record.status === 'FAILED' && record.failureReason && (
                          <small className="history-failure-note">
                            {record.failureReason}
                          </small>
                        )}
                      </div>
                    </td>
                    <td>
                      {txHash ? (
                        <a
                          href={`${INDORAXX_CONFIG.network.explorerBaseUrl}/tx/${txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="history-tx-link"
                          title={txHash}
                        >
                          {shortenTxHash(txHash)}
                        </a>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
