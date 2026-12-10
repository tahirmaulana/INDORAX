import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent
} from 'react';
import '../styles.css';
import {
  BrowserQRCodeReader,
  type IScannerControls
} from '@zxing/browser';
import {
  CryptoPayApiError,
  type CryptoPayPaymentResolution,
  type CryptoPayPaymentResult,
  type CryptoPayWallet,
  cryptoPayApi
} from '../api/client';
import { ConversionSellForm } from './ConversionSellForm';
import { ConversionBuyForm } from './ConversionBuyForm';
import { PspDepositForm } from './PspDepositForm';
import { PspWithdrawalForm } from './PspWithdrawalForm';

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

function XopayQrScanner({
  enabled,
  onDetected,
  onError
}: {
  enabled: boolean;
  onDetected: (qr: string) => void;
  onError: (message: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const onDetectedRef = useRef(onDetected);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onDetectedRef.current = onDetected;
    onErrorRef.current = onError;
  }, [onDetected, onError]);

  useEffect(() => {
    if (!enabled) {
      controlsRef.current?.stop();
      controlsRef.current = null;
      return;
    }

    let disposed = false;
    let detected = false;
    let stream: MediaStream | null = null;
    let controls: IScannerControls | null = null;
    const reader = new BrowserQRCodeReader();

    async function startScanner(): Promise<void> {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        onErrorRef.current(
          'Kamera memerlukan HTTPS atau localhost dan dukungan browser.'
        );
        return;
      }

      const video = videoRef.current;
      if (!video) {
        onErrorRef.current('Pratinjau kamera belum tersedia.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia(
          {
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 }
            }
          }
        );

        if (disposed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        video.srcObject = stream;
        controls = await reader.decodeFromVideoElement(
          video,
          (result) => {
            const qr = result?.getText().trim();
            if (!qr || detected || disposed) {
              return;
            }
            detected = true;
            controls?.stop();
            controlsRef.current = null;
            onDetectedRef.current(qr);
          }
        );

        if (disposed) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
      } catch (error) {
        if (!disposed) {
          onErrorRef.current(
            error instanceof Error &&
              error.name === 'NotAllowedError'
              ? 'Izin kamera ditolak. Izinkan kamera di browser lalu coba lagi.'
              : 'Kamera tidak dapat digunakan. Periksa izin kamera browser.'
          );
        }
      }
    }

    void startScanner();

    return () => {
      disposed = true;
      controls?.stop();
      controlsRef.current?.stop();
      controlsRef.current = null;
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
      if (videoRef.current?.srcObject === stream) {
        videoRef.current.srcObject = null;
      }
    };
  }, [enabled]);

  return (
    <div className="crypto-pay-camera">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-label="Pratinjau kamera pemindai QR"
      />
      <div className="crypto-pay-scan-overlay" aria-hidden="true">
        <div className="crypto-pay-scan-frame" />
        <span>Arahkan kamera ke QR XoPay</span>
      </div>
    </div>
  );
}

