import { useEffect, useState } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchApiConfig,
  fetchOnchainBalances,
  synchronizeAuthenticatedAccount,
  type OnchainBalances,
  type SynchronizedProfile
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

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setProfile(null);
      setOnchain(null);
      setSyncError(null);
      setChainError(null);
      return;
    }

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
