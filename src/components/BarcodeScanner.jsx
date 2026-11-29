import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { X, Zap, ZapOff } from 'lucide-react';
import './BarcodeScanner.css';

const BarcodeScanner = ({ onScan, onClose }) => {
  const scannerRef = useRef(null);
  const onScanRef = useRef(onScan);
  const hasScannedRef = useRef(false);
  const flashOnRef = useRef(false);
  const [flashOn, setFlashOn] = useState(false);
  const [cameraError, setCameraError] = useState(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    let isMounted = true;
    hasScannedRef.current = false;
    flashOnRef.current = false;

    const html5QrCode = new Html5Qrcode('reader');
    scannerRef.current = html5QrCode;

    const safeClear = (instance) => {
      try {
        instance.clear();
      } catch {
        // Ignore clear errors if container is already detached
      }
    };

    const startScanner = async () => {
      try {
        const formatsToSupport = [
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
        ];

        const config = {
          fps: 10,
          qrbox: { width: 280, height: 280 },
          aspectRatio: 1.0,
          formatsToSupport,
        };

        await html5QrCode.start(
          { facingMode: 'environment' },
          config,
          (decodedText) => {
            // Prevent duplicate onScan emissions while stop() is pending
            if (hasScannedRef.current) return;
            hasScannedRef.current = true;

            const emitResult = () => {
              safeClear(html5QrCode);
              if (isMounted) {
                onScanRef.current?.(decodedText);
              }
            };

            if (html5QrCode.isScanning) {
              html5QrCode
                .stop()
                .then(emitResult)
                .catch((err) => {
                  console.error('Failed to stop scanner', err);
                  emitResult();
                });
            } else {
              emitResult();
            }
          },
          () => {
            // Error callback (called frequently on non-matching frames)
          }
        );

        if (!isMounted) {
          if (html5QrCode.isScanning) {
            html5QrCode.stop().catch(() => {}).finally(() => safeClear(html5QrCode));
          } else {
            safeClear(html5QrCode);
          }
        }
      } catch (err) {
        console.error('Error starting scanner scan:', err);
        if (isMounted) {
          setCameraError('Could not access camera. Please ensure you have granted permission.');
        }
      }
    };

    startScanner();

    return () => {
      isMounted = false;
      const instance = scannerRef.current;
      scannerRef.current = null;
      if (instance) {
        if (instance.isScanning) {
          instance.stop().catch(console.error).finally(() => safeClear(instance));
        } else {
          safeClear(instance);
        }
      }
    };
  }, []);

  const toggleFlash = async () => {
    const instance = scannerRef.current;
    if (!instance || !instance.isScanning) return;
    try {
      const capabilities =
        typeof instance.getRunningTrackCapabilities === 'function'
          ? instance.getRunningTrackCapabilities()
          : null;
      if (capabilities && !capabilities.torch) {
        return;
      }

      const nextFlash = !flashOnRef.current;
      await instance.applyVideoConstraints({
        advanced: [{ torch: nextFlash }],
      });
      flashOnRef.current = nextFlash;
      setFlashOn(nextFlash);
    } catch (err) {
      console.error('Flash toggle failed', err);
    }
  };

  return (
    <div className="scanner-overlay">
      <div className="scanner-container">
        <div className="scanner-header">
          <h3>Scan Barcode</h3>
          <button className="close-btn" onClick={onClose}>
            <X size={24} />
          </button>
        </div>

        <div id="reader" className="scanner-view"></div>

        {cameraError && (
          <div className="camera-error">
            <p>{cameraError}</p>
          </div>
        )}

        <div className="scanner-controls">
          <button onClick={toggleFlash} className="control-btn" title="Toggle Flash">
            {flashOn ? <Zap size={24} fill="currentColor" /> : <ZapOff size={24} />}
          </button>
          <div className="scanner-instruction">
            Point at a tracking number
          </div>
        </div>
      </div>
    </div>
  );
};

export default BarcodeScanner;