export function CryptoPaymentPage() {
  const [wallet, setWallet] = useState<CryptoPayWallet | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qr, setQr] = useState('');
  const [resolution, setResolution] =
    useState<CryptoPayPaymentResolution | null>(null);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [receipt, setReceipt] = useState<CryptoPayPaymentResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sellFlowOpen, setSellFlowOpen] = useState(false);
  const [withdrawalFlowOpen, setWithdrawalFlowOpen] = useState(false);
  const [buyFlowOpen, setBuyFlowOpen] = useState(false);
  const [depositFlowOpen, setDepositFlowOpen] = useState(false);

  useEffect(() => {
    let token: string | null;
    try {
      token = cryptoPayApi.getSessionToken();
    } catch (sessionError) {
      setError(getErrorMessage(sessionError));
      setRestoringSession(false);
      return;
    }
    if (!token) {
      setRestoringSession(false);
      return;
    }

    let active = true;
    void cryptoPayApi
      .getWallet(token)
      .then((account) => {
        if (active) {
          setWallet(account);
        }
      })
      .catch((sessionError: unknown) => {
        if (!active) {
          return;
        }
        if (
          sessionError instanceof CryptoPayApiError &&
          sessionError.status === 401
        ) {
          try {
            cryptoPayApi.logout();
          } catch (storageError) {
            setError(getErrorMessage(storageError));
          }
          return;
        }
        setError(getErrorMessage(sessionError));
      })
      .finally(() => {
        if (active) {
          setRestoringSession(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const handleScanError = useCallback((message: string) => {
    setCameraOpen(false);
    setError(message);
  }, []);

  const resetPayment = useCallback(() => {
    setCameraOpen(false);
    setQr('');
    setResolution(null);
    setAmount('');
    setPin('');
    setReceipt(null);
    setError('');
  }, []);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{8}$/.test(password)) {
      setError('Password XoPay harus terdiri dari 8 digit.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const account = await cryptoPayApi.login(username.trim(), password);
      setWallet(account);
      setPassword('');
    } catch (loginError) {
      setError(getErrorMessage(loginError));
    } finally {
      setBusy(false);
    }
  }

  async function handleQrDetected(scannedQr: string): Promise<void> {
    setCameraOpen(false);
    setBusy(true);
    setError('');
    try {
      const result = await cryptoPayApi.resolveQr(scannedQr);
      if (result.paymentIntent.payee.username === wallet?.username) {
        setError('QR milik akun sendiri tidak dapat dibayar.');
        return;
      }
      setQr(scannedQr);
      setResolution(result);
      if (result.paymentIntent.amount !== null) {
        setAmount(String(result.paymentIntent.amount));
      }
    } catch (resolveError) {
      setError(getErrorMessage(resolveError));
    } finally {
      setBusy(false);
    }
  }

  async function handlePay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resolution || !qr) {
      return;
    }

    const fixedAmount = resolution.paymentIntent.amount;
    const enteredAmount =
      fixedAmount === null
        ? Number.parseInt(amount.replace(/\D/g, ''), 10)
        : undefined;
    if (
      fixedAmount === null &&
      (!Number.isSafeInteger(enteredAmount) || (enteredAmount ?? 0) <= 0)
    ) {
      setError('Masukkan nominal pembayaran yang valid.');
      return;
    }
    if (!/^\d{8}$/.test(pin)) {
      setError('PIN transaksi harus terdiri dari 8 digit.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const result = await cryptoPayApi.pay(qr, pin, enteredAmount);
      setReceipt(result);
      setPin('');
    } catch (payError) {
      setError(getErrorMessage(payError));
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  function handleLogout(): void {
    try {
      cryptoPayApi.logout();
      setWallet(null);
      setSellFlowOpen(false);
      setWithdrawalFlowOpen(false);
      setBuyFlowOpen(false);
      setDepositFlowOpen(false);
      resetPayment();
      setError('');
    } catch (logoutError) {
      setError(getErrorMessage(logoutError));
    }
  }

  const handleSellSessionExpired = useCallback(() => {
    try {
      cryptoPayApi.logout();
    } catch (logoutError) {
      setError(getErrorMessage(logoutError));
    }
    setWallet(null);
    setSellFlowOpen(false);
    setWithdrawalFlowOpen(false);
    setBuyFlowOpen(false);
    setDepositFlowOpen(false);
    setError('Sesi XoPay berakhir. Silakan masuk kembali.');
  }, []);

  if (restoringSession) {
    return (
      <section className="crypto-pay-page">
        <p className="status-message">Memeriksa sesi XoPay...</p>
      </section>
    );
  }

  if (!cryptoPayApi.configured) {
    return (
      <section className="crypto-pay-page">
        <header className="crypto-pay-header">
          <div className="crypto-pay-title-group">
            <p className="crypto-pay-eyebrow">INDORAX / XOPAY</p>
            <h1>Crypto Pay</h1>
            <p className="crypto-pay-subtitle">
              Bayar tagihan dengan saldo IDR XoPay.
            </p>
          </div>
        </header>
        <div className="crypto-pay-card">
          <p className="crypto-pay-error">
            VITE_SMARTDOOIT_API_URL belum dikonfigurasi. Atur URL API SmartDooit
            sebelum menggunakan Scan &amp; Bayar.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="crypto-pay-page">
      <header className="crypto-pay-header">
        <div className="crypto-pay-title-group">
          <p className="crypto-pay-eyebrow">INDORAX / XOPAY</p>
          <h1>Crypto Pay</h1>
          <p className="crypto-pay-subtitle">
            Bayar tagihan dengan saldo IDR XoPay.
          </p>
        </div>
        {wallet ? (
          <div className="crypto-pay-account">
            <div className="crypto-pay-account-avatar" aria-hidden="true">
              {wallet.displayName.slice(0, 1).toUpperCase()}
            </div>
            <div className="crypto-pay-account-info">
              <span className="crypto-pay-account-label">Akun XoPay</span>
              <strong>{wallet.displayName}</strong>
              <span>@{wallet.username}</span>
            </div>
            <button
              type="button"
              className="crypto-pay-link"
              onClick={handleLogout}
            >
              Keluar
            </button>
          </div>
        ) : null}
      </header>

      {error ? (
        <p className="crypto-pay-error" role="alert">
          {error}
        </p>
      ) : null}

      {!wallet ? (
        <form
          className="crypto-pay-card crypto-pay-login"
          onSubmit={handleLogin}
        >
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">AKUN PEMBAYARAN</span>
            <h2>Masuk ke XoPay</h2>
          </div>
          <p className="crypto-pay-note">
            Hubungkan akun XoPay untuk membayar tagihan menggunakan saldo IDR.
          </p>
          <label htmlFor="xopay-username">Username XoPay</label>
          <input
            id="xopay-username"
            autoComplete="username"
            autoCapitalize="none"
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          <label htmlFor="xopay-password">Password</label>
          <input
            id="xopay-password"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={8}
            required
            value={password}
            onChange={(event) =>
              setPassword(event.target.value.replace(/\D/g, '').slice(0, 8))
            }
          />
          <button
            type="submit"
            className="crypto-pay-primary"
            disabled={busy}
          >
            {busy ? 'Memproses...' : 'Masuk'}
          </button>
        </form>
      ) : sellFlowOpen ? (
        <ConversionSellForm
          onBack={() => setSellFlowOpen(false)}
          onSessionExpired={handleSellSessionExpired}
        />
      ) : withdrawalFlowOpen ? (
        <PspWithdrawalForm
          onBack={() => setWithdrawalFlowOpen(false)}
          onSessionExpired={handleSellSessionExpired}
        />
      ) : buyFlowOpen ? (
        <ConversionBuyForm
          onBack={() => setBuyFlowOpen(false)}
          onSessionExpired={handleSellSessionExpired}
        />
      ) : depositFlowOpen ? (
        <PspDepositForm
          onBack={() => setDepositFlowOpen(false)}
          onSessionExpired={handleSellSessionExpired}
        />
      ) : receipt ? (
        <div className="crypto-pay-card crypto-pay-result">
          <div className="crypto-pay-result-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="m6 12.5 4 4L18.5 8"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div className="crypto-pay-result-heading">
            <span className="crypto-pay-step">TRANSAKSI SELESAI</span>
            <h2>Pembayaran berhasil</h2>
            <p className="crypto-pay-success">
              Pembayaran telah diproses dengan aman melalui XoPay.
            </p>
          </div>
          <div className="crypto-pay-receipt">
            <div className="crypto-pay-receipt-amount">
              <span>Total dibayar</span>
              <strong>{formatIdr(receipt.transaction.amount)}</strong>
            </div>
            <dl>
              <div>
                <dt>Penerima</dt>
                <dd>
                  {receipt.payee.displayName} (@{receipt.payee.username})
                </dd>
              </div>
              <div>
                <dt>ID transaksi</dt>
                <dd>{receipt.transaction.id}</dd>
              </div>
            </dl>
          </div>
          <button
            type="button"
            className="crypto-pay-primary"
            onClick={resetPayment}
          >
            Scan pembayaran berikutnya
          </button>
        </div>
      ) : resolution ? (
        <form
          className="crypto-pay-card crypto-pay-confirmation"
          onSubmit={handlePay}
        >
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">KONFIRMASI</span>
            <h2>Periksa pembayaran</h2>
          </div>
          <dl>
            <div>
              <dt>Dari</dt>
              <dd>{wallet.displayName} (@{wallet.username})</dd>
            </div>
            <div>
              <dt>Kepada</dt>
              <dd>
                {resolution.paymentIntent.payee.displayName} (@
                {resolution.paymentIntent.payee.username})
              </dd>
            </div>
          </dl>
          {resolution.paymentIntent.amount === null ? (
            <>
              <label htmlFor="xopay-amount">Nominal (Rp)</label>
              <input
                id="xopay-amount"
                inputMode="numeric"
                required
                value={amount}
                onChange={(event) =>
                  setAmount(event.target.value.replace(/\D/g, ''))
                }
              />
            </>
          ) : (
            <div className="crypto-pay-fixed-amount">
              <span>Nominal</span>
              <strong>{formatIdr(resolution.paymentIntent.amount)}</strong>
            </div>
          )}
          <label htmlFor="xopay-pin">PIN transaksi</label>
          <input
            id="xopay-pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={8}
            required
            value={pin}
            onChange={(event) =>
              setPin(event.target.value.replace(/\D/g, '').slice(0, 8))
            }
          />
          <p className="crypto-pay-note">
            PIN dikirim langsung ke API XoPay untuk memproses pembayaran.
          </p>
          <button
            type="submit"
            className="crypto-pay-primary"
            disabled={busy}
          >
            {busy ? 'Memproses...' : 'Bayar Sekarang'}
          </button>
          <button
            type="button"
            className="crypto-pay-secondary"
            onClick={resetPayment}
            disabled={busy}
          >
            Batalkan
          </button>
        </form>
      ) : cameraOpen ? (
        <div className="crypto-pay-card crypto-pay-scan-card">
          <XopayQrScanner
            enabled={!busy}
            onDetected={(scannedQr) => void handleQrDetected(scannedQr)}
            onError={handleScanError}
          />
          <p className="crypto-pay-note">
            Posisikan QR di dalam bingkai. Pemindaian dilakukan langsung oleh
            kamera perangkat.
          </p>
          <button
            type="button"
            className="crypto-pay-secondary"
            onClick={() => setCameraOpen(false)}
            disabled={busy}
          >
            Batal
          </button>
        </div>
      ) : (
        <div className="crypto-pay-card crypto-pay-home">
          <div className="crypto-pay-balance-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="M4 7.5A2.5 2.5 0 0 1 6.5 5H20v14H6.5A2.5 2.5 0 0 1 4 16.5v-9Z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
              <path
                d="M4 8h13M16 12h4"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <circle cx="16" cy="12" r="0.8" fill="currentColor" />
            </svg>
          </div>
          <p className="crypto-pay-home-label">Saldo XoPay</p>
          <strong className="crypto-pay-home-balance">
            {formatIdr(wallet.balance)}
          </strong>
          <p className="crypto-pay-note">
            Pindai QR tagihan XoPay untuk melanjutkan pembayaran.
          </p>
          <button
            type="button"
            className="crypto-pay-primary"
            onClick={() => {
              setError('');
              setCameraOpen(true);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3m-8 0H5a1 1 0 0 1-1-1v-3"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M8 8h3v3H8zm5 5h3v3h-3zm0-5h1m-6 8H8"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            <span>Scan &amp; Bayar</span>
          </button>
          <button
            type="button"
            className="crypto-pay-secondary"
            disabled={busy}
            onClick={() => {
              setError('');
              setSellFlowOpen(true);
            }}
          >
            Conversions Sell
          </button>
          <button
            type="button"
            className="crypto-pay-secondary"
            disabled={busy}
            onClick={() => {
              setError('');
              setWithdrawalFlowOpen(true);
            }}
          >
            PSP Withdrawal
          </button>
          <button
            type="button"
            className="crypto-pay-secondary"
            disabled={busy}
            onClick={() => {
              setError('');
              setBuyFlowOpen(true);
            }}
          >
            Conversions Buy
          </button>
          <button
            type="button"
            className="crypto-pay-secondary"
            disabled={busy}
            onClick={() => {
              setError('');
              setDepositFlowOpen(true);
            }}
          >
            PSP Deposit
          </button>
          <span className="crypto-pay-home-hint">
            Hanya QR tagihan XoPay yang didukung
          </span>
        </div>
      )}
    </section>
  );
}
