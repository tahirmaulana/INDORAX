import { CameraView, type BarcodeScanningResult } from 'expo-camera';
import { StyleSheet } from 'react-native';

interface QrScannerViewProps {
  enabled: boolean;
  onDetected: (data: string) => void;
}

export function QrScannerView({
  enabled,
  onDetected
}: QrScannerViewProps) {
  return (
    <CameraView
      style={StyleSheet.absoluteFill}
      facing="back"
      barcodeScannerSettings={{
        barcodeTypes: ['qr']
      }}
      onBarcodeScanned={
        enabled
          ? ({ data }: BarcodeScanningResult) => onDetected(data)
          : undefined
      }
    />
  );
}
