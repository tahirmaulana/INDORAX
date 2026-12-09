import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router-dom';
import {
  DynamicWidget,
  useDynamicContext
} from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  fetchApiConfig,
  fetchOnchainBalances,
  synchronizeAuthenticatedAccount
} from './auth/api';
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((module) => ({
    default: module.AccountPage
  }))
);
const FundsPage = lazy(() =>
  import('./pages/FundsPage').then((module) => ({
    default: module.FundsPage
  }))
);
const DepositWithdrawalPage = lazy(() =>
  import('./pages/DepositWithdrawalPage').then((module) => ({
    default: module.DepositWithdrawalPage
  }))
);
const CryptoPaymentPage = lazy(() =>
  import('./pages/CryptoPaymentPage').then((module) => ({
    default: module.CryptoPaymentPage
  }))
);
const HistoryPage = lazy(() =>
  import('./pages/HistoryPage').then((module) => ({
    default: module.HistoryPage
  }))
);
const WalletPage = lazy(() =>
  import('./pages/WalletPage').then((module) => ({
    default: module.WalletPage
  }))
);
import logoUrl from './assets/images/indorax-logo.png';
import usdcLogoUrl from '../assets/images/usdc.png';

const navClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'sidebar-link sidebar-link-active' : 'sidebar-link';

