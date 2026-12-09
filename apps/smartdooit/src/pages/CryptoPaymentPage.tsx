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
  XopayApiError,
  type XopayPaymentResolution,
  type XopayPaymentResult,
  type XopayWallet,
  xopayApi
} from '../auth/xopay';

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
  const [wallet, setWallet] = useState<XopayWallet | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qr, setQr] = useState('');
  const [resolution, setResolution] =
    useState<XopayPaymentResolution | null>(null);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [receipt, setReceipt] = useState<XopayPaymentResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let token: string | null;
    try {
      token = xopayApi.getSessionToken();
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
    void xopayApi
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
          sessionError instanceof XopayApiError &&
          sessionError.status === 401
        ) {
          try {
            xopayApi.logout();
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
      const account = await xopayApi.login(username.trim(), password);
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
      const result = await xopayApi.resolveQr(scannedQr);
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
      const result = await xopayApi.pay(qr, pin, enteredAmount);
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
      xopayApi.logout();
      setWallet(null);
      resetPayment();
      setError('');
    } catch (logoutError) {
      setError(getErrorMessage(logoutError));
    }
  }

  if (restoringSession) {
    return (
      <section className="crypto-pay-page">
        <p className="status-message">Memeriksa sesi XoPay...</p>
      </section>
    );
  }

  if (!xopayApi.configured) {
    return (
      <section className="crypto-pay-page">
        <header className="crypto-pay-header">
          <p>INDORAX · XoPay</p>
          <h1>Crypto Pay</h1>
        </header>
        <div className="crypto-pay-card">
          <p className="crypto-pay-error">
            VITE_XOPAY_API_URL belum dikonfigurasi. Atur URL API XoPay
            hosted-dev sebelum menggunakan Scan &amp; Bayar.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="crypto-pay-page">
      <header className="crypto-pay-header">
        <div>
          <p>INDORAX · XoPay</p>
          <h1>Crypto Pay</h1>
        </div>
        {wallet ? (
          <div className="crypto-pay-account">
            <span>{wallet.displayName} · @{wallet.username}</span>
            <button type="button" className="crypto-pay-link" onClick={handleLogout}>
              Keluar dari XoPay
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
        <form className="crypto-pay-card" onSubmit={handleLogin}>
          <h2>Masuk ke akun XoPay</h2>
          <p className="crypto-pay-note">
            Gunakan akun XoPay untuk membayar dari saldo IDR XoPay.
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
          <button type="submit" disabled={busy}>
            {busy ? 'Memproses...' : 'Masuk'}
          </button>
        </form>
      ) : receipt ? (
        <div className="crypto-pay-card crypto-pay-result">
          <h2>Pembayaran Berhasil</h2>
          <p className="crypto-pay-success">
            Pembayaran telah diproses oleh XoPay.
          </p>
          <dl>
            <div>
              <dt>Nominal</dt>
              <dd>{formatIdr(receipt.transaction.amount)}</dd>
            </div>
            <div>
              <dt>Kepada</dt>
              <dd>
                {receipt.payee.displayName} (@{receipt.payee.username})
              </dd>
            </div>
            <div>
              <dt>ID transaksi</dt>
              <dd>{receipt.transaction.id}</dd>
            </div>
          </dl>
          <button type="button" onClick={resetPayment}>
            Kembali ke Scan &amp; Bayar
          </button>
        </div>
      ) : resolution ? (
        <form className="crypto-pay-card" onSubmit={handlePay}>
          <h2>Konfirmasi Pembayaran</h2>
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
          <button type="submit" disabled={busy}>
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
        <div className="crypto-pay-card">
          <XopayQrScanner
            enabled={!busy}
            onDetected={(scannedQr) => void handleQrDetected(scannedQr)}
            onError={handleScanError}
          />
          <p className="crypto-pay-note">
            Arahkan kamera belakang ke QR merchant XoPay.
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
          <p>Saldo XoPay</p>
          <strong>{formatIdr(wallet.balance)}</strong>
          <button
            type="button"
            onClick={() => {
              setError('');
              setCameraOpen(true);
            }}
          >
            Scan &amp; Bayar
          </button>
        </div>
      )}
    </section>
  );
}
