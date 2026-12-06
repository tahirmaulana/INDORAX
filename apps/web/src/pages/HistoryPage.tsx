import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchConversionHistory,
  fetchConversionStatus,
  synchronizeAuthenticatedAccount,
  type ConversionRecord
} from '../auth/api';
import {
  filterConversions,
  formatHistoryRate,
  formatHistoryUsdc,
  getConversionTxHash,
  getHistoryIdrBreakdown,
  shortenTxHash,
  type HistoryFilter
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

export function HistoryPage() {
  const { user, primaryWallet } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const [records, setRecords] = useState<ConversionRecord[]>([]);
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
      .then(() => fetchConversionHistory())
      .then((conversions) => {
        if (!cancelled) {
          setRecords(conversions);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Gagal memuat riwayat pembayaran.'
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
      const conversions = await fetchConversionHistory();
      setRecords(conversions);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Gagal memuat ulang riwayat pembayaran.'
      );
    } finally {
      setRefreshing(false);
    }
  }

  async function handleReconcile(conversionId: string): Promise<void> {
    if (reconcilingId !== null) {
      return;
    }

    setReconcilingId(conversionId);
    setErrorMessage(null);

    try {
      const updated = await fetchConversionStatus(conversionId);
      setRecords((current) =>
        current.map((item) => (item.id === updated.id ? updated : item))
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

  const filteredRecords = filterConversions(records, filter);
  const decimals = INDORAXX_CONFIG.token.decimals;

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Riwayat Pembayaran</h1>
        <p>
          Pantau riwayat transaksi pembelian dan penjualan USDC Anda di jaringan{' '}
          {INDORAXX_CONFIG.network.name}.
        </p>
      </div>

      {errorMessage && (
        <div className="error-notice" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="history-toolbar">
        <div className="history-filter-group" role="group" aria-label="Filter tipe transaksi">
          <button
            type="button"
            className={
              filter === 'ALL'
                ? 'history-filter-btn history-filter-btn-active'
                : 'history-filter-btn'
            }
            aria-pressed={filter === 'ALL'}
            onClick={() => setFilter('ALL')}
          >
            Semua
          </button>
          <button
            type="button"
            className={
              filter === 'IDR_TO_USDC'
                ? 'history-filter-btn history-filter-btn-active'
                : 'history-filter-btn'
            }
            aria-pressed={filter === 'IDR_TO_USDC'}
            onClick={() => setFilter('IDR_TO_USDC')}
          >
            Beli USDC
          </button>
          <button
            type="button"
            className={
              filter === 'USDC_TO_IDR'
                ? 'history-filter-btn history-filter-btn-active'
                : 'history-filter-btn'
            }
            aria-pressed={filter === 'USDC_TO_IDR'}
            onClick={() => setFilter('USDC_TO_IDR')}
          >
            Jual USDC
          </button>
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
                  Memuat riwayat pembayaran...
                </td>
              </tr>
            ) : filteredRecords.length === 0 ? (
              <tr>
                <td colSpan={8} className="history-empty">
                  Belum ada riwayat pembayaran.{' '}
                  <Link to="/funds" className="instant-info-link">
                    Mulai di Beli / Jual USDC Instan
                  </Link>
                </td>
              </tr>
            ) : (
              filteredRecords.map((row, index) => {
                const txHash = getConversionTxHash(row);
                const isBuy = row.direction === 'IDR_TO_USDC';
                const isPending =
                  row.status === 'PENDING' || row.status === 'PROCESSING';
                const idrBreakdown = getHistoryIdrBreakdown(row);

                return (
                  <tr key={row.id}>
                    <td>{index + 1}</td>
                    <td>{formatTimestamp(row.completedAt ?? row.createdAt)}</td>
                    <td>
                      <span
                        className={
                          isBuy
                            ? 'history-badge history-badge-buy'
                            : 'history-badge history-badge-sell'
                        }
                      >
                        {isBuy ? 'Beli USDC' : 'Jual USDC'}
                      </span>
                    </td>
                    <td>
                      {idrBreakdown === null ? (
                        'Menunggu konfirmasi'
                      ) : (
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
                      )}
                    </td>
                    <td>{formatHistoryUsdc(row.usdcAmountAtomic, decimals)}</td>
                    <td>{formatHistoryRate(row.rateSnapshot)}</td>
                    <td>
                      <div className="history-status-cell">
                        <span className={getStatusClass(row.status)}>
                          {getStatusLabel(row.status)}
                        </span>
                        {isPending && (
                          <button
                            type="button"
                            className="history-reconcile-btn"
                            disabled={reconcilingId !== null}
                            onClick={() => void handleReconcile(row.id)}
                          >
                            {reconcilingId === row.id
                              ? 'Memeriksa...'
                              : 'Cek Status'}
                          </button>
                        )}
                        {row.status === 'FAILED' && row.failureReason && (
                          <small className="history-failure-note">
                            {row.failureReason}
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
