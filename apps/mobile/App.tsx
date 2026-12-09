import { useEffect, useRef, useState } from 'react';
import Constants from 'expo-constants';
import { useCameraPermissions } from 'expo-camera';
import {
  ActivityIndicator,
  Linking,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native';
import { QrScannerView } from './src/components/QrScannerView';

const configuredOrigins = Constants.expoConfig?.extra?.indoraxWebOrigins;
const allowedWebOrigins = Array.isArray(configuredOrigins)
  ? configuredOrigins.filter((origin): origin is string => typeof origin === 'string')
  : [];

function getReturnUrlFromScannerLink(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'indorax:' ||
      url.hostname !== 'crypto-pay' ||
      url.pathname !== '/scan'
    ) {
      return null;
    }
    return url.searchParams.get('returnUrl');
  } catch {
    return null;
  }
}

function createAllowedReturnUrl(returnUrl: string, qr: string): string | null {
  try {
    const target = new URL(returnUrl);
    if (
      !['http:', 'https:'].includes(target.protocol) ||
      target.username ||
      target.password ||
      !allowedWebOrigins.includes(target.origin)
    ) {
      return null;
    }
    target.searchParams.set('cryptoPayQr', qr);
    return target.toString();
  } catch {
    return null;
  }
}

export default function App() {
  const [permission, requestPermission] = useCameraPermissions();
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  const [scannedQr, setScannedQr] = useState('');
  const [error, setError] = useState('');
  const handledScanRef = useRef(false);

  useEffect(() => {
    let active = true;
    const acceptScannerLink = (value: string | null) => {
      if (!value) {
        return;
      }
      const callback = getReturnUrlFromScannerLink(value);
      if (callback) {
        setReturnUrl(callback);
        setScannedQr('');
        setError('');
        handledScanRef.current = false;
      }
    };

    void Linking.getInitialURL()
      .then((value) => {
        if (active) {
          acceptScannerLink(value);
        }
      })
      .catch(() => {
        if (active) {
          setError('Tautan kembali ke Crypto Pay tidak dapat dibaca.');
        }
      });
    const subscription = Linking.addEventListener('url', ({ url }) => {
      acceptScannerLink(url);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  function handleQrDetected(value: string): void {
    const qr = value.trim();
    if (!qr || handledScanRef.current) {
      return;
    }
    handledScanRef.current = true;
    setScannedQr(qr);
    setError('');

    if (!returnUrl) {
      return;
    }
    const callbackUrl = createAllowedReturnUrl(returnUrl, qr);
    if (!callbackUrl) {
      setError(
        'Origin halaman Crypto Pay tidak diizinkan. Atur EXPO_PUBLIC_INDORAX_WEB_ORIGINS lalu build ulang aplikasi.'
      );
      return;
    }
    void Linking.openURL(callbackUrl).catch(() => {
      setError('Halaman Crypto Pay tidak dapat dibuka kembali.');
    });
  }

  function scanAgain(): void {
    handledScanRef.current = false;
    setScannedQr('');
    setError('');
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={styles.eyebrow}>INDORAX · CRYPTO PAY</Text>
          <Text style={styles.title}>Pindai QR XoPay</Text>
          <Text style={styles.description}>
            Arahkan kamera belakang ke QR merchant. Hasil scan dikembalikan ke
            halaman Crypto Pay Indorax yang membuka aplikasi ini.
          </Text>
        </View>

        {!permission ? (
          <View style={styles.permissionCard}>
            <ActivityIndicator color="#0099c7" />
          </View>
        ) : !permission.granted ? (
          <View style={styles.permissionCard}>
            <Text style={styles.message}>
              Izin kamera diperlukan untuk memindai QR.
            </Text>
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={() => void requestPermission()}
            >
              <Text style={styles.primaryButtonText}>Izinkan Kamera</Text>
            </TouchableOpacity>
          </View>
        ) : scannedQr ? (
          <View style={styles.resultCard}>
            <Text style={styles.resultTitle}>QR terbaca</Text>
            <Text selectable style={styles.resultValue}>{scannedQr}</Text>
            <TouchableOpacity style={styles.primaryButton} onPress={scanAgain}>
              <Text style={styles.primaryButtonText}>Pindai Lagi</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.cameraFrame}>
            <QrScannerView enabled onDetected={handleQrDetected} />
          </View>
        )}

        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#f4f8fb'
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 20,
    padding: 24
  },
  eyebrow: {
    color: '#008db8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.2
  },
  title: {
    marginTop: 8,
    color: '#172f42',
    fontSize: 28,
    fontWeight: '700'
  },
  description: {
    marginTop: 8,
    color: '#647785',
    fontSize: 15,
    lineHeight: 22
  },
  cameraFrame: {
    height: 420,
    overflow: 'hidden',
    borderRadius: 18,
    backgroundColor: '#10202d'
  },
  permissionCard: {
    minHeight: 220,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
    padding: 24,
    borderRadius: 18,
    backgroundColor: '#fff'
  },
  message: {
    color: '#445766',
    fontSize: 15,
    textAlign: 'center'
  },
  primaryButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    borderRadius: 10,
    backgroundColor: '#0099c7'
  },
  primaryButtonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700'
  },
  resultCard: {
    gap: 14,
    padding: 20,
    borderRadius: 18,
    backgroundColor: '#fff'
  },
  resultTitle: {
    color: '#172f42',
    fontSize: 18,
    fontWeight: '700'
  },
  resultValue: {
    color: '#445766',
    fontSize: 14,
    lineHeight: 20
  },
  error: {
    color: '#b42318',
    fontSize: 14,
    lineHeight: 20
  }
});
