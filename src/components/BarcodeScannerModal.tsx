'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import {
  X,
  Camera,
  RefreshCw,
  Search,
  Check,
  AlertCircle,
  Sparkles,
  Star,
  Plus,
  Loader2,
  Barcode as BarcodeIcon,
  ChevronRight,
  Utensils,
  Flashlight,
  Flag,
} from 'lucide-react';
import { FoodItem } from '@/lib/types';
import { round1, formatCalories } from '@/lib/formatters';
import { localizedUserMessage } from '@/lib/user-error';
import { fetchProductByBarcodeResult, ScannedProduct, scannedProductToFoodItem } from '@/lib/openfoodfacts';
import { getFoodSuggestions, estimateMacros } from '@/lib/macros';
import { selectScannerEngine, NATIVE_BARCODE_FORMATS, isValidManualBarcode, validatePer100gMacros, isZeroMacroItem } from '@/lib/barcode-scanner';
import { saveCustomBarcode } from '@/lib/storage';
import { analyzeMealPhoto } from '@/lib/ai-scan-meal';
import { useStore } from '@/lib/store';
import { useToast } from '@/components/ui/Toast';
import { getCurrentLanguage, useTranslation } from '@/lib/i18n';
import { useAppNavigation } from '@/lib/navigation';
import { useEscapeToClose } from '@/lib/use-escape-to-close';
import { Capacitor } from '@capacitor/core';
import PermissionHelp from '@/components/ui/PermissionHelp';
import ReportAIModal from '@/components/ReportAIModal';
import AiNoticeBanner from '@/components/AiNoticeBanner';

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Returns false when the food was rejected (e.g. absurd quantity)
   *  so success side effects can be gated on real acceptance. */
  onAddFood: (food: FoodItem) => boolean;
}

