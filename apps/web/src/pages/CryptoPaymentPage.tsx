import { useCallback, useEffect, useRef, useState } from 'react';
import { useDynamicContext } from '@dynamic-labs/sdk-react-core';
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser';
import {
  createPublicClient,
  defineChain,
  http,
  type Address,
  type Hex
} from 'viem';
import {
  confirmCryptoPaymentLock,
  createCryptoPayment,
  failCryptoPayment,
  fetchCryptoPayment,
  fetchCryptoPaymentHistory,
  type CryptoPaymentRecord
} from '../auth/api';
import { signAndReportCryptoLock } from './cryptoPayFlow';

const approvalAbi = [
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  }
] as const;

const lockAbi = [
  {
    type: 'function',
    name: 'lock',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 't',
        type: 'tuple',
        components: [
          { name: 'paymentId', type: 'bytes32' },
          { name: 'termsHash', type: 'bytes32' },
          { name: 'protocolTermsHash', type: 'bytes32' },
          { name: 'protocolVersion', type: 'bytes32' },
          { name: 'contractVersion', type: 'bytes32' },
          { name: 'asset', type: 'address' },
          { name: 'assetDecimals', type: 'uint8' },
          { name: 'grossLockedAssetAmount', type: 'uint256' },
          { name: 'fiatAmount', type: 'uint256' },
          { name: 'fundingWallet', type: 'address' },
          { name: 'assetReleaseRecipient', type: 'address' },
          { name: 'refundRecipient', type: 'address' },
          { name: 'pspSigner', type: 'address' },
          { name: 'daspResolutionSigner', type: 'address' },
          { name: 'authorizationPolicyVersion', type: 'bytes32' },
          { name: 'customerAuthorizationCommitment', type: 'bytes32' },
          { name: 'reorgRiskBearer', type: 'bytes32' },
          { name: 'destinationCommitment', type: 'bytes32' },
          { name: 'evidenceSchemaVersion', type: 'bytes32' },
          { name: 'executionTermsHash', type: 'bytes32' },
          { name: 'fundingExpiresAt', type: 'uint64' },
          { name: 'paymentExpiresAt', type: 'uint64' },
          { name: 'longStopAt', type: 'uint64' },
          { name: 'emergencyExitAt', type: 'uint64' },
          { name: 'nonce', type: 'uint256' }
        ]
      },
      { name: 'fundingSignature', type: 'bytes' }
    ],
    outputs: []
  }
] as const;

const statusLabels: Record<CryptoPaymentRecord['status'], string> = {
  CHECKOUT_PENDING: 'Menunggu PIN XoPay',
  AWAITING_LOCK: 'Menyiapkan otorisasi DASP',
  LOCK_PENDING: 'Menunggu lock USDC',
  CREDIT_PENDING: 'Menunggu kredit IDR XoPay',
  PAYOUT_PENDING: 'Menunggu pembayaran merchant',
  COMPLETED: 'Pembayaran berhasil',
  FAILED: 'Pembayaran gagal'
};

