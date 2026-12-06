import { useEffect, useRef, useState } from 'react';
import {
  DynamicWidget,
  useDynamicContext,
  useWalletDelegation
} from '@dynamic-labs/sdk-react-core';
import type {
  SynchronizedProfile
} from '../auth/api';
import {
  synchronizeAuthenticatedAccount
} from '../auth/api';

export function AccountPage() {
  const { user, primaryWallet, sdkHasLoaded, handleLogOut } =
    useDynamicContext();
  const isAuthenticated = Boolean(user);
  const walletAddress = primaryWallet?.address ?? null;
  const {
    delegatedAccessEnabled,
    getWalletsDelegatedStatus,
    initDelegationProcess
  } = useWalletDelegation();

  const [account, setAccount] = useState<SynchronizedProfile | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const delegationPromptStarted = useRef(false);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated || !walletAddress) {
      setAccount(null);
      setApiError(null);
      return;
    }

    void synchronizeAuthenticatedAccount(walletAddress)
      .then((result) => {
        if (!cancelled) {
          setAccount(result);
          setApiError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setApiError(
            error instanceof Error ? error.message : 'Account verification failed'
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, walletAddress]);

  useEffect(() => {
    if (
      !account ||
      account.role !== 'OWNER' ||
      !delegatedAccessEnabled ||
      delegationPromptStarted.current
    ) {
      return;
    }

    const ownerWallet = getWalletsDelegatedStatus().find(
      (wallet) =>
        wallet.address.toLowerCase() ===
        primaryWallet?.address.toLowerCase()
    );

    if (!ownerWallet || ownerWallet.status === 'delegated') {
      return;
    }

    delegationPromptStarted.current = true;
    void initDelegationProcess()
      .catch((error: unknown) => {
        delegationPromptStarted.current = false;
        console.error(
          'Owner delegation prompt failed',
          error
        );
      });
  }, [
    account,
    delegatedAccessEnabled,
    getWalletsDelegatedStatus,
    initDelegationProcess,
    primaryWallet?.address
  ]);

  if (!sdkHasLoaded) {
    return <p className="status-message">Loading account...</p>;
  }

  if (!user) {
    return (
      <section>
        <div className="page-heading">
          <p className="page-kicker">INDORAX</p>
          <h1>Account</h1>
          <p>Sign in to access your wallet and balances.</p>
        </div>

        <article className="account-panel">
          <DynamicWidget />
        </article>
      </section>
    );
  }

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Account</h1>
        <p>Manage your identity and wallet connection.</p>
      </div>

      <article className="account-panel">
        <div className="detail-row">
          <span>Email</span>
          <strong>{user.email ?? 'Not provided'}</strong>
        </div>

        <div className="detail-row">
          <span>Wallet address</span>
          <code>{primaryWallet?.address ?? 'Wallet unavailable'}</code>
        </div>

        <div className="detail-row">
          <span>Network</span>
          <strong>OP Sepolia</strong>
        </div>

        <div className="detail-row">
          <span>Account role</span>
          <strong>{account?.role ?? 'Synchronizing...'}</strong>
        </div>

        <div className="detail-row">
          <span>User ID</span>
          <code>
            {account?.dynamicUserId ??
              (apiError ? `Verification failed: ${apiError}` : 'Verifying...')}
          </code>
        </div>

        <button
          type="button"
          className="secondary-button"
          onClick={() => void handleLogOut()}
        >
          Log out
        </button>
      </article>
    </section>
  );
}
