import { useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import {
  DynamicWidget,
  useDynamicContext
} from '@dynamic-labs/sdk-react-core';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import { fetchApiConfig } from './auth/api';
import { AccountPage } from './pages/AccountPage';
import { FundsPage } from './pages/FundsPage';
import { WalletPage } from './pages/WalletPage';
import logoUrl from './assets/images/indorax-logo.png';

const navClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'sidebar-link sidebar-link-active' : 'sidebar-link';

export function App() {
  const { user, primaryWallet, handleLogOut } = useDynamicContext();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [idrPerUsdc, setIdrPerUsdc] = useState<number>(
    INDORAXX_CONFIG.conversion.idrPerUsdc
  );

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

  const closeSidebar = () => setSidebarOpen(false);
  const identity =
    user?.email ??
    (primaryWallet?.address
      ? `${primaryWallet.address.slice(0, 6)}...${primaryWallet.address.slice(-4)}`
      : 'Account');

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
    <div className="app-shell">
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

        <div className="header-rate">
          <span className="usdc-mark">$</span>
          <span>1 USDC = {idrPerUsdc.toLocaleString('id-ID')} IDR</span>
        </div>

      </header>

      <aside className={sidebarOpen ? 'sidebar sidebar-open' : 'sidebar'}>
        <div className="sidebar-brand">
          <img src={logoUrl} alt="INDORAX" />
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
            {identity.slice(0, 1).toUpperCase()}
          </div>
          <div>
            <strong>{identity}</strong>
            <span>INDORAX account</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <NavLink className={navClass} to="/wallet" onClick={closeSidebar}>
            <span className="nav-icon">◉</span>
            Wallet
          </NavLink>

          <NavLink className={navClass} to="/funds" onClick={closeSidebar}>
            <span className="nav-icon">⇄</span>
            Funds
          </NavLink>

          <NavLink className={navClass} to="/account" onClick={closeSidebar}>
            <span className="nav-icon">●</span>
            Account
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
        <Routes>
          <Route path="/wallet" element={<WalletPage />} />
          <Route path="/funds" element={<FundsPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="*" element={<Navigate replace to="/wallet" />} />
        </Routes>
      </main>
    </div>
  );
}
