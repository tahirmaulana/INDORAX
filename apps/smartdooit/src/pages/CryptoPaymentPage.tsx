import {
  getAuthToken,
  useDynamicContext
} from '@dynamic-labs/sdk-react-core';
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
  type CryptoPayConversionRecord,
  type CryptoPayGpnDebitPaymentStatus,
  type CryptoPayPaymentResolution,
  type CryptoPayPaymentResult,
  type CryptoPayPspRecord,
  type CryptoPayWallet,
  cryptoPayApi
} from '../api/client';
import {
  ConversionSellForm,
  type QrisSellOptions
} from './ConversionSellForm';
import { ConversionBuyForm } from './ConversionBuyForm';
import { PspDepositForm } from './PspDepositForm';
import {
  PspWithdrawalForm,
  type QrisWithdrawalOptions
} from './PspWithdrawalForm';
import {
  formatUsdcAtomicInput,
  getQrisConservativeRate,
  minimumUsdcAtomicForNetIdr,
  parseQrisFlow,
  estimateNetIdrAtRate,
  type QrisFlowState
} from './qrisFlow';

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Terjadi kesalahan.';
}

function parseIdrInput(value: string): number | null {
  const amount = Number.parseInt(value.replace(/\D/g, ''), 10);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function getQrisSellPreview(
  flow: QrisFlowState
): { amount: string; estimatedNetIdr: number } | null {
  const paymentAmount =
    flow.paymentAmount ?? parseIdrInput(flow.amountInput);
  const conservativeRate = getQrisConservativeRate(flow.rateSnapshot);
  if (paymentAmount === null || conservativeRate === null) {
    return null;
  }

  const amountAtomic = minimumUsdcAtomicForNetIdr(
    paymentAmount,
    flow.rateSnapshot,
    flow.sellTaxBps,
    flow.tokenDecimals
  );
  if (amountAtomic === null) {
    return null;
  }

  const estimatedNetIdr = estimateNetIdrAtRate(
    amountAtomic,
    conservativeRate,
    flow.sellTaxBps,
    flow.tokenDecimals
  );
  if (
    estimatedNetIdr === null ||
    estimatedNetIdr > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }

  return {
    amount: formatUsdcAtomicInput(amountAtomic, flow.tokenDecimals),
    estimatedNetIdr: Number(estimatedNetIdr)
  };
}

function getQrisStorageKey(walletId: string): string {
  return `smartdooit:qris-flow:${walletId}`;
}

interface QrisReceipt {
  result: CryptoPayPaymentResult;
  sellTransactionHashes: string[];
  paymentMethod: 'QRIS' | 'GPN_DEBIT';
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
  const { primaryWallet } = useDynamicContext();
  const [wallet, setWallet] = useState<CryptoPayWallet | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [qrisCameraOpen, setQrisCameraOpen] = useState(false);
  const [qrisFlowMode, setQrisFlowMode] =
    useState<QrisFlowState['mode']>('CLASSIC');
  const [qr, setQr] = useState('');
  const [resolution, setResolution] =
    useState<CryptoPayPaymentResolution | null>(null);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [receipt, setReceipt] = useState<CryptoPayPaymentResult | null>(null);
  const [qrisReceipt, setQrisReceipt] = useState<QrisReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qrisProcessError, setQrisProcessError] = useState('');
  const [qrisAutoSubmitAttempt, setQrisAutoSubmitAttempt] = useState(0);
  const [sellFlowOpen, setSellFlowOpen] = useState(false);
  const [withdrawalFlowOpen, setWithdrawalFlowOpen] = useState(false);
  const [buyFlowOpen, setBuyFlowOpen] = useState(false);
  const [depositFlowOpen, setDepositFlowOpen] = useState(false);
  const [qrisFlow, setQrisFlow] = useState<QrisFlowState | null>(null);
  const qrisFlowRef = useRef<QrisFlowState | null>(null);
  const [gpnDebitCardLast4, setGpnDebitCardLast4] = useState<string | null>(
    null
  );
  const gpnDebitPollInFlight = useRef(false);
  const [qrisPin, setQrisPin] = useState('');
  const [qrisCheckingPayment, setQrisCheckingPayment] = useState(false);
  const recoveredPaymentReference = useRef<string | null>(null);

  function persistQrisFlow(next: QrisFlowState | null): void {
    if (!wallet) {
      throw new Error('Masuk ke XoPay sebelum melanjutkan flow QRIS.');
    }

    try {
      const key = getQrisStorageKey(wallet.id);
      if (next) {
        window.localStorage.setItem(key, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(key);
      }
    } catch (storageError) {
      throw new Error(
        'Status flow QRIS tidak dapat disimpan di browser.',
        { cause: storageError }
      );
    }

    qrisFlowRef.current = next;
    setQrisFlow(next);
  }

  function updateQrisFlow(
    update: (current: QrisFlowState) => QrisFlowState
  ): boolean {
    const current = qrisFlowRef.current;
    if (!current) {
      setError('Flow QRIS tidak tersedia. Mulai pemindaian QR kembali.');
      return false;
    }

    try {
      persistQrisFlow(update(current));
      return true;
    } catch (storageError) {
      setError(getErrorMessage(storageError));
      return false;
    }
  }

  useEffect(() => {
    qrisFlowRef.current = null;
    setQrisFlow(null);
    if (!wallet) {
      return;
    }

    try {
      const raw = window.localStorage.getItem(getQrisStorageKey(wallet.id));
      if (!raw) {
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      const restored = parseQrisFlow(parsed);
      qrisFlowRef.current = restored;
      setQrisFlow(restored);
    } catch (storageError) {
      setError(
        `Flow QRIS tersimpan tidak dapat dipulihkan: ${getErrorMessage(storageError)}`
      );
    }
  }, [wallet?.id]);

  useEffect(() => {
    if (
      qrisFlow?.stage !== 'PAYMENT' ||
      !qrisFlow.paymentSubmitted ||
      recoveredPaymentReference.current === qrisFlow.paymentReference
    ) {
      return;
    }

    recoveredPaymentReference.current = qrisFlow.paymentReference;
    void checkQrisPaymentStatus(qrisFlow.paymentReference, true);
  }, [
    qrisFlow?.stage,
    qrisFlow?.paymentSubmitted,
    qrisFlow?.paymentReference
  ]);

  useEffect(() => {
    if (qrisFlow?.stage !== 'PAYMENT') {
      return;
    }

    const expiresAt = Date.parse(
      qrisFlow.resolution.paymentIntent.expiresAt
    );
    const timeout = window.setTimeout(() => {
      const current = qrisFlowRef.current;
      if (current?.paymentReference !== qrisFlow.paymentReference) {
        return;
      }
      if (current.paymentSubmitted) {
        setError(
          current.paymentMethod === 'GPN_DEBIT'
            ? 'Tagihan telah kedaluwarsa. Periksa status pembayaran sebelum melakukan tindakan lain.'
            : 'QR telah kedaluwarsa. Periksa status pembayaran sebelum melakukan tindakan lain.'
        );
      } else {
        updateQrisFlow((flow) => ({ ...flow, stage: 'EXPIRED' }));
      }
    }, Math.max(0, expiresAt - Date.now()));

    return () => window.clearTimeout(timeout);
  }, [
    qrisFlow?.stage,
    qrisFlow?.paymentSubmitted,
    qrisFlow?.paymentReference,
    qrisFlow?.resolution.paymentIntent.expiresAt
  ]);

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

  useEffect(() => {
    if (!qrisReceipt) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setQrisReceipt(null);
      setQrisProcessError('');
      resetPayment();
    }, 5_000);

    return () => window.clearTimeout(timeout);
  }, [qrisReceipt, resetPayment]);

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

  const startCryptoPayFlow = useCallback(
    async (
      result: CryptoPayPaymentResolution,
      options: {
        paymentMethod: 'QRIS' | 'GPN_DEBIT';
        mode?: 'CLASSIC' | 'ONE_BUTTON';
        qr?: string;
        paymentReference?: string;
        gpnDebitCardLast4?: string;
      }
    ): Promise<void> => {
      if (!wallet) {
        throw new Error('Masuk ke XoPay sebelum melanjutkan Crypto Pay.');
      }
      const dynamicToken = getAuthToken();
      if (!dynamicToken) {
        throw new Error('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      }

      const [
        conversionConfig,
        pendingConversions,
        pendingWithdrawals
      ] = await Promise.all([
        cryptoPayApi.getConversionConfig(dynamicToken),
        cryptoPayApi.getPendingConversions(dynamicToken),
        cryptoPayApi.getPendingPspWithdrawals(dynamicToken)
      ]);
      if (result.paymentIntent.payee.username === wallet.username) {
        throw new Error('Tagihan milik akun sendiri tidak dapat dibayar.');
      }
      if (
        pendingConversions.some(
          (conversion) =>
            conversion.direction === 'USDC_TO_IDR' &&
            (conversion.status === 'PENDING' ||
              conversion.status === 'PROCESSING')
        )
      ) {
        throw new Error(
          'Selesaikan atau pulihkan sell USDC sebelumnya sebelum memulai pembayaran.'
        );
      }
      if (
        pendingWithdrawals.some(
          (withdrawal) =>
            withdrawal.status === 'PENDING' ||
            withdrawal.status === 'PROCESSING'
        )
      ) {
        throw new Error(
          'Selesaikan atau pulihkan withdrawal sebelumnya sebelum memulai pembayaran.'
        );
      }
      if (
        getQrisConservativeRate(
          conversionConfig.conversion.idrPerUsdc
        ) === null ||
        conversionConfig.conversion.sellTaxBps < 0 ||
        conversionConfig.conversion.sellTaxBps >= 10_000
      ) {
        throw new Error('Kurs atau pajak sell belum valid.');
      }

      const fixedAmount = result.paymentIntent.amount;
      const flow: QrisFlowState = {
        version: 1,
        mode: options.mode ?? 'ONE_BUTTON',
        paymentMethod: options.paymentMethod,
        gpnDebitCardLast4: options.gpnDebitCardLast4 ?? null,
        sellConfirmationRequired: false,
        stage: 'RESOLVED',
        qr: options.qr ?? '',
        resolution: result,
        amountInput: fixedAmount === null ? '' : String(fixedAmount),
        paymentAmount: fixedAmount,
        rateSnapshot: conversionConfig.conversion.idrPerUsdc,
        rateSnapshotAt: conversionConfig.conversion.snapshotAt,
        tokenDecimals: conversionConfig.token.decimals,
        sellTaxBps: conversionConfig.conversion.sellTaxBps,
        sellAmount: '',
        sellIdempotencyKey: window.crypto.randomUUID(),
        sellSubmitted: false,
        netProceedsIdr: 0,
        completedSellIds: [],
        sellTransactionHashes: [],
        withdrawalIdempotencyKey: window.crypto.randomUUID(),
        withdrawalSubmitted: false,
        paymentReference:
          options.paymentReference ?? window.crypto.randomUUID(),
        paymentSubmitted: false
      };

      try {
        window.localStorage.setItem(
          getQrisStorageKey(wallet.id),
          JSON.stringify(flow)
        );
      } catch (storageError) {
        throw new Error(
          'Status flow Crypto Pay tidak dapat disimpan di browser.',
          { cause: storageError }
        );
      }
      qrisFlowRef.current = flow;
      setQrisFlow(flow);
    },
    [wallet?.id, wallet?.username]
  );

  useEffect(() => {
    if (!wallet) {
      setGpnDebitCardLast4(null);
      return;
    }

    let active = true;
    void cryptoPayApi
      .getGpnDebitCard()
      .then(({ card }) => {
        if (active) {
          setGpnDebitCardLast4(
            card?.status === 'ACTIVE' ? card.last4 : null
          );
        }
      })
      .catch((cardError: unknown) => {
        if (active) {
          setError(
            `Detail CryptoPay Debit Card belum dapat dimuat: ${getErrorMessage(cardError)}`
          );
        }
      });

    return () => {
      active = false;
    };
  }, [wallet?.id]);

  useEffect(() => {
    if (
      !wallet ||
      qrisFlow ||
      qrisFlowRef.current ||
      qrisReceipt ||
      resolution ||
      busy
    ) {
      return;
    }

    let active = true;
    let timeout: number | null = null;
    const pollForGpnDebitRequest = async () => {
      if (gpnDebitPollInFlight.current) {
        timeout = window.setTimeout(
          () => void pollForGpnDebitRequest(),
          3_000
        );
        return;
      }

      gpnDebitPollInFlight.current = true;
      try {
        const { request } = await cryptoPayApi.resolveGpnDebitRequest({});
        if (!active) {
          return;
        }
        if (request?.status === 'PENDING') {
          await startCryptoPayFlow(
            { paymentIntent: request.paymentIntent },
            {
              paymentMethod: 'GPN_DEBIT',
              paymentReference: request.paymentReference,
              gpnDebitCardLast4: request.card.last4
            }
          );
          return;
        }
      } catch (pollError: unknown) {
        if (active) {
          setError(
            `Permintaan CryptoPay Debit Card belum dapat dimuat: ${getErrorMessage(pollError)}`
          );
        }
      } finally {
        gpnDebitPollInFlight.current = false;
      }

      if (active) {
        timeout = window.setTimeout(
          () => void pollForGpnDebitRequest(),
          3_000
        );
      }
    };

    void pollForGpnDebitRequest();
    return () => {
      active = false;
      if (timeout !== null) {
        window.clearTimeout(timeout);
      }
    };
  }, [
    wallet?.id,
    qrisFlow?.paymentReference,
    qrisReceipt,
    resolution,
    busy,
    startCryptoPayFlow
  ]);

  async function handleQrisQrDetected(scannedQr: string): Promise<void> {
    setQrisCameraOpen(false);
    setBusy(true);
    setQrisProcessError('');
    setError('');
    try {
      const dynamicToken = getAuthToken();
      if (!dynamicToken) {
        throw new Error('Sesi Dynamic tidak tersedia. Hubungkan wallet kembali.');
      }

      const result = await cryptoPayApi.resolveQrisQr(scannedQr);
      await startCryptoPayFlow(result, {
        paymentMethod: 'QRIS',
        mode: qrisFlowMode,
        qr: scannedQr
      });
    } catch (resolveError: unknown) {
      setError(getErrorMessage(resolveError));
    } finally {
      setBusy(false);
    }
  }

  function handleQrisAmountChange(amountInput: string): void {
    updateQrisFlow((current) => ({
      ...current,
      amountInput,
      paymentAmount:
        current.resolution.paymentIntent.amount ??
        parseIdrInput(amountInput),
      sellAmount: ''
    }));
    setError('');
  }

  function reportQrisProcessError(message: string): void {
    if (qrisFlowRef.current?.mode === 'ONE_BUTTON') {
      setQrisProcessError(message);
      return;
    }
    setError(message);
  }

  function retryQrisCurrentStep(): void {
    const flow = qrisFlowRef.current;
    if (!flow) {
      setQrisProcessError('Flow Pay with QRIS tidak tersedia. Mulai ulang dari menu.');
      return;
    }

    if (flow.stage === 'SELL' && flow.sellConfirmationRequired) {
      const remainingIdr = Math.max(
        0,
        (flow.paymentAmount ?? 0) - flow.netProceedsIdr
      );
      const minimumAmountAtomic = minimumUsdcAtomicForNetIdr(
        remainingIdr,
        flow.rateSnapshot,
        flow.sellTaxBps,
        flow.tokenDecimals
      );
      if (minimumAmountAtomic === null) {
        setQrisProcessError('Kebutuhan sell USDC belum dapat dihitung. Coba pindai QR kembali.');
        return;
      }
      const updated = updateQrisFlow((current) => ({
        ...current,
        sellConfirmationRequired: false,
        sellAmount:
          current.sellAmount ||
          formatUsdcAtomicInput(
            minimumAmountAtomic,
            current.tokenDecimals
          ),
        sellSubmitted: false
      }));
      if (!updated) {
        return;
      }
    }

    setQrisProcessError('');
    setQrisAutoSubmitAttempt((attempt) => attempt + 1);
  }

  async function handleStartQrisSell(): Promise<void> {
    const flow = qrisFlowRef.current;
    if (!flow) {
      setError('Flow QRIS tidak tersedia. Pindai QR kembali.');
      return;
    }
    if (flow.mode === 'ONE_BUTTON' && !/^\d{8}$/.test(qrisPin)) {
      setError('PIN transaksi harus terdiri dari 8 digit.');
      return;
    }

    const paymentAmount =
      flow.resolution.paymentIntent.amount ?? parseIdrInput(flow.amountInput);
    if (paymentAmount === null) {
      setError('Masukkan nominal pembayaran QR yang valid.');
      return;
    }
    if (Date.now() >= Date.parse(flow.resolution.paymentIntent.expiresAt)) {
      try {
        persistQrisFlow({ ...flow, stage: 'EXPIRED', paymentAmount });
        setError(
          flow.paymentMethod === 'GPN_DEBIT'
            ? 'Tagihan telah kedaluwarsa. Muat tagihan baru untuk memulai.'
            : 'QR sudah kedaluwarsa. Pindai QR baru untuk memulai.'
        );
      } catch (storageError) {
        setError(getErrorMessage(storageError));
      }
      return;
    }

    const remainingIdr = Math.max(0, paymentAmount - flow.netProceedsIdr);
    const minAmountAtomic = minimumUsdcAtomicForNetIdr(
      remainingIdr,
      flow.rateSnapshot,
      flow.sellTaxBps,
      flow.tokenDecimals
    );
    if (minAmountAtomic === null) {
      setError('Kurs atau pajak sell belum valid untuk menghitung kebutuhan QRIS.');
      return;
    }

    const initialAmount =
      flow.sellAmount ||
      formatUsdcAtomicInput(minAmountAtomic, flow.tokenDecimals);
    if (flow.mode === 'ONE_BUTTON') {
      const dynamicToken = getAuthToken();
      if (!dynamicToken || !primaryWallet?.address) {
        setError('Hubungkan wallet Dynamic untuk melanjutkan Pay with QRIS.');
        return;
      }

      setBusy(true);
      setError('');
      try {
        const authorization = {
          authorizationId: flow.paymentReference,
          paymentIntentId: flow.resolution.paymentIntent.id,
          amount: paymentAmount,
          payeeUsername: flow.resolution.paymentIntent.payee.username,
          expectedUsdcAmountAtomic: minAmountAtomic.toString(),
          rateSnapshot: flow.rateSnapshot,
          snapshotAt: flow.rateSnapshotAt,
          walletAddress: primaryWallet.address
        };
        if (flow.paymentMethod === 'GPN_DEBIT') {
          await cryptoPayApi.authorizeGpnDebit(
            dynamicToken,
            authorization
          );
        } else {
          await cryptoPayApi.authorizeQris(dynamicToken, authorization);
        }
      } catch (authorizationError: unknown) {
        setError(getErrorMessage(authorizationError));
        setBusy(false);
        return;
      }
    }

    try {
      persistQrisFlow({
        ...flow,
        stage: 'SELL',
        paymentAmount,
        sellAmount: initialAmount,
        sellIdempotencyKey: window.crypto.randomUUID(),
        sellSubmitted: false
      });
      setError('');
    } catch (storageError) {
      setError(getErrorMessage(storageError));
    } finally {
      if (flow.mode === 'ONE_BUTTON') {
        setBusy(false);
      }
    }
  }

  function handleQrisSellSettled(
    conversion: CryptoPayConversionRecord
  ): void {
    const flow = qrisFlowRef.current;
    if (!flow || flow.completedSellIds.includes(conversion.id)) {
      return;
    }

    if (conversion.status === 'FAILED') {
      const remainingIdr = Math.max(
        0,
        (flow.paymentAmount ?? 0) - flow.netProceedsIdr
      );
      const minimumAmountAtomic = minimumUsdcAtomicForNetIdr(
        remainingIdr,
        flow.rateSnapshot,
        flow.sellTaxBps,
        flow.tokenDecimals
      );
      const failureMessage =
        conversion.failureReason ??
        'Sell Pay with QRIS gagal. Periksa status sebelum mencoba kembali.';
      updateQrisFlow((current) => ({
        ...current,
        sellConfirmationRequired: true,
        sellAmount:
          minimumAmountAtomic === null
            ? ''
            : formatUsdcAtomicInput(
                minimumAmountAtomic,
                current.tokenDecimals
              ),
        sellIdempotencyKey: window.crypto.randomUUID(),
        sellSubmitted: false
      }));
      reportQrisProcessError(failureMessage);
      return;
    }
    if (conversion.status !== 'COMPLETED' || conversion.idrAmount === null) {
      return;
    }

    let netProceeds: bigint;
    try {
      netProceeds =
        BigInt(conversion.idrAmount) - BigInt(conversion.taxAmountIdr);
    } catch (conversionError) {
      reportQrisProcessError(
        `Nominal hasil sell tidak valid: ${getErrorMessage(conversionError)}`
      );
      return;
    }
    if (
      netProceeds < 0n ||
      netProceeds > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      reportQrisProcessError(
        'Hasil net sell QRIS berada di luar rentang nominal yang didukung.'
      );
      return;
    }

    const totalNetIdr =
      flow.netProceedsIdr + Number(netProceeds);
    if (!Number.isSafeInteger(totalNetIdr)) {
      reportQrisProcessError('Akumulasi hasil sell QRIS tidak valid.');
      return;
    }

    const completedSellIds = [...flow.completedSellIds, conversion.id];
    const sellTransactionHashes =
      conversion.sourceTransactionHash &&
      /^0x[0-9a-f]{64}$/i.test(conversion.sourceTransactionHash) &&
      !flow.sellTransactionHashes.includes(conversion.sourceTransactionHash)
        ? [...flow.sellTransactionHashes, conversion.sourceTransactionHash]
        : flow.sellTransactionHashes;
    if (flow.paymentAmount !== null && totalNetIdr >= flow.paymentAmount) {
      updateQrisFlow((current) => ({
        ...current,
        stage: 'WITHDRAWAL',
        sellConfirmationRequired: false,
        netProceedsIdr: totalNetIdr,
        completedSellIds,
        sellTransactionHashes
      }));
      setQrisProcessError('');
      setError('');
      return;
    }

    const remainingIdr =
      (flow.paymentAmount ?? 0) - totalNetIdr;
    const minimumAmountAtomic = minimumUsdcAtomicForNetIdr(
      remainingIdr,
      flow.rateSnapshot,
      flow.sellTaxBps,
      flow.tokenDecimals
    );
    if (minimumAmountAtomic === null) {
      reportQrisProcessError('Kebutuhan sell tambahan untuk QRIS tidak dapat dihitung.');
      return;
    }

    updateQrisFlow((current) => ({
      ...current,
      stage: 'SELL',
      sellConfirmationRequired: true,
      netProceedsIdr: totalNetIdr,
      completedSellIds,
      sellTransactionHashes,
      sellAmount: formatUsdcAtomicInput(
        minimumAmountAtomic,
        flow.tokenDecimals
      ),
      sellIdempotencyKey: window.crypto.randomUUID(),
      sellSubmitted: false
    }));
    reportQrisProcessError(
      `Hasil net sell ${formatIdr(totalNetIdr)} belum menutup nominal QR ${formatIdr(flow.paymentAmount ?? 0)}.`
    );
  }

  function handleQrisSellSubmitStarted(): void {
    const flow = qrisFlowRef.current;
    if (!flow) {
      throw new Error('Flow QRIS tidak tersedia.');
    }
    persistQrisFlow({ ...flow, sellSubmitted: true });
    setQrisProcessError('');
  }

  function handleQrisSellBack(): void {
    updateQrisFlow((current) => ({
      ...current,
      stage: 'RESOLVED'
    }));
  }

  function handleQrisSellAmountChange(sellAmount: string): void {
    updateQrisFlow((current) => ({
      ...current,
      sellAmount
    }));
  }

  function handleQrisWithdrawalSubmitStarted(): void {
    const flow = qrisFlowRef.current;
    if (!flow) {
      throw new Error('Flow QRIS tidak tersedia.');
    }
    persistQrisFlow({ ...flow, withdrawalSubmitted: true });
    setQrisProcessError('');
  }

  function handleQrisWithdrawalCompleted(
    withdrawal: CryptoPayPspRecord
  ): void {
    const flow = qrisFlowRef.current;
    if (!flow || withdrawal.status !== 'COMPLETED') {
      return;
    }
    if (withdrawal.amount !== flow.netProceedsIdr) {
      reportQrisProcessError(
        'Nominal withdrawal berbeda dari hasil net sell QRIS. Periksa riwayat sebelum melanjutkan.'
      );
      return;
    }
    updateQrisFlow((current) => ({
      ...current,
      stage: 'PAYMENT'
    }));
    setQrisProcessError('');
    setError('');
    if (flow.mode === 'ONE_BUTTON') {
      if (/^\d{8}$/.test(qrisPin)) {
        void processQrisPayment(qrisPin);
      } else {
        setQrisPin('');
        setError('Masukkan kembali PIN untuk menyelesaikan pembayaran QRIS.');
      }
    } else {
      setQrisPin('');
    }
    const sessionToken = cryptoPayApi.getSessionToken();
    if (sessionToken) {
      void cryptoPayApi
        .getWallet(sessionToken)
        .then(setWallet)
        .catch((walletError: unknown) => {
          setError(
            `Withdrawal selesai, tetapi saldo XoPay belum dapat diperbarui: ${getErrorMessage(walletError)}`
          );
        });
    }
  }

  function finishQrisPayment(result: CryptoPayPaymentResult): void {
    setError('');
    setQrisProcessError('');
    const flow = qrisFlowRef.current;
    if (flow?.mode === 'ONE_BUTTON') {
      setQrisReceipt({
        result,
        sellTransactionHashes: flow.sellTransactionHashes,
        paymentMethod: flow.paymentMethod
      });
      setReceipt(null);
    } else {
      setReceipt(result);
    }
    setWallet(result.payer);
    setQrisPin('');
    qrisFlowRef.current = null;
    setQrisFlow(null);
    if (wallet) {
      try {
        window.localStorage.removeItem(getQrisStorageKey(wallet.id));
      } catch (storageError) {
        setError(
          `Pembayaran berhasil, tetapi status lokal QRIS belum dapat dibersihkan: ${getErrorMessage(storageError)}`
        );
      }
    }
  }

  function clearQrisFlow(): void {
    qrisFlowRef.current = null;
    setQrisFlow(null);
    setQrisPin('');
    setQrisProcessError('');
    if (!wallet) {
      return;
    }
    try {
      window.localStorage.removeItem(getQrisStorageKey(wallet.id));
    } catch (storageError) {
      setError(
        `Flow QRIS ditutup, tetapi status lokal belum dapat dibersihkan: ${getErrorMessage(storageError)}`
      );
    }
  }

  function resultFromQrisStatus(
    status:
      | Awaited<ReturnType<typeof cryptoPayApi.getQrisPaymentStatus>>
      | CryptoPayGpnDebitPaymentStatus
  ): CryptoPayPaymentResult | null {
    if (
      status.status !== 'COMPLETED' ||
      !status.transaction ||
      !status.payer ||
      !status.payee
    ) {
      return null;
    }
    return {
      ok: true,
      paymentReference: status.paymentReference,
      transaction: status.transaction,
      payer: status.payer,
      payee: status.payee
    };
  }

  async function checkQrisPaymentStatus(
    paymentReference: string,
    reportNotFound: boolean
  ): Promise<{ completed: boolean; message: string | null }> {
    setQrisCheckingPayment(true);
    try {
      const flow = qrisFlowRef.current;
      const status =
        flow?.paymentMethod === 'GPN_DEBIT'
          ? await cryptoPayApi.getGpnDebitPaymentStatus(paymentReference)
          : await cryptoPayApi.getQrisPaymentStatus(paymentReference);
      const result = resultFromQrisStatus(status);
      if (result) {
        finishQrisPayment(result);
        return { completed: true, message: null };
      } else if (reportNotFound) {
        const intentExpired =
          flow?.paymentReference === paymentReference &&
          Date.now() >=
            Date.parse(flow.resolution.paymentIntent.expiresAt);
        const message = intentExpired
          ? flow?.paymentMethod === 'GPN_DEBIT'
            ? 'Pembayaran belum terkonfirmasi dan tagihan telah kedaluwarsa. Periksa status kembali; dana tetap berada di saldo XoPay sampai pembayaran terkonfirmasi.'
            : 'Pembayaran belum terkonfirmasi dan QR sudah kedaluwarsa. Periksa status kembali; dana tetap berada di saldo XoPay sampai pembayaran terkonfirmasi.'
          : 'Pembayaran belum tercatat. Ulangi pembayaran dengan reference yang sama untuk mencegah duplikasi.';
        reportQrisProcessError(message);
        return { completed: false, message };
      }
      return { completed: false, message: null };
    } catch (statusError: unknown) {
      if (
        statusError instanceof CryptoPayApiError &&
        statusError.status === 404
      ) {
        if (reportNotFound) {
          const flow = qrisFlowRef.current;
          const intentExpired =
            flow?.paymentReference === paymentReference &&
            Date.now() >=
              Date.parse(flow.resolution.paymentIntent.expiresAt);
          const message = intentExpired
            ? flow?.paymentMethod === 'GPN_DEBIT'
              ? 'Pembayaran belum terkonfirmasi dan tagihan telah kedaluwarsa. Periksa status kembali; dana tetap berada di saldo XoPay sampai pembayaran terkonfirmasi.'
              : 'Pembayaran belum terkonfirmasi dan QR sudah kedaluwarsa. Periksa status kembali; dana tetap berada di saldo XoPay sampai pembayaran terkonfirmasi.'
            : 'Pembayaran belum tercatat. Ulangi pembayaran dengan reference yang sama untuk mencegah duplikasi.';
          reportQrisProcessError(message);
          return { completed: false, message };
        }
        return { completed: false, message: null };
      }
      const message =
        `Status pembayaran belum dapat diperiksa: ${getErrorMessage(statusError)}`;
      reportQrisProcessError(message);
      return { completed: false, message };
    } finally {
      setQrisCheckingPayment(false);
    }
  }

  async function processQrisPayment(pinValue: string): Promise<void> {
    const flow = qrisFlowRef.current;
    if (!flow || flow.paymentAmount === null) {
      reportQrisProcessError('Data pembayaran QRIS belum lengkap.');
      return;
    }
    if (!/^\d{8}$/.test(pinValue)) {
      reportQrisProcessError('PIN transaksi harus terdiri dari 8 digit.');
      return;
    }
    if (Date.now() >= Date.parse(flow.resolution.paymentIntent.expiresAt)) {
      try {
        persistQrisFlow({
          ...flow,
          stage: 'EXPIRED',
          paymentSubmitted: false
        });
        setError(
          flow.paymentMethod === 'GPN_DEBIT'
            ? 'Tagihan telah kedaluwarsa. Dana hasil withdrawal tetap berada di saldo XoPay.'
            : 'QR sudah kedaluwarsa. Dana hasil withdrawal tetap berada di saldo XoPay.'
        );
      } catch (storageError) {
        setError(getErrorMessage(storageError));
      }
      setQrisPin('');
      return;
    }

    try {
      persistQrisFlow({ ...flow, paymentSubmitted: true });
    } catch (storageError) {
      setError(getErrorMessage(storageError));
      return;
    }

    recoveredPaymentReference.current = flow.paymentReference;
    setBusy(true);
    setQrisProcessError('');
    setError('');
    try {
      const result =
        flow.paymentMethod === 'GPN_DEBIT'
          ? await cryptoPayApi.payGpnDebit(
              flow.paymentReference,
              pinValue
            )
          : await cryptoPayApi.payQris(
              flow.qr,
              pinValue,
              flow.paymentReference,
              flow.resolution.paymentIntent.amount === null
                ? flow.paymentAmount
                : undefined
            );
      finishQrisPayment(result);
    } catch (paymentError: unknown) {
      setQrisPin('');
      if (
        paymentError instanceof CryptoPayApiError &&
        paymentError.status === 410
      ) {
        try {
          persistQrisFlow({ ...flow, stage: 'EXPIRED' });
        } catch (storageError) {
          setError(getErrorMessage(storageError));
          return;
        }
        setError(
          flow.paymentMethod === 'GPN_DEBIT'
            ? 'Tagihan telah kedaluwarsa. Dana hasil withdrawal tetap berada di saldo XoPay.'
            : 'QR sudah kedaluwarsa. Dana hasil withdrawal tetap berada di saldo XoPay.'
        );
        return;
      }
      reportQrisProcessError(getErrorMessage(paymentError));
      const recovery = await checkQrisPaymentStatus(
        flow.paymentReference,
        false
      );
      if (!recovery.completed && !recovery.message) {
        reportQrisProcessError(
          `${getErrorMessage(paymentError)} Pembayaran belum terkonfirmasi; periksa status dan gunakan reference yang sama saat mencoba lagi.`
        );
      }
    } finally {
      setBusy(false);
    }
  }

  function handleQrisPayment(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void processQrisPayment(qrisPin);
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
      setQrisCameraOpen(false);
      qrisFlowRef.current = null;
      setQrisFlow(null);
      setQrisPin('');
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
    setQrisCameraOpen(false);
    qrisFlowRef.current = null;
    setQrisFlow(null);
    setQrisPin('');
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
              Bayar semua dengan aset Kripto-mu!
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

  const qrisSellPreview =
    qrisFlow?.stage === 'RESOLVED'
      ? getQrisSellPreview(qrisFlow)
      : null;

  return (
    <section className="crypto-pay-page">
      <header className="crypto-pay-header">
        <div className="crypto-pay-title-group">
          <p className="crypto-pay-eyebrow">INDORAX / XOPAY</p>
          <h1>Crypto Pay</h1>
          <p className="crypto-pay-subtitle">
            Bayar semua dengan aset Kripto-mu!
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
      ) : qrisFlow?.stage === 'RESOLVED' ? (
        <form
          className="crypto-pay-card crypto-pay-confirmation"
          onSubmit={(event) => {
            event.preventDefault();
            void handleStartQrisSell();
          }}
        >
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'CryptoPay Debit Card'
                : 'QRIS'}
            </span>
            <h2>Periksa tagihan</h2>
          </div>
          <dl>
            <div>
              <dt>Penerima</dt>
              <dd>
                {qrisFlow.resolution.paymentIntent.payee.displayName} (@
                {qrisFlow.resolution.paymentIntent.payee.username})
              </dd>
            </div>
            <div>
              <dt>Berlaku sampai</dt>
              <dd>
                {new Date(
                  qrisFlow.resolution.paymentIntent.expiresAt
                ).toLocaleString('id-ID')}
              </dd>
            </div>
            {qrisFlow.paymentMethod === 'GPN_DEBIT' ? (
              <div>
                <dt>Kartu</dt>
                <dd>•••• {qrisFlow.gpnDebitCardLast4}</dd>
              </div>
            ) : null}
          </dl>
          {qrisFlow.resolution.paymentIntent.amount === null ? (
            <>
              <label htmlFor="qris-amount">Nominal (Rp)</label>
              <input
                id="qris-amount"
                inputMode="numeric"
                required
                value={qrisFlow.amountInput}
                onChange={(event) =>
                  handleQrisAmountChange(
                    event.target.value.replace(/\D/g, '')
                  )
                }
              />
            </>
          ) : (
            <div className="crypto-pay-fixed-amount">
              <span>
                {qrisFlow.paymentMethod === 'GPN_DEBIT'
                  ? 'Nominal tagihan'
                  : 'Nominal QR'}
              </span>
              <strong>
                {formatIdr(qrisFlow.resolution.paymentIntent.amount)}
              </strong>
            </div>
          )}
          {qrisFlow.mode === 'ONE_BUTTON' ? (
            <>
              <div className="crypto-pay-fixed-amount">
                <span>Jumlah USDC</span>
                <strong>{qrisSellPreview?.amount ?? '—'} USDC</strong>
              </div>
              <div className="crypto-pay-fixed-amount">
                <span>Estimasi diterima</span>
                <strong>
                  {qrisSellPreview
                    ? formatIdr(qrisSellPreview.estimatedNetIdr)
                    : '—'}
                </strong>
              </div>
              <label htmlFor="qris-pin">PIN transaksi</label>
              <input
                id="qris-pin"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={8}
                required
                value={qrisPin}
                onChange={(event) =>
                  setQrisPin(
                    event.target.value.replace(/\D/g, '').slice(0, 8)
                  )
                }
              />
            </>
          ) : null}
          <div className="crypto-pay-fixed-amount">
            <span>Kurs konversi konservatif</span>
            <strong>
              1 USDC = ~ Rp{' '}
              {getQrisConservativeRate(
                qrisFlow.rateSnapshot
              )?.toLocaleString('id-ID') ?? '—'}
            </strong>
          </div>
          <p className="crypto-pay-note">
            Kurs ini memasukkan buffer 1% untuk memperkirakan hasil bersih sell.
            Sisa saldo akan tetap berada di akun XoPay setelah pembayaran.
          </p>
          <button
            type="submit"
            className="crypto-pay-primary"
            disabled={
              busy ||
              (qrisFlow.mode === 'ONE_BUTTON' && !qrisSellPreview) ||
              qrisFlow.paymentAmount === null ||
              Date.now() >=
                Date.parse(qrisFlow.resolution.paymentIntent.expiresAt)
            }
          >
            {qrisFlow.mode === 'ONE_BUTTON'
              ? busy
                ? 'Menyiapkan transaksi...'
                : 'Konfirmasi dan Bayar'
              : 'Lanjut ke Jual USDC'}
          </button>
          {qrisFlow.paymentMethod === 'QRIS' ? (
            <button
              type="button"
              className="crypto-pay-secondary"
              onClick={() => {
                if (qrisFlow.mode === 'ONE_BUTTON') {
                  clearQrisFlow();
                  setQrisCameraOpen(true);
                } else {
                  clearQrisFlow();
                }
              }}
              disabled={busy}
            >
              {qrisFlow.mode === 'ONE_BUTTON' ? 'Kembali' : 'Batalkan'}
            </button>
          ) : null}
        </form>
      ) : qrisFlow?.stage === 'SELL' &&
        qrisFlow.mode === 'ONE_BUTTON' ? (
        <>
          {qrisProcessError ? (
            <div className="crypto-pay-card crypto-pay-qris-processing">
              <div className="crypto-pay-card-heading">
                <span className="crypto-pay-step">
                  {qrisFlow.paymentMethod === 'GPN_DEBIT'
                    ? 'CRYPTOPAY DEBIT CARD'
                    : 'PAY WITH QRIS'}
                </span>
                <h2>Perlu melanjutkan transaksi</h2>
              </div>
              <p className="crypto-pay-error" role="alert">
                {qrisProcessError}
              </p>
              <button
                type="button"
                className="crypto-pay-primary"
                onClick={retryQrisCurrentStep}
              >
                Coba lanjutkan
              </button>
            </div>
          ) : (
            <div
              className="crypto-pay-card crypto-pay-qris-processing"
              role="status"
              aria-live="polite"
            >
              <span className="crypto-pay-qris-spinner" aria-hidden="true" />
              <h2>
                {qrisFlow.paymentMethod === 'GPN_DEBIT'
                  ? 'Memproses CryptoPay Debit Card'
                  : 'Memproses Pay with QRIS'}
              </h2>
              <p className="crypto-pay-note">
                Transaksi sedang diproses dengan aman. Tetap buka halaman ini.
              </p>
            </div>
          )}
          <div
            className="crypto-pay-qris-worker"
            aria-hidden="true"
            inert
          >
            <ConversionSellForm
              key={qrisFlow.sellIdempotencyKey}
              onBack={() => undefined}
              onSessionExpired={handleSellSessionExpired}
              qris={{
                paymentAmount: qrisFlow.paymentAmount ?? 0,
                alreadySoldIdr: qrisFlow.netProceedsIdr,
                rateSnapshot: qrisFlow.rateSnapshot,
                snapshotAt: qrisFlow.rateSnapshotAt,
                initialAmount: qrisFlow.sellAmount,
                idempotencyKey: qrisFlow.sellIdempotencyKey,
                submitted: qrisFlow.sellSubmitted,
                autoSubmit: !qrisFlow.sellConfirmationRequired,
                autoSubmitAttempt: qrisAutoSubmitAttempt,
                onAmountChange: (amount) =>
                  updateQrisFlow((current) => ({
                    ...current,
                    sellAmount: amount
                  })),
                onSubmitStarted: handleQrisSellSubmitStarted,
                onSettled: handleQrisSellSettled,
                onError: reportQrisProcessError,
                canGoBack: false
              } satisfies QrisSellOptions}
            />
          </div>
        </>
      ) : qrisFlow?.stage === 'SELL' ? (
        <ConversionSellForm
          key={qrisFlow.sellIdempotencyKey}
          onBack={() => {
            updateQrisFlow((current) => ({ ...current, stage: 'RESOLVED' }));
          }}
          onSessionExpired={handleSellSessionExpired}
          qris={{
            paymentAmount: qrisFlow.paymentAmount ?? 0,
            alreadySoldIdr: qrisFlow.netProceedsIdr,
            rateSnapshot: qrisFlow.rateSnapshot,
            snapshotAt: qrisFlow.rateSnapshotAt,
            initialAmount: qrisFlow.sellAmount,
            idempotencyKey: qrisFlow.sellIdempotencyKey,
            submitted: qrisFlow.sellSubmitted,
            autoSubmit:
              qrisFlow.mode === 'ONE_BUTTON' &&
              !qrisFlow.sellConfirmationRequired,
            autoSubmitAttempt: qrisAutoSubmitAttempt,
            onAmountChange: (amount) =>
              updateQrisFlow((current) => ({
                ...current,
                sellAmount: amount
              })),
            onSubmitStarted: handleQrisSellSubmitStarted,
            onSettled: handleQrisSellSettled,
            onError: reportQrisProcessError,
            canGoBack:
              !qrisFlow.sellSubmitted && qrisFlow.netProceedsIdr === 0
          } satisfies QrisSellOptions}
        />
      ) : qrisFlow?.stage === 'WITHDRAWAL' &&
        qrisFlow.mode === 'ONE_BUTTON' ? (
        <>
          {qrisProcessError ? (
            <div className="crypto-pay-card crypto-pay-qris-processing">
              <div className="crypto-pay-card-heading">
                <span className="crypto-pay-step">
                  {qrisFlow.paymentMethod === 'GPN_DEBIT'
                    ? 'CRYPTOPAY DEBIT CARD'
                    : 'PAY WITH QRIS'}
                </span>
                <h2>Perlu melanjutkan transaksi</h2>
              </div>
              <p className="crypto-pay-error" role="alert">
                {qrisProcessError}
              </p>
              <button
                type="button"
                className="crypto-pay-primary"
                onClick={retryQrisCurrentStep}
              >
                Coba lanjutkan
              </button>
            </div>
          ) : (
            <div
              className="crypto-pay-card crypto-pay-qris-processing"
              role="status"
              aria-live="polite"
            >
              <span className="crypto-pay-qris-spinner" aria-hidden="true" />
              <h2>
                {qrisFlow.paymentMethod === 'GPN_DEBIT'
                  ? 'Memproses CryptoPay Debit Card'
                  : 'Memproses Pay with QRIS'}
              </h2>
              <p className="crypto-pay-note">
                Transaksi sedang diproses dengan aman. Tetap buka halaman ini.
              </p>
            </div>
          )}
          <div
            className="crypto-pay-qris-worker"
            aria-hidden="true"
            inert
          >
            <PspWithdrawalForm
              key={qrisFlow.withdrawalIdempotencyKey}
              onBack={() => undefined}
              onSessionExpired={handleSellSessionExpired}
              qris={{
                amount: qrisFlow.netProceedsIdr,
                idempotencyKey: qrisFlow.withdrawalIdempotencyKey,
                submitted: qrisFlow.withdrawalSubmitted,
                autoSubmit: true,
                autoSubmitAttempt: qrisAutoSubmitAttempt,
                canGoBack: false,
                onSubmitStarted: handleQrisWithdrawalSubmitStarted,
                onCompleted: handleQrisWithdrawalCompleted,
                onError: reportQrisProcessError
              } satisfies QrisWithdrawalOptions}
            />
          </div>
        </>
      ) : qrisFlow?.stage === 'WITHDRAWAL' ? (
        <PspWithdrawalForm
          key={qrisFlow.withdrawalIdempotencyKey}
          onBack={() => undefined}
          onSessionExpired={handleSellSessionExpired}
          qris={{
            amount: qrisFlow.netProceedsIdr,
            idempotencyKey: qrisFlow.withdrawalIdempotencyKey,
            submitted: qrisFlow.withdrawalSubmitted,
            autoSubmit: qrisFlow.mode === 'ONE_BUTTON',
            autoSubmitAttempt: qrisAutoSubmitAttempt,
            canGoBack: false,
            onSubmitStarted: handleQrisWithdrawalSubmitStarted,
            onCompleted: handleQrisWithdrawalCompleted,
            onError: reportQrisProcessError
          } satisfies QrisWithdrawalOptions}
        />
      ) : qrisFlow?.stage === 'PAYMENT' &&
        qrisFlow.mode === 'ONE_BUTTON' &&
        (busy ||
          qrisCheckingPayment ||
          (qrisFlow.paymentSubmitted && !qrisProcessError)) ? (
        <div
          className="crypto-pay-card crypto-pay-qris-processing"
          role="status"
          aria-live="polite"
        >
          <span className="crypto-pay-qris-spinner" aria-hidden="true" />
          <h2>
            {qrisFlow.paymentMethod === 'GPN_DEBIT'
              ? 'Memproses CryptoPay Debit Card'
              : 'Memproses Pay with QRIS'}
          </h2>
          <p className="crypto-pay-note">
            Transaksi sedang diproses dengan aman. Tetap buka halaman ini.
          </p>
        </div>
      ) : qrisFlow?.stage === 'PAYMENT' &&
        qrisFlow.mode === 'ONE_BUTTON' ? (
        <form
          className="crypto-pay-card crypto-pay-confirmation"
          onSubmit={(event) => void handleQrisPayment(event)}
        >
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'CRYPTOPAY DEBIT CARD'
                : 'PAY WITH QRIS'}
            </span>
            <h2>Konfirmasi pembayaran</h2>
          </div>
          <dl>
            <div>
              <dt>Penerima</dt>
              <dd>
                {qrisFlow.resolution.paymentIntent.payee.displayName} (@
                {qrisFlow.resolution.paymentIntent.payee.username})
              </dd>
            </div>
            <div>
              <dt>Nominal</dt>
              <dd>{formatIdr(qrisFlow.paymentAmount ?? 0)}</dd>
            </div>
          </dl>
          {qrisProcessError ? (
            <p className="crypto-pay-error" role="alert">
              {qrisProcessError}
            </p>
          ) : null}
          <label htmlFor="qris-pin-recovery">PIN transaksi</label>
          <input
            id="qris-pin-recovery"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={8}
            required
            value={qrisPin}
            onChange={(event) =>
              setQrisPin(event.target.value.replace(/\D/g, '').slice(0, 8))
            }
          />
          <p className="crypto-pay-note">
            Tahap sell dan withdrawal sudah diproses. PIN hanya digunakan untuk
            melanjutkan pembayaran dengan reference transaksi yang sama.
          </p>
          <button
            type="submit"
            className="crypto-pay-primary"
            disabled={busy || qrisCheckingPayment}
          >
            Lanjutkan pembayaran
          </button>
          {qrisFlow.paymentSubmitted ? (
            <button
              type="button"
              className="crypto-pay-secondary"
              onClick={() =>
                void checkQrisPaymentStatus(
                  qrisFlow.paymentReference,
                  true
                )
              }
              disabled={qrisCheckingPayment || busy}
            >
              Periksa status pembayaran
            </button>
          ) : null}
        </form>
      ) : qrisFlow?.stage === 'PAYMENT' ? (
        <form
          className="crypto-pay-card crypto-pay-confirmation"
          onSubmit={(event) => void handleQrisPayment(event)}
        >
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'CRYPTOPAY DEBIT CARD'
                : 'QRIS / PEMBAYARAN'}
            </span>
            <h2>Konfirmasi pembayaran</h2>
          </div>
          <dl>
            <div>
              <dt>Penerima</dt>
              <dd>
                {qrisFlow.resolution.paymentIntent.payee.displayName} (@
                {qrisFlow.resolution.paymentIntent.payee.username})
              </dd>
            </div>
            <div>
              <dt>Nominal</dt>
              <dd>{formatIdr(qrisFlow.paymentAmount ?? 0)}</dd>
            </div>
            <div>
              <dt>Berlaku sampai</dt>
              <dd>
                {new Date(
                  qrisFlow.resolution.paymentIntent.expiresAt
                ).toLocaleString('id-ID')}
              </dd>
            </div>
          </dl>
          {Date.now() >=
          Date.parse(qrisFlow.resolution.paymentIntent.expiresAt) ? (
            <p className="crypto-pay-note" role="status">
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'Tagihan telah kedaluwarsa. Periksa status pembayaran; dana hasil withdrawal yang belum digunakan tetap berada di saldo XoPay.'
                : 'QR telah kedaluwarsa. Periksa status pembayaran; dana hasil withdrawal yang belum digunakan tetap berada di saldo XoPay.'}
            </p>
          ) : (
            <>
              <label htmlFor="qris-pin">PIN transaksi</label>
              <input
                id="qris-pin"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={8}
                required
                value={qrisPin}
                onChange={(event) =>
                  setQrisPin(
                    event.target.value.replace(/\D/g, '').slice(0, 8)
                  )
                }
              />
              <p className="crypto-pay-note">
                PIN dikirim langsung ke API XoPay. Pembayaran menggunakan
                reference tetap agar percobaan ulang tidak menggandakan debit.
              </p>
              <button
                type="submit"
                className="crypto-pay-primary"
                disabled={busy || qrisCheckingPayment}
              >
                {busy
                  ? 'Memproses...'
                  : qrisFlow.paymentMethod === 'GPN_DEBIT'
                    ? 'Bayar dengan Debit Card'
                    : 'Bayar QRIS'}
              </button>
            </>
          )}
          <button
            type="button"
            className="crypto-pay-secondary"
            onClick={() =>
              void checkQrisPaymentStatus(
                qrisFlow.paymentReference,
                true
              )
            }
            disabled={qrisCheckingPayment || busy}
          >
            {qrisCheckingPayment ? 'Memeriksa status...' : 'Periksa status pembayaran'}
          </button>
          {!qrisFlow.paymentSubmitted &&
          Date.now() >=
            Date.parse(qrisFlow.resolution.paymentIntent.expiresAt) ? (
            <button
              type="button"
              className="crypto-pay-secondary"
              onClick={clearQrisFlow}
            >
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'Akhiri tagihan'
                : 'Akhiri QRIS'}
            </button>
          ) : null}
        </form>
      ) : qrisFlow?.stage === 'EXPIRED' ? (
        <div className="crypto-pay-card crypto-pay-confirmation">
          <div className="crypto-pay-card-heading">
            <span className="crypto-pay-step">
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'CryptoPay Debit Card'
                : 'QRIS'}
            </span>
            <h2>
              {qrisFlow.paymentMethod === 'GPN_DEBIT'
                ? 'Tagihan telah kedaluwarsa'
                : 'QR telah kedaluwarsa'}
            </h2>
          </div>
          <p className="crypto-pay-note">
            {qrisFlow.netProceedsIdr > 0
              ? `Dana hasil sell telah ditarik ke saldo XoPay. Sisa setelah pembayaran akan tetap berada di sana.`
              : 'Belum ada transaksi sell atau withdrawal untuk flow ini.'}
          </p>
          {qrisFlow.paymentSubmitted ? (
            <button
              type="button"
              className="crypto-pay-primary"
              onClick={() =>
                void checkQrisPaymentStatus(
                  qrisFlow.paymentReference,
                  true
                )
              }
              disabled={qrisCheckingPayment}
            >
              {qrisCheckingPayment ? 'Memeriksa status...' : 'Periksa status pembayaran'}
            </button>
          ) : (
            <button
              type="button"
              className="crypto-pay-primary"
              onClick={clearQrisFlow}
            >
              Selesai
            </button>
          )}
        </div>
      ) : qrisCameraOpen ? (
        <div className="crypto-pay-card crypto-pay-scan-card">
          <XopayQrScanner
            enabled={!busy}
            onDetected={(scannedQr) => void handleQrisQrDetected(scannedQr)}
            onError={(message) => {
              setQrisCameraOpen(false);
              setError(message);
            }}
          />
          <p className="crypto-pay-note">
            Posisikan QRIS di dalam bingkai. Pemindaian dilakukan langsung oleh
            kamera perangkat.
          </p>
          <button
            type="button"
            className="crypto-pay-secondary"
            onClick={() => setQrisCameraOpen(false)}
            disabled={busy}
          >
            Batal
          </button>
        </div>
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
          <div className="crypto-pay-home-options">
            <button
              type="button"
              className="crypto-pay-home-option"
              disabled={busy}
              onClick={() => {
                setError('');
                setQrisFlowMode('ONE_BUTTON');
                setQrisCameraOpen(true);
              }}
            >
              <svg
                className="crypto-pay-home-option-icon"
                viewBox="0 0 48 48"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6 17V8a2 2 0 0 1 2-2h9m23 11V8a2 2 0 0 0-2-2h-9M6 31v9a2 2 0 0 0 2 2h9m23-11v9a2 2 0 0 1-2 2h-9"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <path
                  d="M15 15h8v8h-8zm10 10h8v8h-8zm2-10h4m-16 16h4m11-7h4"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
              </svg>
              <span>QRIS</span>
            </button>
            <button
              type="button"
              className="crypto-pay-home-option crypto-pay-home-option-disabled"
              disabled
              aria-describedby="crypto-pay-debit-card-status"
            >
              <svg
                className="crypto-pay-home-option-icon"
                viewBox="0 0 48 48"
                fill="none"
                aria-hidden="true"
              >
                <rect
                  x="5"
                  y="10"
                  width="38"
                  height="28"
                  rx="5"
                  stroke="currentColor"
                  strokeWidth="3"
                />
                <path
                  d="M6 19h36M12 30h9m-9 4h5"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              </svg>
              <span>CryptoPay Debit Card</span>
              <span
                id="crypto-pay-debit-card-status"
                className="crypto-pay-home-option-status"
              >
                {gpnDebitCardLast4
                  ? `Terhubung **** ${gpnDebitCardLast4}`
                  : 'Tidak ada kartu terhubung'}
              </span>
            </button>
          </div>
        </div>
      )}
      {qrisReceipt ? (
        <div className="crypto-pay-modal-backdrop">
          <section
            className="crypto-pay-card crypto-pay-result crypto-pay-qris-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="qris-success-title"
          >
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
              <span className="crypto-pay-step">
                {qrisReceipt.paymentMethod === 'GPN_DEBIT'
                  ? 'CRYPTOPAY DEBIT CARD'
                  : 'PAY WITH QRIS'}
              </span>
              <h2 id="qris-success-title">Transaksi selesai</h2>
              <p className="crypto-pay-success">
                Pembayaran berhasil. Anda akan kembali ke menu Crypto Pay
                dalam 5 detik.
              </p>
            </div>
            <div className="crypto-pay-receipt">
              <div className="crypto-pay-receipt-amount">
                <span>Total dibayar</span>
                <strong>
                  {formatIdr(qrisReceipt.result.transaction.amount)}
                </strong>
              </div>
              <dl>
                <div>
                  <dt>Penerima</dt>
                  <dd>
                    {qrisReceipt.result.payee.displayName} (@
                    {qrisReceipt.result.payee.username})
                  </dd>
                </div>
                <div>
                  <dt>ID pembayaran</dt>
                  <dd>{qrisReceipt.result.transaction.id}</dd>
                </div>
                {qrisReceipt.sellTransactionHashes.map((hash) => (
                  <div key={hash}>
                    <dt>Hash transaksi USDC</dt>
                    <dd>
                      <code className="crypto-pay-qris-hash">{hash}</code>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}