export function App() {
  const { user, primaryWallet, handleLogOut } = useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [bannerVisible, setBannerVisible] = useState(true);
  const [hideAssetEstimate, setHideAssetEstimate] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [idrPerUsdc, setIdrPerUsdc] = useState<number>(
    INDORAXX_CONFIG.conversion.idrPerUsdc
  );
  const [sidebarIdrAvailable, setSidebarIdrAvailable] = useState<number>(0);
  const [sidebarUsdcBalance, setSidebarUsdcBalance] = useState<number>(0);
  const estimatedTotalIdr =
    sidebarIdrAvailable + Math.trunc(sidebarUsdcBalance * idrPerUsdc);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadRate = () => {
      void fetchApiConfig()
        .then((config) => {
          if (!cancelled && Number.isFinite(config.conversion.idrPerUsdc)) {
            setIdrPerUsdc(config.conversion.idrPerUsdc);
          }
        })
        .catch(() => {
          // Keep the last known rate if config refresh fails transiently.
        });
    };

    loadRate();
    const interval = window.setInterval(loadRate, 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setSidebarIdrAvailable(0);
      setSidebarUsdcBalance(0);
      return;
    }

    void synchronizeAuthenticatedAccount(walletAddress)
      .then(async (profile) => {
        if (cancelled) {
          return;
        }
        setSidebarIdrAvailable(Math.trunc(profile.idrAvailable));
        try {
          const balances = await fetchOnchainBalances();
          const usdc = Number(balances.usdcFormatted);
          if (!cancelled && Number.isFinite(usdc)) {
            setSidebarUsdcBalance(usdc);
          }
        } catch {
          // Use IDR balance alone if onchain balance fails transiently.
        }
      })
      .catch(() => {
        // Keep last known estimate.
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, walletAddress]);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        setMenuOpen(false);
      }
    }

    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const closeSidebar = () => setSidebarOpen(false);
  const identity =
    user?.email ??
    (primaryWallet?.address
      ? `${primaryWallet.address.slice(0, 6)}...${primaryWallet.address.slice(-4)}`
      : 'Account');
  const shortIdentity = identity.includes('@')
    ? identity.split('@')[0]
    : identity;

  if (!user) {
    return (
      <main className="landing-page">
        <section className="landing-card">
          <img src={logoUrl} alt="INDORAX" className="landing-logo" />
          <p className="landing-description">
            Get Connected
          </p>
          <div className="landing-connect">
            <DynamicWidget
              innerButtonComponent={
                <button type="button" className="landing-login-button">
                  Log in
                </button>
              }
            />
          </div>
        </section>
      </main>
    );
  }

  return (
    <div
      className={[
        'app-shell',
        bannerVisible ? 'has-promo-banner' : '',
        sidebarCollapsed ? 'sidebar-is-collapsed' : ''
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {bannerVisible && (
        <div className="promo-banner" role="region" aria-label="Pengumuman">
          <span className="promo-banner-text">
            <span className="promo-icon" aria-hidden="true">🎁</span>
            Konversi instan USDC ↔ IDR di jaringan OP Sepolia dengan biaya 0%!
          </span>
          <button
            type="button"
            className="promo-close"
            aria-label="Tutup pengumuman"
            onClick={() => setBannerVisible(false)}
          >
            ×
          </button>
        </div>
      )}

      <header className="top-header">
        <button
          type="button"
          className="mobile-menu-button"
          aria-label="Open navigation"
          onClick={() => setSidebarOpen(true)}
        >
          <span />
          <span />
          <span />
        </button>

        <div className="header-actions">
          <div className="header-rate" title="Kurs USDC saat ini">
            <img src={usdcLogoUrl} alt="USDC" className="usdc-mark-img" />
            <span>1 USDC = {idrPerUsdc.toLocaleString('id-ID')} IDR</span>
          </div>

          <Link to="/wallet" className="header-btn header-wallet-btn">
            Wallet
          </Link>

          <Link
            to="/account"
            className="header-btn header-icon-btn"
            aria-label="Notifikasi & Akun"
            title="Informasi Akun"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm6-6v-5a6 6 0 1 0-12 0v5l-2 2v1h16v-1l-2-2Z" />
            </svg>
          </Link>

          <div className="header-btn header-lang-btn" title="Bahasa Indonesia">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
            </svg>
            <span>ID</span>
            <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="m6 8 4 4 4-4" />
            </svg>
          </div>

          <div className="header-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="header-btn header-menu-btn"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <span>Menu</span>
              <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="m6 8 4 4 4-4" />
              </svg>
            </button>

            {menuOpen && (
              <div className="header-dropdown" role="menu">
                <Link
                  to="/funds"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Beli / Jual USDC Instan
                </Link>
                <Link
                  to="/crypto-pay"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Crypto Pay (QR)
                </Link>
                <Link
                  to="/deposit-withdrawal"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Deposit / Withdrawal
                </Link>
                <Link
                  to="/history"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Riwayat Transaksi
                </Link>
                <Link
                  to="/wallet"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Wallet
                </Link>
                <Link
                  to="/account"
                  className="header-dropdown-item"
                  onClick={() => setMenuOpen(false)}
                >
                  Account
                </Link>
                <div className="header-dropdown-divider" />
                <button
                  type="button"
                  className="header-dropdown-item header-dropdown-logout"
                  onClick={() => {
                    setMenuOpen(false);
                    void handleLogOut();
                  }}
                >
                  Log out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <aside className={sidebarOpen ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-brand">
          <Link to="/funds" className="sidebar-logo-link" onClick={closeSidebar}>
            <img src={logoUrl} alt="INDORAX" />
          </Link>

          <button
            type="button"
            className="sidebar-toggle-desktop"
            aria-label="Toggle sidebar"
            onClick={() => setSidebarCollapsed((prev) => !prev)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>

          <button
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={closeSidebar}
          >
            ×
          </button>
        </div>

        <div className="account-summary">
          <div className="account-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
              <circle cx="12" cy="8.5" r="4" />
              <path d="M4.5 20.5c0-4 3.5-6.5 7.5-6.5s7.5 2.5 7.5 6.5" />
            </svg>
          </div>
          <div className="account-meta">
            <strong title={identity}>{shortIdentity}</strong>
            <div className="account-estimate-label">
              <span>Estimasi Nilai Aset</span>
              <button
                type="button"
                className="estimate-eye-btn"
                aria-label={hideAssetEstimate ? 'Tampilkan saldo' : 'Sembunyikan saldo'}
                onClick={() => setHideAssetEstimate((prev) => !prev)}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
                  <circle cx="12" cy="12" r="2.5" />
                </svg>
              </button>
            </div>
            <div className="account-estimate-value">
              {hideAssetEstimate
                ? '•••••• IDR'
                : `${estimatedTotalIdr.toLocaleString('id-ID')} IDR`}
            </div>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <NavLink className={navClass} to="/wallet" onClick={closeSidebar}>
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
                <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h12A2.5 2.5 0 0 1 20 6.5V8h-5.5A2.5 2.5 0 0 0 12 10.5v3a2.5 2.5 0 0 0 2.5 2.5H20v1.5a2.5 2.5 0 0 1-2.5 2.5h-12A2.5 2.5 0 0 1 3 17.5v-11Zm11.5 3.5H21v4h-6.5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Zm1.5 2a1 1 0 1 0 0 0.01V12Z" />
              </svg>
            </span>
            <span className="nav-label">Wallet</span>
          </NavLink>

          <NavLink className={navClass} to="/funds" onClick={closeSidebar}>
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 16V4m0 0L3 8m4-4 4 4M17 8v12m0 0 4-4m-4 4-4-4" transform="rotate(90 12 12)" />
              </svg>
            </span>
            <span className="nav-label">Beli / Jual USDC Instan</span>
          </NavLink>

          <NavLink
            className={navClass}
            to="/crypto-pay"
            onClick={closeSidebar}
          >
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h3v3h-3zM20 14v2M17 20h4M20 18v3" />
              </svg>
            </span>
            <span className="nav-label">Crypto Pay (QR)</span>
          </NavLink>

          <NavLink
            className={navClass}
            to="/deposit-withdrawal"
            onClick={closeSidebar}
          >
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3v18M7 8l5-5 5 5M7 16l5 5 5-5" />
              </svg>
            </span>
            <span className="nav-label">Deposit / Withdrawal</span>
          </NavLink>

          <NavLink className={navClass} to="/history" onClick={closeSidebar}>
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
            <span className="nav-label">Riwayat Transaksi</span>
          </NavLink>

          <NavLink className={navClass} to="/account" onClick={closeSidebar}>
            <span className="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
                <path d="M12 2 4 5v6c0 5.25 3.4 10.15 8 11.5 4.6-1.35 8-6.25 8-11.5V5l-8-3Zm0 5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm0 10.2c-2 0-3.8-1-4.8-2.55.02-1.6 3.2-2.45 4.8-2.45s4.78.85 4.8 2.45A5.8 5.8 0 0 1 12 17.2Z" />
              </svg>
            </span>
            <span className="nav-label">Account</span>
          </NavLink>
        </nav>

        {user && (
          <button
            type="button"
            className="sidebar-logout"
            onClick={() => void handleLogOut()}
          >
            Log out
          </button>
        )}
      </aside>

      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="Close navigation"
          onClick={closeSidebar}
        />
      )}

      <main className="content">
        <Suspense fallback={<p className="status-message">Memuat halaman...</p>}>
          <Routes>
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="/funds" element={<FundsPage />} />
            <Route path="/crypto-pay" element={<CryptoPaymentPage />} />
            <Route
              path="/deposit-withdrawal"
              element={<DepositWithdrawalPage />}
            />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="*" element={<Navigate replace to="/funds" />} />
          </Routes>
        </Suspense>
      </main>

      <div className="floating-help-wrap">
        {helpOpen && (
          <div className="floating-help-popover" role="dialog" aria-label="Bantuan INDORAX">
            <div className="floating-help-header">
              <strong>Bantuan INDORAX</strong>
              <button
                type="button"
                aria-label="Tutup bantuan"
                onClick={() => setHelpOpen(false)}
              >
                ×
              </button>
            </div>
            <p>
              Gunakan halaman <strong>Beli / Jual USDC Instan</strong> untuk menukar IDR dan USDC secara langsung di jaringan OP Sepolia tanpa biaya transaksi (0%).
            </p>
            <p>
              Untuk mengecek alamat wallet dan detail kontrak token, buka halaman <Link to="/wallet" onClick={() => setHelpOpen(false)}>Wallet</Link>.
            </p>
          </div>
        )}
        <button
          type="button"
          className="floating-help-btn"
          onClick={() => setHelpOpen((prev) => !prev)}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
          </svg>
          <span>Bantuan</span>
        </button>
      </div>
    </div>
  );
}