function isTerminal(payment: CryptoPaymentRecord): boolean {
  return payment.status === 'COMPLETED' || payment.status === 'FAILED';
}

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function formatUsdcAtomic(amount: string): string {
  const atomic = BigInt(amount);
  const whole = (atomic / 1_000_000n).toLocaleString('id-ID');
  const fraction = (atomic % 1_000_000n)
    .toString()
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${whole}${fraction ? `,${fraction}` : ''} USDC`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Crypto Pay tidak dapat diproses.';
}

function getCameraErrorMessage(error: unknown): string {
  if (!window.isSecureContext) {
    return 'Pemindaian kamera memerlukan koneksi HTTPS.';
  }
  if (error instanceof Error) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return 'Izin kamera ditolak. Izinkan akses kamera di browser lalu coba lagi.';
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return 'Kamera tidak ditemukan pada perangkat ini.';
    }
    if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
      return 'Kamera sedang digunakan aplikasi lain.';
    }
  }
  return 'Kamera tidak dapat dibuka. Periksa izin kamera lalu coba lagi.';
}

function getPendingLockHash(paymentId: string): string {
  try {
    return window.sessionStorage.getItem(`crypto-pay-lock:${paymentId}`) ?? '';
  } catch {
    return '';
  }
}

function savePendingLockHash(paymentId: string, hash: string): void {
  try {
    window.sessionStorage.setItem(`crypto-pay-lock:${paymentId}`, hash);
  } catch {
    return;
  }
}

function clearPendingLockHash(paymentId: string): void {
  try {
    window.sessionStorage.removeItem(`crypto-pay-lock:${paymentId}`);
  } catch {
    return;
  }
}

function buildFundingTerms(terms: Record<string, string>) {
  const numericFields = new Set([
    'assetDecimals',
    'grossLockedAssetAmount',
    'fiatAmount',
    'fundingExpiresAt',
    'paymentExpiresAt',
    'longStopAt',
    'emergencyExitAt',
    'nonce'
  ]);
  return Object.fromEntries(
    Object.entries(terms).map(([key, value]) => [
      key,
      numericFields.has(key) ? BigInt(value) : value
    ])
  );
}

export function CryptoPaymentPage() {
  const { user, primaryWallet } = useDynamicContext();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [payment, setPayment] = useState<CryptoPaymentRecord | null>(null);
  const [pendingLockHash, setPendingLockHash] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pollingRef = useRef(false);
  const checkoutWindowRef = useRef<Window | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const scannerControlsRef = useRef<IScannerControls | null>(null);

  const startCheckout = useCallback(async (qr: string): Promise<void> => {
    if (!qr.trim()) {
      setError('QR tidak valid.');
      return;
    }
    if (!primaryWallet) {
      setError('Hubungkan wallet Dynamic untuk melanjutkan Crypto Pay.');
      return;
    }

    setBusy(true);
    setCameraOpen(false);
    setError('');
    try {
      const created = await createCryptoPayment(
        { qr: qr.trim() },
        crypto.randomUUID()
      );
      setPayment(created);
    } catch (createError) {
      setError(getErrorMessage(createError));
    } finally {
      setBusy(false);
    }
  }, [primaryWallet]);

  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    const scannedQr = currentUrl.searchParams.get('cryptoPayQr');
    if (!scannedQr) {
      return;
    }
    currentUrl.searchParams.delete('cryptoPayQr');
    window.history.replaceState(
      window.history.state,
      '',
      `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
    );
    void startCheckout(scannedQr);
  }, [startCheckout]);

  useEffect(() => {
    if (!user) {
      return;
    }
    let cancelled = false;
    void fetchCryptoPaymentHistory()
      .then((payments) => {
        if (!cancelled) {
          const pending = payments.find((item) => !isTerminal(item));
          if (pending) {
            setPayment(pending);
          }
        }
      })
      .catch((historyError: unknown) => {
        if (!cancelled) {
          setError(getErrorMessage(historyError));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!cameraOpen || payment || !user) {
      return;
    }
    let cancelled = false;
    let controls: IScannerControls | null = null;
    const reader = new BrowserQRCodeReader();
    const startScanning = async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera access requires HTTPS and browser media support.');
        }
        const video = cameraVideoRef.current;
        if (!video) {
          throw new Error('Camera preview is unavailable.');
        }
        controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: { facingMode: { ideal: 'environment' } }
          },
          video,
          (result, _scanError, scanControls) => {
            if (!result || cancelled) {
              return;
            }
            const scannedQr = result.getText().trim();
            if (!scannedQr) {
              return;
            }
            scanControls.stop();
            controls?.stop();
            setCameraOpen(false);
            setError('');
            void startCheckout(scannedQr);
          }
        );
        scannerControlsRef.current = controls;
        if (cancelled) {
          controls.stop();
          scannerControlsRef.current = null;
        }
      } catch (cameraError) {
        if (!cancelled) {
          setCameraOpen(false);
          setError(getCameraErrorMessage(cameraError));
        }
      }
    };
    void startScanning();
    return () => {
      cancelled = true;
      controls?.stop();
      scannerControlsRef.current?.stop();
      scannerControlsRef.current = null;
    };
  }, [cameraOpen, payment, startCheckout, user]);

  useEffect(() => {
    if (!payment || !isTerminal(payment)) {
      return;
    }
    const checkoutWindow = checkoutWindowRef.current;
    if (checkoutWindow && !checkoutWindow.closed) {
      checkoutWindow.close();
    }
    checkoutWindowRef.current = null;
  }, [payment?.status]);

  useEffect(() => {
    if (payment?.status !== 'LOCK_PENDING') {
      setPendingLockHash('');
      return;
    }
    setPendingLockHash(getPendingLockHash(payment.id));
  }, [payment?.id, payment?.status]);

  useEffect(() => {
    if (!payment || isTerminal(payment) || busy) {
      return;
    }
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (pollingRef.current) {
        return;
      }
      pollingRef.current = true;
      void fetchCryptoPayment(payment.id)
        .then((updated) => {
          if (!cancelled) {
            setPayment(updated);
            setError('');
          }
        })
        .catch((statusError: unknown) => {
          if (!cancelled) {
            setError(getErrorMessage(statusError));
          }
        })
        .finally(() => {
          pollingRef.current = false;
        });
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [payment?.id, payment?.status, busy]);

  function openHostedCheckout(url: string): void {
    const checkoutWindow = window.open('about:blank', '_blank');
    if (!checkoutWindow) {
      setError('Popup diblokir. Izinkan popup untuk membuka hosted checkout XoPay.');
      return;
    }
    checkoutWindow.opener = null;
    checkoutWindowRef.current = checkoutWindow;
    checkoutWindow.location.href = url;
  }

  async function performUsdcLock(): Promise<void> {
    const activePayment = payment;
    const fundingAuthorization = activePayment?.fundingAuthorization;
    if (!activePayment || !fundingAuthorization || !primaryWallet) {
      return;
    }
    const chainId = Number(fundingAuthorization.chainId);
    if (
      !Number.isSafeInteger(chainId) ||
      chainId !== activePayment.network.chainId ||
      !/^https:\/\//.test(activePayment.network.rpcUrl)
    ) {
      setError('Konfigurasi chain DOOIT tidak valid atau tidak cocok dengan otorisasi.');
      return;
    }
    const chain = defineChain({
      id: chainId,
      name: activePayment.network.name,
      nativeCurrency: {
        name: 'Ether',
        symbol: 'ETH',
        decimals: 18
      },
      rpcUrls: {
        default: { http: [activePayment.network.rpcUrl] }
      }
    });
    const publicClient = createPublicClient({
      chain,
      transport: http(activePayment.network.rpcUrl)
    });
    setBusy(true);
    setError('');
    try {
      const hash = await signAndReportCryptoLock(
        async () => {
          const savedHash =
            pendingLockHash ||
            getPendingLockHash(activePayment.id);
          if (savedHash) {
            const retryHash = savedHash as Hex;
            const retryReceipt = await publicClient.waitForTransactionReceipt({
              hash: retryHash
            });
            if (retryReceipt.status !== 'success') {
              throw Object.assign(new Error('DOOIT USDC lock transaction reverted.'), {
                transactionHash: retryHash,
                reverted: true
              });
            }
            return retryHash;
          }
          if (
            primaryWallet.address.toLowerCase() !==
            fundingAuthorization.fundingTerms.fundingWallet.toLowerCase()
          ) {
            throw new Error('Wallet Dynamic harus sama dengan wallet pendanaan DOOIT.');
          }
          const currentNetwork = await primaryWallet.getNetwork();
          if (
            String(currentNetwork) !== String(chainId) &&
            !String(currentNetwork).endsWith(`:${chainId}`)
          ) {
            await primaryWallet.switchNetwork(chainId);
          }
          if (
            !('getWalletClient' in primaryWallet) ||
            typeof primaryWallet.getWalletClient !== 'function'
          ) {
            throw new Error('Wallet Dynamic tidak mendukung transaksi EVM.');
          }
          const walletClient = await primaryWallet.getWalletClient(String(chainId));
          if (!('writeContract' in walletClient)) {
            throw new Error('Wallet Dynamic tidak mendukung penulisan kontrak.');
          }
          const token = fundingAuthorization.fundingTerms.asset as Address;
          const escrow = fundingAuthorization.contractAddress as Address;
          const atomicAmount = BigInt(
            fundingAuthorization.fundingTerms.grossLockedAssetAmount
          );
          const approvalHash = await walletClient.writeContract({
            address: token,
            abi: approvalAbi,
            functionName: 'approve',
            args: [escrow, atomicAmount],
            account: primaryWallet.address as Address,
            chain
          });
          const approvalReceipt = await publicClient.waitForTransactionReceipt({
            hash: approvalHash as Hex
          });
          if (approvalReceipt.status !== 'success') {
            throw new Error('USDC approval transaction failed.');
          }

          const lockHash = await walletClient.writeContract({
            address: escrow,
            abi: lockAbi,
            functionName: 'lock',
            args: [
              buildFundingTerms(fundingAuthorization.fundingTerms) as never,
              fundingAuthorization.fundingSignature as Hex
            ],
            account: primaryWallet.address as Address,
            chain
          });
          setPendingLockHash(lockHash);
          savePendingLockHash(activePayment.id, lockHash);
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: lockHash
          });
          if (receipt.status !== 'success') {
            throw Object.assign(new Error('DOOIT USDC lock transaction reverted.'), {
              transactionHash: lockHash,
              reverted: true
            });
          }
          return lockHash;
        },
        async (transactionHash) => {
          const locked = await confirmCryptoPaymentLock(
            activePayment.id,
            transactionHash
          );
          clearPendingLockHash(activePayment.id);
          setPendingLockHash('');
          setPayment(locked);
        },
        async (reason, transactionHash) => {
          const failed = await failCryptoPayment(
            activePayment.id,
            reason,
            transactionHash
          );
          setPayment(failed);
        }
      );
      if (hash) {
        setError('');
      }
    } catch (lockError) {
      setError(getErrorMessage(lockError));
    } finally {
      setBusy(false);
    }
  }

  async function cancelRejectedPayment(): Promise<void> {
    if (!payment) {
      return;
    }
    if (pendingLockHash || getPendingLockHash(payment.id)) {
      setError('Transaksi lock sudah dikirim. Tunggu receipt sebelum membatalkan.');
      return;
    }
    setBusy(true);
    try {
      setPayment(await failCryptoPayment(payment.id, 'WALLET_REJECTED'));
    } catch (failureError) {
      setError(getErrorMessage(failureError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="crypto-pay-page">
      <header className="crypto-pay-header">
        <h1>Crypto Pay</h1>
      </header>

      {!payment && (
        <div className="crypto-pay-card">
          {!cameraOpen ? (
            <button
              type="button"
              onClick={() => {
                setError('');
                setCameraOpen(true);
              }}
              disabled={busy}
            >
              {busy ? 'Memproses QR…' : 'Pindai QR dengan kamera'}
            </button>
          ) : (
            <>
              <video
                ref={cameraVideoRef}
                className="crypto-pay-camera-preview"
                autoPlay
                muted
                playsInline
                aria-label="Pratinjau kamera pemindai QR"
              />
              <button
                className="crypto-pay-secondary"
                type="button"
                onClick={() => setCameraOpen(false)}
              >
                Tutup kamera
              </button>
            </>
          )}
        </div>
      )}

      {payment && (
        <div className="crypto-pay-card">
          {payment.status === 'CHECKOUT_PENDING' ? (
            <section className="crypto-pay-confirmation">
              <h2>Konfirmasi Pembayaran</h2>
              <dl>
                <div>
                  <dt>Dari</dt>
                  <dd>{user?.email ?? primaryWallet?.address ?? 'Wallet Dynamic'}</dd>
                </div>
                <div>
                  <dt>Kepada</dt>
                  <dd>
                    <strong>{payment.merchant?.displayName ?? 'Merchant XoPay'}</strong>
                    {payment.merchant?.username && (
                      <span>@{payment.merchant.username}</span>
                    )}
                  </dd>
                </div>
                <div className="crypto-pay-confirmation-amount">
                  <dt>Nominal</dt>
                  <dd>{formatIdr(payment.amount)}</dd>
                </div>
                <div className="crypto-pay-confirmation-amount">
                  <dt>USDC yang akan digunakan</dt>
                  <dd>{formatUsdcAtomic(payment.assetAmountAtomic)}</dd>
                </div>
                <div>
                  <dt>Kurs aktif</dt>
                  <dd>
                    1 USDC = {payment.rateIdrPerUsdc.toLocaleString('id-ID')} IDR
                  </dd>
                </div>
              </dl>
              {payment.checkoutUrl && (
                <button
                  className="crypto-pay-button"
                  type="button"
                  onClick={() => openHostedCheckout(payment.checkoutUrl!)}
                >
                  Bayar Sekarang
                </button>
              )}
            </section>
          ) : (
            <>
              <div className="crypto-pay-status">
                <span>Status</span>
                <strong>{statusLabels[payment.status]}</strong>
              </div>
              <dl>
                <div><dt>Nominal merchant</dt><dd>{formatIdr(payment.amount)}</dd></div>
                <div><dt>USDC yang digunakan</dt><dd>{formatUsdcAtomic(payment.assetAmountAtomic)}</dd></div>
                {payment.paymentId && <div><dt>DOOIT payment</dt><dd>{payment.paymentId}</dd></div>}
                {payment.lockTransactionHash && <div><dt>Lock receipt</dt><dd>{payment.lockTransactionHash}</dd></div>}
              </dl>
            </>
          )}

          {payment.status === 'LOCK_PENDING' && payment.fundingAuthorization && (
            <>
              <p className="crypto-pay-note">
                Dynamic akan meminta persetujuan USDC dan lock pada kontrak DOOIT. Jika signing ditolak, pembayaran langsung gagal dan tidak ada kredit atau payout.
              </p>
              <button type="button" onClick={() => void performUsdcLock()} disabled={busy}>
                {busy
                  ? 'Menunggu konfirmasi blockchain…'
                  : pendingLockHash
                    ? 'Lanjutkan konfirmasi lock'
                    : 'Lock USDC dengan Dynamic'}
              </button>
              <button className="crypto-pay-secondary" type="button" onClick={() => void cancelRejectedPayment()} disabled={busy || Boolean(pendingLockHash)}>
                Batalkan
              </button>
            </>
          )}
          {(payment.status === 'CREDIT_PENDING' || payment.status === 'PAYOUT_PENDING') && (
            <p className="crypto-pay-note">
              {payment.status === 'CREDIT_PENDING'
                ? 'USDC lock telah dikonfirmasi. Menunggu transfer owner Indorax ke saldo XoPay berstatus COMPLETED; payout merchant belum dijalankan.'
                : 'Transfer kredit XoPay selesai. Menunggu konfirmasi payout merchant dan fakta DOOIT.'}
            </p>
          )}
          {payment.status === 'COMPLETED' && (
            <p className="crypto-pay-success">Pembayaran berhasil dikonfirmasi oleh XoPay dan DOOIT.</p>
          )}
          {payment.status === 'FAILED' && (
            <p className="crypto-pay-error">Pembayaran gagal: {payment.failureReason ?? 'Unknown error'}</p>
          )}
          <button
            className="crypto-pay-secondary"
            type="button"
            onClick={() => {
              setPayment(null);
              setError('');
            }}
            disabled={busy || !isTerminal(payment)}
          >
            Crypto Pay baru
          </button>
        </div>
      )}

      {error && <p className="crypto-pay-error" role="alert">{error}</p>}
    </section>
  );
}
