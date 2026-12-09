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
  confirmCryptoPaymentRefund,
  confirmCryptoPaymentRefundClaim,
  confirmCryptoPaymentResolution,
  confirmCryptoPaymentLock,
  createCryptoPayment,
  failCryptoPayment,
  fetchCryptoPayment,
  fetchCryptoPaymentHistory,
  resolveCryptoPaymentQr,
  type CryptoPaymentQrResolution,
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

const pspFactComponents = [
  { name: 'paymentId', type: 'bytes32' },
  { name: 'termsHash', type: 'bytes32' },
  { name: 'executionTermsHash', type: 'bytes32' },
  { name: 'evidenceDigest', type: 'bytes32' },
  { name: 'evidenceSchemaVersion', type: 'bytes32' },
  { name: 'closureReference', type: 'bytes32' },
  { name: 'factClass', type: 'uint8' },
  { name: 'fiatAmount', type: 'uint256' },
  { name: 'nativeTransactionReference', type: 'bytes32' },
  { name: 'observedAt', type: 'uint64' },
  { name: 'closureAt', type: 'uint64' },
  { name: 'validUntil', type: 'uint64' }
] as const;

const resolveAbi = [
  {
    type: 'function',
    name: 'resolve',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'fact',
        type: 'tuple',
        components: pspFactComponents
      },
      { name: 'pspSignature', type: 'bytes' },
      {
        name: 'auth',
        type: 'tuple',
        components: [
          { name: 'paymentId', type: 'bytes32' },
          { name: 'termsHash', type: 'bytes32' },
          { name: 'pspFactDigest', type: 'bytes32' },
          { name: 'outcome', type: 'uint8' },
          { name: 'validUntil', type: 'uint64' }
        ]
      },
      { name: 'smartDOOITSignature', type: 'bytes' }
    ],
    outputs: []
  }
] as const;

const resolveAfterLongStopAbi = [
  {
    type: 'function',
    name: 'resolveAfterLongStop',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'fact', type: 'tuple', components: pspFactComponents },
      { name: 'pspSignature', type: 'bytes' }
    ],
    outputs: []
  }
] as const;

const emergencyExitAbi = [
  {
    type: 'function',
    name: 'emergencyExit',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'paymentId', type: 'bytes32' }],
    outputs: []
  }
] as const;

const claimAbi = [
  {
    type: 'function',
    name: 'claim',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'recipient', type: 'address' }],
    outputs: []
  }
] as const;

const statusLabels: Record<CryptoPaymentRecord['status'], string> = {
  CHECKOUT_PENDING: 'Menunggu PIN XoPay',
  AWAITING_LOCK: 'Menyiapkan otorisasi DASP',
  LOCK_PENDING: 'Menunggu lock USDC',
  CREDIT_PENDING: 'Menunggu kredit IDR XoPay',
  REFUND_PENDING: 'Menunggu pengembalian USDC',
  REFUND_CLAIMABLE: 'Menunggu klaim pengembalian USDC',
  PAYOUT_PENDING: 'Menunggu pembayaran merchant',
  RESOLUTION_PENDING: 'Menunggu penyelesaian DOOIT',
  COMPLETED: 'Pembayaran berhasil',
  REFUNDED: 'USDC telah dikembalikan',
  FAILED: 'Pembayaran gagal'
};