export default function BarcodeScannerModal({
  isOpen,
  onClose,
  onAddFood,
}: BarcodeScannerModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t, language } = useTranslation();
  const toast = useToast();
  const addFavoriteFood = useStore((state) => state.addFavoriteFood);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const controlsRef = useRef<any>(null);
  const isProcessingRef = useRef<boolean>(false);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const rafRef = useRef<number | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);
  const watchdogRef = useRef<number | null>(null);
  // FUNC-29: generation token for every async camera/lookup path.
  // stopCamera() bumps it; continuations captured before an await
  // compare and abort instead of starting the camera on a closed
  // modal or overwriting a reopened session with a stale lookup.
  const sessionRef = useRef(0);
  // FUNC-76: macro fields the user (or label scan) set by hand —
  // name auto-estimate must never overwrite them.
  const dirtyMacroFieldsRef = useRef<Set<string>>(new Set());
  // FUNC-103: one AudioContext per modal, closed on unmount.
  const audioCtxRef = useRef<AudioContext | null>(null);

  const [hasCamera, setHasCamera] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [isLoadingProduct, setIsLoadingProduct] = useState(false);
  const [isScanningLabel, setIsScanningLabel] = useState(false);
  const [scannedProduct, setScannedProduct] = useState<ScannedProduct | null>(null);
  const [servingMode, setServingMode] = useState<'100g' | 'serving'>('100g');
  // FUNC-64: quantity as text so half-servings and clearing the
  // field are possible; numeric value derived below.
  const [qtyText, setQtyText] = useState<string>('100');
  const customQty = parseFloat(qtyText) || 0;
  const setCustomQty = (q: number) => setQtyText(String(q));
  const [isFavorite, setIsFavorite] = useState(false);
  // FUNC-75: name of a zero-macro catalog product awaiting explicit
  // second confirmation (creatine is legitimately 0 kcal; a broken
  // catalog row must not log silently either way).
  const [zeroConfirmName, setZeroConfirmName] = useState<string | null>(null);

  // Manual fallback editable values if not found in DB
  const [manualName, setManualName] = useState('');
  const [manualBrand, setManualBrand] = useState('');
  const [manualCalories, setManualCalories] = useState('');
  const [manualProtein, setManualProtein] = useState('');
  const [manualCarbs, setManualCarbs] = useState('');
  const [manualFat, setManualFat] = useState('');
  const [isNotFoundInDB, setIsNotFoundInDB] = useState(false);
  // FUNC-63: lookup failed (network/timeout) vs genuinely not found.
  const [lookupFailed, setLookupFailed] = useState(false);
  // AI label-scan extraction, kept so its output has a report affordance.
  const [aiLabelSnippet, setAiLabelSnippet] = useState<string | null>(null);
  const [showReportAI, setShowReportAI] = useState(false);
  const [foodSuggestions, setFoodSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // Play audio/haptic feedback ONCE upon successful scan
  const playScanFeedback = useCallback(() => {
    try {
      if (typeof window !== 'undefined' && 'AudioContext' in window) {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') void ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1100, ctx.currentTime);
        gain.gain.setValueAtTime(0.2, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
      }
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([60]);
      }
    } catch {}
  }, []);

  // Hard stop camera and reader controls
  const stopCamera = useCallback(() => {
    sessionRef.current++;
    if (watchdogRef.current !== null) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (controlsRef.current) {
      try {
        controlsRef.current.stop();
      } catch {}
      controlsRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    videoTrackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsScanning(false);
    setIsStartingCamera(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  // Handle scanned barcode lookup (ONE TIME scan trigger)
  const handleBarcodeFound = useCallback(async (code: string) => {
    // FUNC-103: retail GTINs are digits only. A Code-128 payload with
    // letters digit-stripped into a lookup is a wrong product — ignore
    // it and keep scanning instead of locking onto garbage.
    if (/[A-Za-z]/.test(code)) return;
    const clean = code.trim().replace(/\D/g, '');
    if (!clean || clean.length < 5) {
      isProcessingRef.current = false;
      return;
    }
    // Manual + camera race: one lookup at a time.
    if (isProcessingRef.current) return;

    // Single-scan lock: Stop immediately so camera does NOT scan again.
    // FUNC-29: capture the generation AFTER stopCamera bumps it; a
    // close/reopen or scan-again during the fetch bumps it again and
    // this lookup's result is dropped instead of overwriting the
    // new session.
    isProcessingRef.current = true;
    playScanFeedback();
    stopCamera();
    const session = sessionRef.current;
    setIsLoadingProduct(true);
    setCameraError(null);
    setLookupFailed(false);
    setShowSuggestions(false);
    dirtyMacroFieldsRef.current.clear();

    const result = await fetchProductByBarcodeResult(clean);
    if (session !== sessionRef.current) return; // stale session
    setIsLoadingProduct(false);

    if (result.status === 'found') {
      const product = result.product;
      setScannedProduct(product);
      setIsNotFoundInDB(false);
      setManualName(product.name);
      setManualBrand(product.brand || '');
      setManualCalories(String(product.per100g.calories));
      setManualProtein(String(product.per100g.proteinG));
      setManualCarbs(String(product.per100g.carbsG));
      setManualFat(String(product.per100g.fatG));

      if (product.perServing) {
        setServingMode('serving');
        setCustomQty(1);
      } else {
        setServingMode('100g');
        setCustomQty(100);
      }
    } else {
      // FUNC-63: a failed lookup is not "not in database" — say so,
      // so the user retries instead of saving a guess that shadows
      // the real product. The manual form stays available either way.
      setLookupFailed(result.status === 'error');
      setIsNotFoundInDB(true);
      setManualName('');
      setManualBrand('');
      setManualCalories('');
      setManualProtein('');
      setManualCarbs('');
      setManualFat('');
      setServingMode('100g');
      setCustomQty(100);
      setScannedProduct({
        barcode: clean,
        name: '',
        per100g: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
      });
    }
  }, [playScanFeedback, stopCamera]);

  // QA4-027: manual entry goes through check-digit validation first —
  // a typo'd code gets a clear "invalid barcode" message here instead
  // of a wasted database lookup that ends in a bare "not found".
  const handleManualBarcodeSubmit = () => {
    if (!isValidManualBarcode(manualBarcode)) {
      toast.error(t('toast.barcodeInvalid'), t('toast.titleInvalidBarcode'));
      return;
    }
    handleBarcodeFound(manualBarcode);
  };

  // Toggle the camera flashlight (only when the track reports torch support)
  const toggleTorch = useCallback(async () => {
    const track = videoTrackRef.current;
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as unknown as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      toast.error(t('scan2.torchFail'), t('scan2.torch'));
    }
  }, [torchOn, toast, t]);

  // Start Camera: native BarcodeDetector fast path, ZXing fallback
  const startCamera = useCallback(async () => {
    if (typeof window === 'undefined') return;
    setCameraError(null);
    setCameraDenied(false);
    setScannedProduct(null);
    setIsNotFoundInDB(false);
    setIsStartingCamera(true);
    isProcessingRef.current = false;
    // FUNC-29: this start attempt's generation. stopCamera() (close,
    // scan-again, unmount, a found barcode) bumps sessionRef; every
    // continuation below checks before touching refs/state, so a
    // close during any await can no longer leave the camera running
    // on a closed modal.
    const session = ++sessionRef.current;
    const stale = () => session !== sessionRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (stale()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;

      const track = stream.getVideoTracks()[0] || null;
      videoTrackRef.current = track;
      try {
        const caps = track?.getCapabilities?.() as
          | (MediaTrackCapabilities & { torch?: boolean })
          | undefined;
        setTorchSupported(!!caps?.torch);
      } catch {
        setTorchSupported(false);
      }
      setTorchOn(false);

      if (videoRef.current) {
        // Set as DOM properties (not just JSX attributes) — required for
        // video.play() to be allowed on mobile browsers.
        videoRef.current.muted = true;
        videoRef.current.playsInline = true;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        if (stale()) return; // stopCamera already tore the stream down
      }

      // Watchdog: play() can resolve while no frames ever render (black box).
      // If the video element still has no data after 2.5s, stop and surface a
      // specific error so the user gets the manual-entry fallback + retry.
      if (watchdogRef.current !== null) clearTimeout(watchdogRef.current);
      watchdogRef.current = window.setTimeout(() => {
        watchdogRef.current = null;
        if (stale()) return;
        const v = videoRef.current;
        if (!v || isProcessingRef.current) return;
        if (v.readyState < 2 || v.videoWidth === 0) {
          stopCamera();
          setHasCamera(false);
          setCameraError(t('scan2.noVideo'));
        }
      }, 2500);

      // Fast path: OS-level detector (Chromium / Android). Any failure falls
      // through to the ZXing JS decoder below.
      if (selectScannerEngine() === 'native' && videoRef.current) {
        try {
          const DetectorCtor = window.BarcodeDetector;
          if (!DetectorCtor) throw new Error('native detector unavailable');
          const detector = new DetectorCtor({ formats: NATIVE_BARCODE_FORMATS });
          const video = videoRef.current;
          const loop = async () => {
            if (stale() || isProcessingRef.current) return;
            try {
              const codes = await detector.detect(video);
              if (stale() || isProcessingRef.current) return;
              const raw = codes?.[0]?.rawValue;
              if (raw && raw.trim().length >= 5 && !/[A-Za-z]/.test(raw)) {
                handleBarcodeFound(raw);
                return;
              }
            } catch {
              // Transient frame errors are normal — keep scanning.
            }
            if (!stale()) rafRef.current = requestAnimationFrame(loop);
          };
          setIsScanning(true);
          setIsStartingCamera(false);
          setHasCamera(true);
          rafRef.current = requestAnimationFrame(loop);
          return;
        } catch (nativeErr) {
          console.warn('Native BarcodeDetector failed, falling back to ZXing:', nativeErr);
        }
      }

      // Fallback: ZXing JS decoder (iOS Safari and browsers without BarcodeDetector)
      const { BrowserMultiFormatReader } = await import('@zxing/browser');
      if (stale()) return;
      const codeReader = new BrowserMultiFormatReader();

      // Store controls for stopping exactly after first read
      const controls = await codeReader.decodeFromVideoElement(videoRef.current!, (result, err) => {
        if (result && !stale() && !isProcessingRef.current) {
          const text = result.getText();
          if (text && text.trim().length >= 5) {
            isProcessingRef.current = true;
            if (controlsRef.current) {
              try {
                controlsRef.current.stop();
              } catch {}
            }
            handleBarcodeFound(text);
          }
        }
      });
      if (stale()) {
        try {
          controls.stop();
        } catch {}
        return;
      }
      controlsRef.current = controls;
      setIsScanning(true);
      setIsStartingCamera(false);
      setHasCamera(true);
    } catch (err: any) {
      if (stale()) return;
      console.warn('Camera initialization error:', err);
      setIsStartingCamera(false);
      setHasCamera(false);
      const denied = err.name === 'NotAllowedError';
      setCameraDenied(denied);
      setCameraError(
        denied ? t('scan2.denied') : t('scan2.error', { name: err.name || t('scan2.unknown') })
      );
    }
  }, [handleBarcodeFound, stopCamera, t]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      startCamera();
    } else {
      stopCamera();
      setScannedProduct(null);
      setManualBarcode('');
      setZeroConfirmName(null);
      isProcessingRef.current = false;
    }
    return () => {
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  const handleManualNameChange = (val: string) => {
    setManualName(val);
    if (val.trim().length >= 2) {
      const suggestions = getFoodSuggestions(val);
      setFoodSuggestions(suggestions);
      setShowSuggestions(suggestions.length > 0);

      // Auto estimate if matched — FUNC-76: never overwrite a macro
      // field the user typed or the label scan extracted.
      const est = estimateMacros(val, 100, 'g');
      if (est && est.calories > 0) {
        const dirty = dirtyMacroFieldsRef.current;
        if (!dirty.has('calories')) setManualCalories(String(est.calories));
        if (!dirty.has('protein')) setManualProtein(String(est.proteinG));
        if (!dirty.has('carbs')) setManualCarbs(String(est.carbsG));
        if (!dirty.has('fat')) setManualFat(String(est.fatG));
      }
    } else {
      setFoodSuggestions([]);
      setShowSuggestions(false);
    }
  };

  const handleSelectSuggestion = (s: string) => {
    // Explicit suggestion tap: filling every field is the point.
    dirtyMacroFieldsRef.current.clear();
    setManualName(s);
    setShowSuggestions(false);
    const est = estimateMacros(s, 100, 'g');
    if (est && est.calories > 0) {
      setManualCalories(String(est.calories));
      setManualProtein(String(est.proteinG));
      setManualCarbs(String(est.carbsG));
      setManualFat(String(est.fatG));
    }
  };

  const calPer100 = parseFloat(manualCalories) || 0;
  const proPer100 = parseFloat(manualProtein) || 0;
  const carbPer100 = parseFloat(manualCarbs) || 0;
  const fatPer100 = parseFloat(manualFat) || 0;
  const factor = customQty / 100;

  const currentFoodItem: FoodItem | null = scannedProduct
    ? isNotFoundInDB
      ? {
          name: manualBrand.trim()
            ? `${manualName.trim() || 'Scanned Food'} (${manualBrand.trim()})`
            : manualName.trim() || `Scanned Item (${scannedProduct.barcode})`,
          quantity: customQty,
          unit: 'g',
          calories: Math.round(calPer100 * factor),
          proteinG: Number((proPer100 * factor).toFixed(1)),
          carbsG: Number((carbPer100 * factor).toFixed(1)),
          fatG: Number((fatPer100 * factor).toFixed(1)),
        }
      : scannedProductToFoodItem(scannedProduct, servingMode, customQty)
    : null;

  // Explicit user confirmation to add food
  const handleConfirmAddToMeal = () => {
    if (!currentFoodItem) return;
    if (!(customQty > 0)) {
      toast.error(t('toast.qtyPositive'), t('toast.titleInvalidQty'));
      return;
    }

    if (isNotFoundInDB && scannedProduct) {
      // Never persist a barcode whose nutrition is entirely zeros — it
      // would poison every future scan of this product with a silent
      // 0-kcal entry. Ask for at least calories before remembering it.
      const allZero =
        Math.round(calPer100) === 0 &&
        Number(proPer100.toFixed(1)) === 0 &&
        Number(carbPer100.toFixed(1)) === 0 &&
        Number(fatPer100.toFixed(1)) === 0;
      if (allZero) {
        toast.error(t('scan2.nutritionNeededMsg'), t('scan2.nutritionNeeded'));
        return;
      }
      // QA4-027: per-100g values were parseFloat(...) || 0 with no range
      // check — 500 g protein per 100 g persisted happily. Validate
      // BEFORE the food is added or the barcode is remembered.
      const macroError = validatePer100gMacros({
        calories: calPer100,
        proteinG: proPer100,
        carbsG: carbPer100,
        fatG: fatPer100,
      });
      if (macroError) {
        toast.error(macroError, t('toast.titleNutritionCheck'));
        return;
      }
    }

    // FUNC-75: zero-macro catalog item — first tap arms an explicit
    // confirmation naming the product; only the second tap logs it.
    if (
      !isNotFoundInDB &&
      isZeroMacroItem(currentFoodItem) &&
      zeroConfirmName !== currentFoodItem.name
    ) {
      setZeroConfirmName(currentFoodItem.name);
      return;
    }

    // FUNC-64: rejection (absurd quantity) must not toast success,
    // pin a favorite, remember the barcode, or close the modal.
    if (!onAddFood(currentFoodItem)) return;

    if (isNotFoundInDB && scannedProduct) {
      saveCustomBarcode({
        barcode: scannedProduct.barcode,
        name: manualName.trim() || currentFoodItem.name,
        brand: manualBrand.trim() || undefined,
        per100g: {
          calories: Math.round(calPer100),
          proteinG: Number(proPer100.toFixed(1)),
          carbsG: Number(carbPer100.toFixed(1)),
          fatG: Number(fatPer100.toFixed(1)),
        },
        servingSize: `${customQty}g`,
        servingQuantity: customQty,
        updatedAt: Date.now(),
      });
      toast.success(t('scan2.rememberedMsg', { name: currentFoodItem.name }), t('scan2.remembered'));
    } else {
      toast.success(t('scan2.loggedMsg', { name: currentFoodItem.name }), t('scan2.mealLogged'));
    }

    if (isFavorite && scannedProduct) {
      addFavoriteFood({
        name: currentFoodItem.name,
        defaultQuantity: currentFoodItem.quantity,
        unit: currentFoodItem.unit || 'g',
        calories: currentFoodItem.calories,
        proteinG: currentFoodItem.proteinG,
        carbsG: currentFoodItem.carbsG,
        fatG: currentFoodItem.fatG,
        barcode: scannedProduct.barcode,
      });
    }

    setZeroConfirmName(null);
    handleClose();
  };

  const handleLabelImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const session = sessionRef.current;
    setIsScanningLabel(true);
    try {
      const result = await analyzeMealPhoto({
        file,
        userNotes: 'Nutrition facts label or ingredients list on product packaging. Extract food name, brand, calories per 100g, protein in grams, carbs in grams, fat in grams.',
        language: getCurrentLanguage(),
      });

      if (session !== sessionRef.current) return; // closed meanwhile
      // Extracted values are user data now — name typing must not
      // overwrite them (FUNC-76).
      ['calories', 'protein', 'carbs', 'fat'].forEach((f) =>
        dirtyMacroFieldsRef.current.add(f)
      );
      if (result && result.items && result.items.length > 0) {
        const item = result.items[0];
        if (item.name) setManualName(item.name);
        if (item.calories !== undefined) setManualCalories(String(Math.round(item.calories)));
        if (item.proteinG !== undefined) setManualProtein(String(item.proteinG));
        if (item.carbsG !== undefined) setManualCarbs(String(item.carbsG));
        if (item.fatG !== undefined) setManualFat(String(item.fatG));
        setAiLabelSnippet(`${item.name || 'Product'} — ${formatCalories(item.calories)}, ${item.proteinG}g protein, ${item.carbsG}g carbs, ${item.fatG}g fat`);
        toast.success(t('scan2.extractedMsg', { name: item.name || t('scan2.product'), cal: Math.round(item.calories), protein: item.proteinG }), t('scan2.labelScanned'));
      } else if (result && result.totalCalories !== undefined) {
        if (result.mealName) setManualName(result.mealName);
        setManualCalories(String(Math.round(result.totalCalories)));
        setManualProtein(String(result.totalProtein));
        setManualCarbs(String(result.totalCarbs));
        setManualFat(String(result.totalFat));
        setAiLabelSnippet(`${result.mealName || 'Product label'} — ${formatCalories(result.totalCalories)}, ${result.totalProtein}g protein, ${result.totalCarbs}g carbs, ${result.totalFat}g fat`);
        toast.success(t('scan2.extractedFacts'), t('scan2.labelScanned'));
      } else {
        toast.info(t('scan2.unclearMsg'), t('scan2.labelScan'));
      }
    } catch (err: any) {
      toast.error(localizedUserMessage(t, language, err, 'image'), t('scan2.labelFail'));
    } finally {
      setIsScanningLabel(false);
      if (labelInputRef.current) labelInputRef.current.value = '';
    }
  };

  const handleClose = useCallback(() => {
    stopCamera();
    onClose();
  }, [stopCamera, onClose]);

  // LOOP-3: Escape must take the same cleanup path as the X button —
  // handleClose stops the camera; the plain onClose prop does not (the
  // camera previously stopped only via the isOpen effect afterwards).
  useEscapeToClose(isOpen, handleClose);

  const handleScanAgain = useCallback(() => {
    stopCamera();
    setScannedProduct(null);
    setIsNotFoundInDB(false);
    setManualBarcode('');
    setManualName('');
    setManualBrand('');
    setManualCalories('');
    setManualProtein('');
    setManualCarbs('');
    setManualFat('');
    setIsScanningLabel(false);
    setLookupFailed(false);
    setZeroConfirmName(null);
    dirtyMacroFieldsRef.current.clear();
    setAiLabelSnippet(null);
    setShowSuggestions(false);
    isProcessingRef.current = false;
    startCamera();
  }, [stopCamera, startCamera]);

  const { registerBackHandler } = useAppNavigation();

  // If a product result or manual form is open, Back resets back to active camera scanner
  useEffect(() => {
    if (!isOpen) return;
    if (scannedProduct || isNotFoundInDB) {
      return registerBackHandler(() => {
        handleScanAgain();
        return true;
      }, 110);
    }
  }, [isOpen, scannedProduct, isNotFoundInDB, handleScanAgain, registerBackHandler]);

  // Main modal back handler
  useEffect(() => {
    if (isOpen) {
      return registerBackHandler(() => {
        handleClose();
        return true;
      }, 100);
    }
  }, [isOpen, handleClose, registerBackHandler]);

  if (!isOpen) return null;

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay-centered z-50" onClick={handleClose}>
      <div
        className="modal-content max-w-md w-full overflow-hidden p-0 bg-bg-card border border-border rounded-3xl shadow-2xl animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-border/70 flex items-center justify-between bg-bg-card/90 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent/15 border border-accent/25 text-accent flex items-center justify-center">
              <BarcodeIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-text-primary leading-tight">{t('scan2.title')}</h2>
              <span className="text-xs text-text-muted font-mono">{t('scan2.subtitle')}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
          aria-label={t('common.close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-5 space-y-4 max-h-[78vh] overflow-y-auto">
          {/* Camera Viewport (Active only when no product is captured yet) */}
          {!scannedProduct && !isLoadingProduct && (
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden bg-black aspect-[3/4] max-h-[52vh] border border-border/80 flex items-center justify-center shadow-inner">
                <video
                  ref={videoRef}
                  className="w-full h-full object-cover"
                  playsInline
                  muted
                />

                {/* Camera starting state — never a black box */}
                {isStartingCamera && !cameraError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black z-10">
                    {/* Batch 14d: on pure black in both themes — raw
                        vermilion (5.15:1), not the AA text shade. */}
                    <Loader2 className="w-8 h-8 text-accent-vermilion animate-spin" />
                    <p className="text-xs font-semibold text-white/90 font-mono">{t('scan2.starting')}</p>
                  </div>
                )}

                {/* Flashlight toggle (only when the camera reports torch support) */}
                {isScanning && torchSupported && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    aria-label={torchOn ? t('scan2.torchOff') : t('scan2.torchOn')}
                    className={`absolute top-3 right-3 z-10 p-2.5 rounded-full backdrop-blur-xs border transition-colors cursor-pointer ${
                      torchOn
                        ? 'bg-accent text-black border-accent'
                        : 'bg-black/60 text-white border-white/25 hover:bg-black/80'
                    }`}
                  >
                    <Flashlight className="w-5 h-5" />
                  </button>
                )}

                {/* Viewport Reticle Overlay */}
                {isScanning && (
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    <div className="relative w-56 h-28 border-2 border-accent rounded-xl overflow-hidden shadow-[0_0_24px_rgba(249,115,22,0.35)]">
                      <div className="absolute left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-accent to-transparent" />
                      <span className="absolute top-1 left-1 w-3.5 h-3.5 border-t-2 border-l-2 border-accent" />
                      <span className="absolute top-1 right-1 w-3.5 h-3.5 border-t-2 border-r-2 border-accent" />
                      <span className="absolute bottom-1 left-1 w-3.5 h-3.5 border-b-2 border-l-2 border-accent" />
                      <span className="absolute bottom-1 right-1 w-3.5 h-3.5 border-b-2 border-r-2 border-accent" />
                    </div>
                    <span className="absolute bottom-3 text-center text-2xs font-mono font-semibold text-white/90 bg-black/70 px-3 py-1 rounded-full backdrop-blur-xs">
                      {t('scan2.align')}
                    </span>
                  </div>
                )}

                {/* Camera Error / Fallback display — compact: manual entry lives below */}
                {cameraError && (
                  <div className="absolute inset-0 p-4 bg-bg-card/95 flex flex-col items-center justify-center text-center z-10 overflow-y-auto">
                    <AlertCircle className="w-7 h-7 text-amber-800 dark:text-amber-400 mb-1.5 shrink-0" />
                    <p className="text-xs text-text-primary font-medium">{cameraError}</p>
                    {cameraDenied ? (
                      <div className="mt-3 w-full max-w-xs text-left">
                        <PermissionHelp
                          permission="camera"
                          isNative={Capacitor.isNativePlatform()}
                          onRetry={startCamera}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={startCamera}
                        className="mt-3 px-4 py-2 rounded-xl bg-bg-secondary border border-border text-xs text-accent-text font-semibold flex items-center justify-center gap-1.5 hover:bg-bg-secondary/80 transition-colors min-h-[44px] cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> {t('scan2.retryCamera')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Manual Barcode Input Fallback — always visible */}
              {
                <div className="p-3 rounded-2xl bg-bg-secondary/40 border border-border/70 space-y-2">
                  <span className="text-2xs font-mono text-text-muted uppercase font-semibold block">
                    {t('scan2.manualTitle')}
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="e.g. 8901491101907"
                      aria-label={t('scan2.manualTitle')}
                      value={manualBarcode}
                      onChange={(e) => setManualBarcode(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleManualBarcodeSubmit();
                      }}
                      className="w-full bg-bg-card border border-border rounded-xl px-3 py-1.5 text-text-primary text-xs font-mono outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={handleManualBarcodeSubmit}
                      disabled={!manualBarcode.trim()}
                      className="btn-primary px-3.5 py-1.5 text-xs font-mono flex items-center gap-1 shrink-0 rounded-xl cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5" /> {t('scan2.lookup')}
                    </button>
                  </div>
                </div>
              }
            </div>
          )}

          {/* Loading Indicator */}
          {isLoadingProduct && (
            <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="w-8 h-8 text-accent animate-spin" />
              <p className="text-sm font-semibold text-text-primary">{t('scan2.searching')}</p>
              <p className="text-xs text-text-muted font-mono">{t('scan2.verifying')}</p>
            </div>
          )}

          {/* Scanned Product Confirmation Card (ASK USER TO ADD TO TODAY'S MEALS) */}
          {scannedProduct && currentFoodItem && (
            <div className="space-y-4 animate-scale-in">
              <div className={`p-4 rounded-2xl bg-bg-secondary/50 border-2 space-y-3.5 shadow-sm ${
                isNotFoundInDB ? 'border-amber-500/40' : 'border-emerald-500/40'
              }`}>
                {/* Confirmation Prompt Header */}
                <div className="flex items-center justify-between pb-2 border-b border-border/50">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${isNotFoundInDB ? 'bg-amber-400' : 'bg-emerald-500'}`} />
                    <span className={`text-2xs font-mono font-bold uppercase tracking-wider ${
                      isNotFoundInDB ? 'text-amber-800 dark:text-amber-400' : 'text-emerald-800 dark:text-emerald-400'
                    }`}>
                      {isNotFoundInDB ? t('scan2.newBarcode') : t('scan2.verified')}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleScanAgain}
                    className="text-xs font-mono text-text-muted hover:text-accent-text flex items-center gap-1 px-2 py-1 rounded-lg bg-bg-card border border-border min-h-[44px] cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" /> {t('scan2.scanAnother')}
                  </button>
                </div>

                {/* If Not in DB: Friendly Info and Search/Edit UI */}
                {isNotFoundInDB ? (
                  <div className="space-y-3">
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-200/90 space-y-2">
                      <div>
                        <p className="font-semibold text-amber-300 flex items-center gap-1.5 text-xs">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          {lookupFailed ? t('scan2.lookupFailed') : t('scan2.notInDb')}
                        </p>
                        <p className="text-xs text-text-muted leading-relaxed mt-0.5">
                          {lookupFailed ? t('scan2.lookupFailedBody') : t('scan2.notInDbBody')}
                        </p>
                      </div>

                      {/* P4-G2L: first-use AI disclosure BEFORE the
                          label photo is picked/sent — this path
                          sends the photo to the vision chain. */}
                      <AiNoticeBanner feature="label-scan" />

                      {/* 1-Tap AI Nutrition Label Scanner Button */}
                      <button
                        type="button"
                        onClick={() => labelInputRef.current?.click()}
                        disabled={isScanningLabel}
                        className="w-full py-2 px-3 rounded-xl bg-accent/20 hover:bg-accent/30 border border-accent/40 text-accent-text font-bold text-xs flex items-center justify-center gap-1.5 disabled:bg-bg-secondary disabled:text-text-muted disabled:border-border disabled:shadow-none disabled:opacity-100 transition-colors min-h-[44px] cursor-pointer"
                      >
                        {isScanningLabel ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-accent" />
                            <span>{t('scan2.readingLabel')}</span>
                          </>
                        ) : (
                          <>
                            <Camera className="w-4 h-4 text-accent" />
                            <span>{t('scan2.scanLabel')}</span>
                          </>
                        )}
                      </button>
                      <input
                        ref={labelInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        aria-label={t('scan2.scanLabel')}
                        onChange={handleLabelImageSelected}
                      />
                      {aiLabelSnippet && (
                        <button
                          type="button"
                          onClick={() => setShowReportAI(true)}
                          aria-label={t('common.reportAiContent')}
                          title={t('common.reportAiContent')}
                          data-testid="report-ai-label-scan"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-text-muted hover:text-danger transition-colors"
                        >
                          <Flag className="w-3 h-3" />
                          <span>{t('common.reportAiExtraction')}</span>
                        </button>
                      )}
                    </div>

                    {/* Food Name input with autocomplete */}
                    <div className="relative">
                      <label className="text-2xs font-mono font-semibold text-text-muted uppercase block mb-1">
                        {t('scan2.foodName')} <span className="text-accent">*</span>
                      </label>
                      <input
                        type="text"
                        value={manualName}
                        aria-label={t('scan2.foodName')}
                        onChange={(e) => handleManualNameChange(e.target.value)}
                        placeholder={t('scan2.foodNamePlaceholder')}
                        className="w-full bg-bg-card border border-border rounded-xl px-3 py-2 text-sm text-text-primary font-bold outline-none focus:border-accent"
                        autoFocus
                      />
                      {showSuggestions && foodSuggestions.length > 0 && (
                        <div className="absolute left-0 right-0 top-full mt-1 bg-bg-card border border-border rounded-xl shadow-2xl z-20 overflow-hidden divide-y divide-border/40 max-h-48 overflow-y-auto">
                          {foodSuggestions.map((s) => (
                            <button
                              key={s}
                              type="button"
                              onClick={() => handleSelectSuggestion(s)}
                              className="w-full text-left px-3 py-2 text-xs font-medium text-text-primary hover:bg-bg-secondary flex items-center justify-between min-h-[44px] cursor-pointer"
                            >
                              <span>{s}</span>
                              <span className="text-2xs font-mono text-accent-text">{t('scan2.autoFill')}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Brand input (optional) */}
                    <div>
                      <label className="text-2xs font-mono font-semibold text-text-muted uppercase block mb-1">
                        {t('scan2.brand')}
                      </label>
                      <input
                        type="text"
                        value={manualBrand}
                        aria-label={t('scan2.brand')}
                        onChange={(e) => setManualBrand(e.target.value)}
                        placeholder={t('scan2.brandPlaceholder')}
                        className="w-full bg-bg-card border border-border rounded-xl px-3 py-1.5 text-xs text-text-primary outline-none focus:border-accent"
                      />
                    </div>

                    {/* Editable Macros per 100g */}
                    <div className="pt-1">
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-2xs font-mono font-semibold text-text-muted uppercase">
                          {t('scan2.per100')}
                        </label>
                        <span className="text-2xs font-mono text-accent-text">{t('scan2.editable')}</span>
                      </div>
                      <div className="grid grid-cols-4 gap-2">
                        <div className="bg-bg-card p-1.5 rounded-xl border border-border text-center">
                          <span className="text-xs font-mono text-text-muted block mb-0.5">{t('meals.calories')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={manualCalories}
                            aria-label={t('meals.calories')}
                            onChange={(e) => { dirtyMacroFieldsRef.current.add('calories'); setManualCalories(e.target.value); }}
                            className="w-full text-center font-mono font-bold text-xs text-accent-text bg-transparent outline-none tabular-nums p-0"
                          />
                        </div>
                        <div className="bg-bg-card p-1.5 rounded-xl border border-border text-center">
                          <span className="text-xs font-mono text-text-muted block mb-0.5">{t('meals.protein')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={manualProtein}
                            aria-label={t('meals.protein')}
                            onChange={(e) => { dirtyMacroFieldsRef.current.add('protein'); setManualProtein(e.target.value); }}
                            className="w-full text-center font-mono font-bold text-xs text-emerald-800 dark:text-emerald-400 bg-transparent outline-none tabular-nums p-0"
                          />
                        </div>
                        <div className="bg-bg-card p-1.5 rounded-xl border border-border text-center">
                          <span className="text-xs font-mono text-text-muted block mb-0.5">{t('meals.carbs')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={manualCarbs}
                            aria-label={t('meals.carbs')}
                            onChange={(e) => { dirtyMacroFieldsRef.current.add('carbs'); setManualCarbs(e.target.value); }}
                            className="w-full text-center font-mono font-bold text-xs text-text-primary bg-transparent outline-none tabular-nums p-0"
                          />
                        </div>
                        <div className="bg-bg-card p-1.5 rounded-xl border border-border text-center">
                          <span className="text-xs font-mono text-text-muted block mb-0.5">{t('meals.fat')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={manualFat}
                            aria-label={t('meals.fat')}
                            onChange={(e) => { dirtyMacroFieldsRef.current.add('fat'); setManualFat(e.target.value); }}
                            className="w-full text-center font-mono font-bold text-xs text-text-primary bg-transparent outline-none tabular-nums p-0"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Verified Product Display */
                  <div>
                    {scannedProduct.brand && (
                      <span className="text-2xs font-mono text-accent-text font-bold tracking-wider uppercase block mb-0.5">
                        {scannedProduct.brand}
                      </span>
                    )}
                    <h3 className="text-base font-bold text-text-primary leading-snug">
                      {scannedProduct.name}
                    </h3>
                    <span className="text-xs text-text-muted font-mono block mt-0.5">
                      {t('scan2.barcodeLabel')} {scannedProduct.barcode}
                    </span>
                    {scannedProduct.source === 'open-food-facts' && (
                      <span className="text-xs text-text-muted block mt-0.5">
                        {t('scan2.offCredit')}
                      </span>
                    )}
                  </div>
                )}

                {/* Serving Mode Switcher if available for verified product */}
                {scannedProduct.perServing && !isNotFoundInDB && (
                  <div className="flex gap-2 pt-0.5 font-mono text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setServingMode('serving');
                        setCustomQty(1);
                      }}
                      className={`flex-1 py-1.5 px-2 rounded-xl border text-center transition-colors min-h-[44px] cursor-pointer ${
                        servingMode === 'serving'
                          ? 'bg-accent/20 border-accent text-accent font-bold'
                          : 'bg-bg-card border-border text-text-muted hover:text-text-primary'
                      }`}
                    >
                      {t('scan2.perServing')} {scannedProduct.servingSize ? `(${scannedProduct.servingSize})` : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setServingMode('100g');
                        setCustomQty(100);
                      }}
                      className={`flex-1 py-1.5 px-2 rounded-xl border text-center transition-colors min-h-[44px] cursor-pointer ${
                        servingMode === '100g'
                          ? 'bg-accent/20 border-accent text-accent font-bold'
                          : 'bg-bg-card border-border text-text-muted hover:text-text-primary'
                      }`}
                    >
                      {t('scan2.per100g')}
                    </button>
                  </div>
                )}

                {/* Portion Quantity Stepper */}
                <div className="flex items-center justify-between p-2.5 rounded-xl bg-bg-card border border-border/70">
                  <span className="text-xs font-semibold text-text-secondary">{t('scan2.yourPortion')}</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={qtyText}
                      aria-label={t('scan2.yourPortion')}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === '' || /^\d*\.?\d*$/.test(v)) setQtyText(v);
                      }}
                      className="w-24 bg-bg-secondary border border-border rounded-lg py-1 px-2 text-center text-xs font-mono font-bold text-text-primary outline-none focus:border-accent tabular-nums"
                    />
                    <span className="text-xs font-mono text-text-muted">
                      {servingMode === 'serving' && !isNotFoundInDB ? t('scan2.servings') : 'g'}
                    </span>
                  </div>
                </div>

                {/* Calculated Portion Macros Grid */}
                <div className="grid grid-cols-4 gap-2 text-center font-mono">
                  <div className="p-2 rounded-xl bg-bg-card border border-border/80">
                    <span className="text-xs font-bold text-accent-text block">
                      {currentFoodItem.calories}
                    </span>
                    <span className="text-2xs text-text-muted uppercase">CAL</span>
                  </div>
                  <div className="p-2 rounded-xl bg-bg-card border border-border/80">
                    <span className="text-xs font-bold text-emerald-800 dark:text-emerald-400 block">
                      {round1(currentFoodItem.proteinG)}g
                    </span>
                    <span className="text-2xs text-text-muted uppercase">PRO</span>
                  </div>
                  <div className="p-2 rounded-xl bg-bg-card border border-border/80">
                    <span className="text-xs font-bold text-text-primary block">
                      {round1(currentFoodItem.carbsG)}g
                    </span>
                    <span className="text-2xs text-text-muted uppercase">CARB</span>
                  </div>
                  <div className="p-2 rounded-xl bg-bg-card border border-border/80">
                    <span className="text-xs font-bold text-text-primary block">
                      {round1(currentFoodItem.fatG)}g
                    </span>
                    <span className="text-2xs text-text-muted uppercase">FAT</span>
                  </div>
                </div>

                {/* Pin to Favorites Checkbox */}
                <label className="flex items-center gap-2 pt-1 min-h-[44px] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={isFavorite}
                    onChange={(e) => setIsFavorite(e.target.checked)}
                    className="accent-accent w-4 h-4 rounded"
                  />
                  <span className="text-xs text-text-secondary flex items-center gap-1 font-mono">
                    <Star className={`w-3.5 h-3.5 ${isFavorite ? 'text-accent fill-accent' : 'text-text-muted'}`} />
                    {t('scan2.pinFavorites')}
                  </span>
                </label>
              </div>

              {/* Question: Add to Today's Meals? */}
              <div className="p-3 rounded-2xl bg-accent/10 border border-accent/30 text-center space-y-1">
                <p className="text-xs font-bold text-text-primary">
                  {t('scan2.addQuestion', { name: currentFoodItem.name })}
                </p>
                <p className="text-xs text-text-muted">
                  {t('scan2.addDetail', { cal: currentFoodItem.calories, protein: currentFoodItem.proteinG })}
                </p>
              </div>

              {zeroConfirmName && zeroConfirmName === currentFoodItem.name && (
                <div
                  role="alert"
                  className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-center space-y-1"
                >
                  <p className="text-xs font-bold text-text-primary">
                    {t('scan2.zeroMacroTitle', { name: currentFoodItem.name })}
                  </p>
                  <p className="text-xs text-text-muted">{t('scan2.zeroMacroMsg')}</p>
                </div>
              )}

              {/* Action Buttons: Explicit User Confirmation */}
              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleScanAgain}
                  className="btn-secondary flex-1 py-2.5 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  {t('scan2.scanAnother')}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAddToMeal}
                  className="btn-primary flex-1 py-2.5 text-xs font-bold flex items-center justify-center gap-2 rounded-xl shadow-lg shadow-accent/20 cursor-pointer"
                >
                  <Check className="w-4 h-4 stroke-[3]" />
                  <span>{zeroConfirmName === currentFoodItem.name ? t('scan2.addAnyway') : t('scan2.addToMeals')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {aiLabelSnippet && (
        <ReportAIModal
          isOpen={showReportAI}
          onClose={() => setShowReportAI(false)}
          sourceFeature="AI Nutrition Label Scan"
          aiContentSnippet={aiLabelSnippet}
        />
      )}
    </div>
  );
}