function isTerminal(payment: CryptoPaymentRecord): boolean {
  return (
    payment.status === 'COMPLETED' ||
    payment.status === 'REFUNDED' ||
    payment.status === 'FAILED'
  );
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

function getPendingResolutionHash(paymentId: string): string {
  try {
    return window.sessionStorage.getItem(`crypto-pay-resolve:${paymentId}`) ?? '';
  } catch {
    return '';
  }
}

function savePendingResolutionHash(paymentId: string, hash: string): void {
  try {
    window.sessionStorage.setItem(`crypto-pay-resolve:${paymentId}`, hash);
  } catch {
    return;
  }
}

function clearPendingResolutionHash(paymentId: string): void {
  try {
    window.sessionStorage.removeItem(`crypto-pay-resolve:${paymentId}`);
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

function buildResolutionFact(fact: NonNullable<CryptoPaymentRecord['resolution']>['fact']) {
  return {
    ...fact,
    factClass: fact.factClass === 'SUCCESS' ? 0 : 1,
    fiatAmount: BigInt(fact.fiatAmount),
    observedAt: BigInt(fact.observedAt),
    closureAt: BigInt(fact.closureAt),
    validUntil: BigInt(fact.validUntil)
  };
}

function buildResolutionAuthorization(
  authorization: NonNullable<CryptoPaymentRecord['resolution']>['authorization']
) {
  return {
    ...authorization,
    outcome: authorization.outcome === 'RELEASE' ? 0 : 1,
    validUntil: BigInt(authorization.validUntil)
  };
}

function getPendingRefundHash(paymentId: string): string {
  try {
    return window.sessionStorage.getItem(`crypto-pay-refund:${paymentId}`) ?? '';
  } catch {
    return '';
  }
}

function savePendingRefundHash(paymentId: string, hash: string): void {
  try {
    window.sessionStorage.setItem(`crypto-pay-refund:${paymentId}`, hash);
  } catch {
    return;
  }
}

function clearPendingRefundHash(paymentId: string): void {
  try {
    window.sessionStorage.removeItem(`crypto-pay-refund:${paymentId}`);
  } catch {
    return;
  }
}

function getPendingRefundClaimHash(paymentId: string): string {
  try {
    return window.sessionStorage.getItem(`crypto-pay-refund-claim:${paymentId}`) ?? '';
  } catch {
    return '';
  }
}

function savePendingRefundClaimHash(paymentId: string, hash: string): void {
  try {
    window.sessionStorage.setItem(`crypto-pay-refund-claim:${paymentId}`, hash);
  } catch {
    return;
  }
}

function clearPendingRefundClaimHash(paymentId: string): void {
  try {
    window.sessionStorage.removeItem(`crypto-pay-refund-claim:${paymentId}`);
  } catch {
    return;
  }
}

export function CryptoPaymentPage() {
  const { user, primaryWallet } = useDynamicContext();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [payment, setPayment] = useState<CryptoPaymentRecord | null>(null);
  const [qrPreview, setQrPreview] = useState<{
    qr: string;
    resolution: CryptoPaymentQrResolution;
  } | null>(null);
  const [pendingLockHash, setPendingLockHash] = useState('');
  const [pendingResolutionHash, setPendingResolutionHash] = useState('');
  const [pendingRefundHash, setPendingRefundHash] = useState('');
  const [pendingRefundClaimHash, setPendingRefundClaimHash] = useState('');
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pollingRef = useRef(false);
  const checkoutWindowRef = useRef<Window | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const scannerControlsRef = useRef<IScannerControls | null>(null);

  const resolveScannedQr = useCallback(async (qr: string): Promise<void> => {
    if (!qr.trim()) {
      setError('QR tidak valid.');
      return;
    }
    setBusy(true);
    setCameraOpen(false);
    setError('');
    try {
      const resolution = await resolveCryptoPaymentQr(qr.trim());
      setQrPreview({ qr: qr.trim(), resolution });
    } catch (resolutionError) {
      setError(getErrorMessage(resolutionError));
    } finally {
      setBusy(false);
    }
  }, []);

  const startCheckout = useCallback(async (qr: string): Promise<void> => {
    if (!primaryWallet) {
      setError('Hubungkan wallet Dynamic untuk melanjutkan Crypto Pay.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const created = await createCryptoPayment(
        { qr: qr.trim() },
        crypto.randomUUID()
      );
      setPayment(created);
      setQrPreview(null);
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
    void resolveScannedQr(scannedQr);
  }, [resolveScannedQr]);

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
    if (!cameraOpen || payment || qrPreview || !user) {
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
            void resolveScannedQr(scannedQr);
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
  }, [cameraOpen, payment, qrPreview, resolveScannedQr, user]);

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
    if (payment?.status !== 'RESOLUTION_PENDING') {
      setPendingResolutionHash('');
      return;
    }
    setPendingResolutionHash(
      getPendingResolutionHash(payment.id) || payment.resolutionTransactionHash || ''
    );
  }, [payment?.id, payment?.resolutionTransactionHash, payment?.status]);

  useEffect(() => {
    if (payment?.status !== 'REFUND_PENDING') {
      setPendingRefundHash('');
      return;
    }
    setPendingRefundHash(
      getPendingRefundHash(payment.id) || payment.refundTransactionHash || ''
    );
  }, [payment?.id, payment?.refundTransactionHash, payment?.status]);

  useEffect(() => {
    if (payment?.status !== 'REFUND_CLAIMABLE') {
      setPendingRefundClaimHash('');
      return;
    }
    setPendingRefundClaimHash(
      getPendingRefundClaimHash(payment.id) ||
        payment.refundClaimTransactionHash ||
        ''
    );
  }, [payment?.id, payment?.refundClaimTransactionHash, payment?.status]);

  useEffect(() => {
    if (
      payment?.status !== 'RESOLUTION_PENDING' &&
      payment?.status !== 'REFUND_PENDING'
    ) {
      return;
    }
    const timer = window.setInterval(
      () => setNowSeconds(Math.floor(Date.now() / 1000)),
      1000
    );
    return () => window.clearInterval(timer);
  }, [payment?.status]);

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

  async function performDooitResolution(): Promise<void> {
    const activePayment = payment;
    const fundingAuthorization = activePayment?.fundingAuthorization;
    const resolution = activePayment?.resolution;
    if (!activePayment || !fundingAuthorization || !resolution || !primaryWallet) {
      return;
    }
    if (
      !activePayment.paymentId ||
      resolution.authorization.paymentId.toLowerCase() !==
        activePayment.paymentId.toLowerCase() ||
      resolution.fact.paymentId.toLowerCase() !==
        activePayment.paymentId.toLowerCase() ||
      resolution.authorization.outcome !== 'RELEASE' ||
      resolution.fact.factClass !== 'SUCCESS' ||
      resolution.authorization.termsHash.toLowerCase() !==
        resolution.fact.termsHash.toLowerCase()
    ) {
      setError('Otorisasi resolusi DOOIT tidak cocok dengan pembayaran ini.');
      return;
    }
    const longStopAt = Number(fundingAuthorization.fundingTerms.longStopAt);
    if (!Number.isSafeInteger(longStopAt) || longStopAt <= 0) {
      setError('Batas long-stop DOOIT tidak tersedia pada otorisasi pembayaran.');
      return;
    }
    const useLongStopResolution = Math.floor(Date.now() / 1000) >= longStopAt;
    if (
      !useLongStopResolution &&
      Number(resolution.authorization.validUntil) <= Math.floor(Date.now() / 1000)
    ) {
      setError('Otorisasi resolusi sudah kedaluwarsa. DOOIT long-stop akan tersedia setelah batas waktunya.');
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
    if (
      primaryWallet.address.toLowerCase() !==
      fundingAuthorization.fundingTerms.fundingWallet.toLowerCase()
    ) {
      setError('Wallet Dynamic harus sama dengan wallet pendanaan DOOIT.');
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
      let transactionHash =
        pendingResolutionHash ||
        getPendingResolutionHash(activePayment.id) ||
        activePayment.resolutionTransactionHash ||
        '';
      if (transactionHash) {
        const retryHash = transactionHash as Hex;
        const retryReceipt = await publicClient.waitForTransactionReceipt({
          hash: retryHash
        });
        if (retryReceipt.status !== 'success') {
          clearPendingResolutionHash(activePayment.id);
          setPendingResolutionHash('');
          throw new Error('DOOIT resolution transaction reverted; submit it again.');
        }
      } else {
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
        if (useLongStopResolution) {
          transactionHash = await walletClient.writeContract({
            address: fundingAuthorization.contractAddress as Address,
            abi: resolveAfterLongStopAbi,
            functionName: 'resolveAfterLongStop',
            args: [
              buildResolutionFact(resolution.fact),
              resolution.pspSignature as Hex
            ],
            account: primaryWallet.address as Address,
            chain
          });
        } else {
          transactionHash = await walletClient.writeContract({
            address: fundingAuthorization.contractAddress as Address,
            abi: resolveAbi,
            functionName: 'resolve',
            args: [
              buildResolutionFact(resolution.fact),
              resolution.pspSignature as Hex,
              buildResolutionAuthorization(resolution.authorization),
              resolution.authorization.signature as Hex
            ],
            account: primaryWallet.address as Address,
            chain
          });
        }
        setPendingResolutionHash(transactionHash);
        savePendingResolutionHash(activePayment.id, transactionHash);
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash as Hex
        });
        if (receipt.status !== 'success') {
          clearPendingResolutionHash(activePayment.id);
          setPendingResolutionHash('');
          throw new Error('DOOIT resolution transaction reverted; submit it again.');
        }
      }

      const completed = await confirmCryptoPaymentResolution(
        activePayment.id,
        transactionHash
      );
      clearPendingResolutionHash(activePayment.id);
      setPendingResolutionHash('');
      setPayment(completed);
    } catch (resolutionError) {
      setError(getErrorMessage(resolutionError));
    } finally {
      setBusy(false);
    }
  }

  async function performDooitEmergencyExit(): Promise<void> {
    const activePayment = payment;
    const fundingAuthorization = activePayment?.fundingAuthorization;
    if (
      !activePayment ||
      activePayment.status !== 'REFUND_PENDING' ||
      !activePayment.paymentId ||
      !fundingAuthorization ||
      !primaryWallet
    ) {
      return;
    }
    const emergencyExitAt = Number(
      fundingAuthorization.fundingTerms.emergencyExitAt
    );
    if (
      !Number.isSafeInteger(emergencyExitAt) ||
      emergencyExitAt <= 0 ||
      Math.floor(Date.now() / 1000) < emergencyExitAt
    ) {
      setError('Waktu emergency exit DOOIT belum tercapai.');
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
    if (
      primaryWallet.address.toLowerCase() !==
      fundingAuthorization.fundingTerms.fundingWallet.toLowerCase()
    ) {
      setError('Wallet Dynamic harus sama dengan wallet pendanaan DOOIT.');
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
      let transactionHash =
        pendingRefundHash ||
        getPendingRefundHash(activePayment.id) ||
        activePayment.refundTransactionHash ||
        '';
      if (transactionHash) {
        const retryReceipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash as Hex
        });
        if (retryReceipt.status !== 'success') {
          clearPendingRefundHash(activePayment.id);
          setPendingRefundHash('');
          throw new Error('DOOIT emergency-exit transaction reverted; submit it again.');
        }
      } else {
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
        transactionHash = await walletClient.writeContract({
          address: fundingAuthorization.contractAddress as Address,
          abi: emergencyExitAbi,
          functionName: 'emergencyExit',
          args: [activePayment.paymentId as Hex],
          account: primaryWallet.address as Address,
          chain
        });
        setPendingRefundHash(transactionHash);
        savePendingRefundHash(activePayment.id, transactionHash);
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash as Hex
        });
        if (receipt.status !== 'success') {
          clearPendingRefundHash(activePayment.id);
          setPendingRefundHash('');
          throw new Error('DOOIT emergency-exit transaction reverted; submit it again.');
        }
      }

      const refunded = await confirmCryptoPaymentRefund(
        activePayment.id,
        transactionHash
      );
      clearPendingRefundHash(activePayment.id);
      setPendingRefundHash('');
      setPayment(refunded);
    } catch (refundError) {
      setError(getErrorMessage(refundError));
    } finally {
      setBusy(false);
    }
  }

  async function performDooitRefundClaim(): Promise<void> {
    const activePayment = payment;
    const fundingAuthorization = activePayment?.fundingAuthorization;
    if (
      !activePayment ||
      activePayment.status !== 'REFUND_CLAIMABLE' ||
      !fundingAuthorization ||
      !primaryWallet
    ) {
      return;
    }
    const refundRecipient = fundingAuthorization.fundingTerms.refundRecipient;
    if (primaryWallet.address.toLowerCase() !== refundRecipient.toLowerCase()) {
      setError('Hubungkan wallet refund DOOIT untuk mengklaim USDC.');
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
      let transactionHash =
        pendingRefundClaimHash ||
        getPendingRefundClaimHash(activePayment.id) ||
        activePayment.refundClaimTransactionHash ||
        '';
      if (transactionHash) {
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash as Hex
        });
        if (receipt.status !== 'success') {
          clearPendingRefundClaimHash(activePayment.id);
          setPendingRefundClaimHash('');
          throw new Error('DOOIT claim transaction reverted; submit it again.');
        }
      } else {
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
        transactionHash = await walletClient.writeContract({
          address: fundingAuthorization.contractAddress as Address,
          abi: claimAbi,
          functionName: 'claim',
          args: [refundRecipient as Address],
          account: primaryWallet.address as Address,
          chain
        });
        setPendingRefundClaimHash(transactionHash);
        savePendingRefundClaimHash(activePayment.id, transactionHash);
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: transactionHash as Hex
        });
        if (receipt.status !== 'success') {
          clearPendingRefundClaimHash(activePayment.id);
          setPendingRefundClaimHash('');
          throw new Error('DOOIT claim transaction reverted; submit it again.');
        }
      }

      const refunded = await confirmCryptoPaymentRefundClaim(
        activePayment.id,
        transactionHash
      );
      clearPendingRefundClaimHash(activePayment.id);
      setPendingRefundClaimHash('');
      setPayment(refunded);
    } catch (claimError) {
      setError(getErrorMessage(claimError));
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

      {!payment && !qrPreview && (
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

      {qrPreview && !payment && (
        <div className="crypto-pay-card">
          <section className="crypto-pay-confirmation">
            <h2>QR XoPay terverifikasi</h2>
            <dl>
              <div>
                <dt>Kepada</dt>
                <dd>
                  <strong>{qrPreview.resolution.merchant.displayName}</strong>
                  <span>@{qrPreview.resolution.merchant.username}</span>
                </dd>
              </div>
              <div className="crypto-pay-confirmation-amount">
                <dt>Nominal merchant</dt>
                <dd>{formatIdr(qrPreview.resolution.amount)}</dd>
              </div>
              <div className="crypto-pay-confirmation-amount">
                <dt>Estimasi USDC</dt>
                <dd>{formatUsdcAtomic(qrPreview.resolution.assetAmountAtomic)}</dd>
              </div>
              <div>
                <dt>Kurs aktif</dt>
                <dd>
                  1 USDC = {qrPreview.resolution.rateIdrPerUsdc.toLocaleString('id-ID')} IDR
                </dd>
              </div>
            </dl>
            <p className="crypto-pay-note">
              Kurs dan jumlah USDC final akan ditampilkan kembali sebelum pembayaran dilanjutkan.
            </p>
            <button
              className="crypto-pay-button"
              type="button"
              onClick={() => void startCheckout(qrPreview.qr)}
              disabled={busy}
            >
              {busy ? 'Menyiapkan checkout…' : 'Lanjutkan'}
            </button>
            <button
              className="crypto-pay-secondary"
              type="button"
              onClick={() => {
                setQrPreview(null);
                setError('');
                setCameraOpen(true);
              }}
              disabled={busy}
            >
              Pindai QR lain
            </button>
          </section>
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
                : 'Transfer kredit XoPay selesai. Menunggu payout merchant dan penerimaan fakta DOOIT.'}
            </p>
          )}
          {payment.status === 'REFUND_PENDING' && (
            <>
              <p className="crypto-pay-note">
                Kredit IDR XoPay gagal sebelum payout merchant. USDC tetap terkunci sampai waktu emergency exit DOOIT tercapai.
              </p>
              <button
                type="button"
                onClick={() => void performDooitEmergencyExit()}
                disabled={
                  busy ||
                  !payment.fundingAuthorization ||
                  Number(payment.fundingAuthorization.fundingTerms.emergencyExitAt) > nowSeconds
                }
              >
                {busy
                  ? 'Menunggu refund blockchain…'
                  : pendingRefundHash
                    ? 'Lanjutkan konfirmasi refund'
                    : 'Kembalikan USDC melalui DOOIT'}
              </button>
            </>
          )}
          {payment.status === 'REFUND_CLAIMABLE' && (
            <>
              <p className="crypto-pay-note">
                DOOIT mencatat pengembalian USDC sebagai saldo yang dapat diklaim karena transfer langsung gagal. Klaim saldo ke wallet refund untuk menuntaskan pengembalian.
              </p>
              <button
                type="button"
                onClick={() => void performDooitRefundClaim()}
                disabled={
                  busy ||
                  !payment.fundingAuthorization ||
                  primaryWallet?.address.toLowerCase() !==
                    payment.fundingAuthorization?.fundingTerms.refundRecipient.toLowerCase()
                }
              >
                {busy
                  ? 'Menunggu klaim USDC…'
                  : pendingRefundClaimHash
                    ? 'Lanjutkan konfirmasi klaim'
                    : 'Klaim pengembalian USDC'}
              </button>
            </>
          )}
          {payment.status === 'RESOLUTION_PENDING' && (
            <>
              <p className="crypto-pay-note">
                {Number(payment.fundingAuthorization?.fundingTerms.longStopAt) <= nowSeconds
                  ? 'Batas long-stop tercapai. Gunakan resolusi fallback DOOIT untuk melepas USDC yang terkunci.'
                  : Number(payment.resolution?.authorization.validUntil) <= nowSeconds
                    ? 'Otorisasi resolusi awal kedaluwarsa. Fallback DOOIT tersedia setelah batas long-stop.'
                    : 'Payout merchant dan fakta sukses telah diterima. Selesaikan resolusi DOOIT untuk melepas USDC yang terkunci dan menutup pembayaran.'}
              </p>
              <button
                type="button"
                onClick={() => void performDooitResolution()}
                disabled={
                  busy ||
                  !payment.resolution ||
                  !payment.fundingAuthorization ||
                  (Number(payment.fundingAuthorization.fundingTerms.longStopAt) > nowSeconds &&
                    Number(payment.resolution.authorization.validUntil) <= nowSeconds)
                }
              >
                {busy
                  ? 'Menunggu resolusi blockchain…'
                  : pendingResolutionHash
                    ? 'Lanjutkan konfirmasi resolusi'
                    : Number(payment.fundingAuthorization?.fundingTerms.longStopAt) <= nowSeconds
                      ? 'Selesaikan dengan long-stop DOOIT'
                      : 'Selesaikan pembayaran DOOIT'}
              </button>
            </>
          )}
          {payment.status === 'COMPLETED' && (
            <p className="crypto-pay-success">Pembayaran berhasil dikonfirmasi oleh XoPay dan DOOIT.</p>
          )}
          {payment.status === 'REFUNDED' && (
            <p className="crypto-pay-success">
              {payment.refundClaimTransactionHash
                ? 'USDC telah diklaim dari DOOIT setelah kredit IDR gagal.'
                : 'USDC telah dikembalikan oleh emergency exit DOOIT setelah kredit IDR gagal.'}
            </p>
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
