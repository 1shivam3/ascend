'use client';

import React, { useState, useRef, useCallback, useEffect, useReducer } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useKeyboardScrollIntoView } from '@/lib/keyboard-scroll';
import { useStore } from '@/lib/store';
import { useShallow } from 'zustand/react/shallow';
import {
  INITIAL_MEAL_SCAN_STATE,
  cameraPermissionReducer,
  isSelectFamily,
  mealScanReducer,
} from '@/lib/meal-scan-flow';
import { MealAnalysisResult, ScannedFoodItem, MealEntry, FoodItem, OilLevelId } from '@/lib/types';
import { analyzeMealPhoto, recalculateMealResult, generateOfflineMealEstimate } from '@/lib/ai-scan-meal';
import { computeMealConfidence } from '@/lib/scan-confidence';
import { itemNeedsConfirmation } from '@/lib/scan-verification';
import { scrubHealthClaims } from '@/lib/health-claims';
import { resolveIndianMeta, householdDraftFor } from '@/lib/indian-foods';
import { OIL_LEVELS, defaultOilForFood, applyOilDelta, tspForOilLevel, servingsForOil } from '@/lib/oil-adjust';
import { validateImageFile, resizeAndCompressImage, captureVideoFrame, MAX_IMAGE_DIMENSION } from '@/lib/image-processing';
import { estimateMacros } from '@/lib/macros';
import { tildeForFoods } from '@/lib/meal-display';
import { getLocalTodayStr, round1, formatCalories } from '@/lib/formatters';
import { useToast } from '@/components/ui/Toast';
import { warnIfSaveNotPersisted } from '@/lib/save-health-toast';
import TextInput from '@/components/ui/TextInput';
import ReportAIModal from '@/components/ReportAIModal';
import AiNoticeBanner from '@/components/AiNoticeBanner';
import { localizedUserMessage } from '@/lib/user-error';
import PermissionHelp from '@/components/ui/PermissionHelp';
import { getCurrentLanguage, useTranslation, type StringKey } from '@/lib/i18n';
import { useAppNavigation } from '@/lib/navigation';
import {
  Camera,
  Upload,
  X,
  Sparkles,
  CheckCircle2,
  Trash2,
  Edit2,
  RefreshCw,
  Plus,
  HelpCircle,
  AlertCircle,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  ArrowRight,
  Send,
  Zap,
  Check,
  Flag,
} from 'lucide-react';
import { DEFAULT_BODYWEIGHT_KG } from '@/lib/defaults';

interface ScanMealModalProps {
  isOpen: boolean;
  onClose: () => void;
  onMealSaved?: (meal: MealEntry) => void;
}

// Values stay English: they are sent to the analysis/estimate engines as
// data. Only the displayed label localizes (same index → label key).
const HIDDEN_INGREDIENT_OPTIONS = [
  '+ Extra Ghee / Oil',
  '+ Butter / Cream',
  '+ Sugar / Sweet',
  'Normal / Light Oil',
];

const HIDDEN_INGREDIENT_LABEL_KEYS: StringKey[] = [
  'scan.hiddenGhee',
  'scan.hiddenButter',
  'scan.hiddenSugar',
  'scan.hiddenNormal',
];

export default function ScanMealModal({ isOpen, onClose, onMealSaved }: ScanMealModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  // B2: keep the focused field visible when the keyboard opens —
  // this modal's nested scrollers defeat the browser's native
  // focus scroll once the viewport shrinks.
  useKeyboardScrollIntoView(modalRef, isOpen);
  const {
    userPortionPreferences,
    savePortionPreference,
    addMeal,
    meals,
    macroGoals,
    profile,
    creatineLogs,
    toggleCreatine,
  } = useStore(
    // PERF-10: selector + shallow compare — no re-render on
    // unrelated store writes.
    useShallow((s) => ({
      userPortionPreferences: s.userPortionPreferences,
      savePortionPreference: s.savePortionPreference,
      addMeal: s.addMeal,
      meals: s.meals,
      macroGoals: s.macroGoals,
      profile: s.profile,
      creatineLogs: s.creatineLogs,
      toggleCreatine: s.toggleCreatine,
    })),
  );
  const toast = useToast();
  const { t, language } = useTranslation();

  const fileInputRef = useRef<HTMLInputElement>(null);

  // In-app live camera state (bypasses Android OS camera intent to eliminate low-memory crash completely)
  // §29: the scan flow is one explicit state machine
  // (meal-scan-flow.ts) — the camera flags, denied flag, capture
  // flag, step and error string that used to be five separate
  // useStates are projections of it now. Camera permission is
  // its own small machine beside it.
  const [flow, dispatchFlow] = useReducer(mealScanReducer, INITIAL_MEAL_SCAN_STATE);
  const [, dispatchCameraPermission] = useReducer(cameraPermissionReducer, 'unknown');
  const step = flow.step;
  const isLiveCameraActive = flow.step === 'cameraLive' || flow.step === 'capturing';
  const isCapturingFrame = flow.step === 'capturing';
  const cameraDenied = flow.step === 'cameraDenied';
  const scanError = flow.step === 'error' ? flow.reason : null;
  const [cameraFacingMode, setCameraFacingMode] = useState<'environment' | 'user'>('environment');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Flow states: 'select' | 'analyzing' | 'review'

  // Input state: only stores the compact resized/compressed Blob (~80-150KB), NEVER raw 20MB Camera File!
  const [processedBlob, setProcessedBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const previewUrlRef = useRef<string | null>(null);
  const [userNotes, setUserNotes] = useState('');
  const [selectedHiddenIngredients, setSelectedHiddenIngredients] = useState<string[]>([]);

  // Result state
  const [analysis, setAnalysis] = useState<MealAnalysisResult | null>(null);
  const [showReportAI, setShowReportAI] = useState(false);
  // P0-4: indices of items the user edited or added by hand in this
  // result. Displayed confidence is COMPUTED (lib/scan-confidence)
  // over the current values; this set marks which items were scored
  // over user-supplied values (signal d).
  const [editedIndices, setEditedIndices] = useState<ReadonlySet<number>>(new Set());
  // P0-4: elapsed seconds on the analyzing step (progress signal next
  // to the photo thumbnail).
  const [scanElapsedSec, setScanElapsedSec] = useState(0);
  // Per-item ghee/oil answers in the review step (index → level). Photo AI
  // can't see absorbed ghee — this is the honesty correction, one tap.
  const [oilLevels, setOilLevels] = useState<Record<number, OilLevelId>>({});
  const [mealName, setMealName] = useState('');
  const [editingItemIndex, setEditingItemIndex] = useState<number | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editGrams, setEditGrams] = useState<number>(100);
  const [editCalories, setEditCalories] = useState<number>(0);
  const [editProtein, setEditProtein] = useState<number>(0);
  const [editCarbs, setEditCarbs] = useState<number>(0);
  const [editFat, setEditFat] = useState<number>(0);

  // Error state

  // "Tell AI" refinement state
  const [refinementInput, setRefinementInput] = useState('');
  const [isRefining, setIsRefining] = useState(false);

  // New item state
  const [showAddItem, setShowAddItem] = useState(false);
  const [newItemName, setNewItemName] = useState('');
  const [newItemGrams, setNewItemGrams] = useState(100);

  // Request cancellation ref to abort in-flight meal scans
  const scanAbortControllerRef = useRef<AbortController | null>(null);

  // Stop in-app camera stream and release camera hardware
  const stopCameraTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopLiveCamera = useCallback(() => {
    stopCameraTracks();
    dispatchFlow({ type: 'camera-closed' });
  }, [stopCameraTracks]);

  // Start in-app camera viewfinder (bypasses Android camera app to prevent low memory crashes)
  const startLiveCamera = useCallback(
    async (facing: 'environment' | 'user' = 'environment') => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        // Fallback: trigger file picker without capture attribute
        dispatchCameraPermission({ type: 'unsupported' });
        fileInputRef.current?.click();
        return;
      }

      // §29: the viewfinder mounts (cameraLive) while the
      // permission request resolves — same optimistic open as
      // before, now an explicit transition.
      dispatchCameraPermission({ type: 'request' });
      dispatchFlow({ type: 'camera-request' });
      setCameraFacingMode(facing);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        streamRef.current = stream;
        dispatchCameraPermission({ type: 'granted' });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err: any) {
        console.warn('Camera stream error:', err);
        if (err.name === 'NotAllowedError') {
          // Denied: show the PermissionHelp panel instead of silently
          // bouncing to the gallery — the user can still pick a photo
          // from the upload area below whenever they want.
          stopCameraTracks();
          dispatchCameraPermission({ type: 'denied' });
          dispatchFlow({ type: 'camera-denied' });
        } else {
          stopLiveCamera();
          dispatchCameraPermission({ type: 'error' });
          toast.info(t('scan.cameraUnavailable'), t('scan.cameraNotice'));
          fileInputRef.current?.click();
        }
      }
    },
    [stopLiveCamera, stopCameraTracks, toast]
  );

  // Snaps frame from in-app video element directly into compressed 1280px Blob
  const handleSnapFrame = async () => {
    if (!videoRef.current || flow.step !== 'cameraLive') return;

    dispatchFlow({ type: 'capture-start' });
    try {
      const { blob } = await captureVideoFrame(videoRef.current, {
        maxDimension: MAX_IMAGE_DIMENSION,
        quality: 0.75,
        format: 'image/jpeg',
      });

      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }

      const objectUrl = URL.createObjectURL(blob);
      previewUrlRef.current = objectUrl;

      // Stop camera hardware stream immediately
      stopCameraTracks();
      dispatchFlow({ type: 'capture-done' });

      setPreviewUrl(objectUrl);
      setProcessedBlob(blob);
    } catch (err: any) {
      console.error('Frame capture failed:', err);
      toast.error(t('scan.captureFailed'), t('scan.cameraNotice'));
      stopCameraTracks();
      dispatchFlow({ type: 'capture-failed' });
    }
  };

  const handleFlipCamera = () => {
    const nextFacing = cameraFacingMode === 'environment' ? 'user' : 'environment';
    startLiveCamera(nextFacing);
  };

  // REQUIREMENT 8: Safely revoke object URLs and stop camera when clearing or unmounting
  const cleanupPreview = useCallback(() => {
    stopLiveCamera();
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setProcessedBlob(null);
    dispatchFlow({ type: 'camera-closed' });
  }, [stopLiveCamera]);

  // Ensure object URLs and camera streams are released on unmount
  useEffect(() => {
    return () => {
      stopLiveCamera();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, [stopLiveCamera]);

  // Elapsed-time ticker for the analyzing step. The counter itself is
  // reset in startAnalysis (the only transition into 'analyzing') so
  // this effect only owns the interval.
  useEffect(() => {
    if (step !== 'analyzing') return;
    const id = setInterval(() => setScanElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [step]);

  const { registerBackHandler } = useAppNavigation();

  // If live camera is active inside the scanner, Back stops the camera
  useEffect(() => {
    if (!isOpen) return;
    if (isLiveCameraActive) {
      return registerBackHandler(() => {
        stopLiveCamera();
        return true;
      }, 120);
    }
  }, [isOpen, isLiveCameraActive, stopLiveCamera, registerBackHandler]);

  // If editing an item, Back dismisses editing
  useEffect(() => {
    if (!isOpen) return;
    if (editingItemIndex !== null || showAddItem) {
      return registerBackHandler(() => {
        setEditingItemIndex(null);
        setShowAddItem(false);
        return true;
      }, 110);
    }
  }, [isOpen, editingItemIndex, showAddItem, registerBackHandler]);

  // If ScanMealModal itself is open, Back closes it
  useEffect(() => {
    if (isOpen) {
      return registerBackHandler(() => {
        onClose();
        return true;
      }, 100);
    }
  }, [isOpen, onClose, registerBackHandler]);

  if (!isOpen) return null;

  const handleReset = () => {
    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort();
      scanAbortControllerRef.current = null;
    }
    stopLiveCamera();
    cleanupPreview();
    dispatchFlow({ type: 'reset' });
    setOilLevels({});
    setEditedIndices(new Set());
    setUserNotes('');
    setSelectedHiddenIngredients([]);
    setAnalysis(null);
    setMealName('');
    setEditingItemIndex(null);
    setRefinementInput('');
    setShowAddItem(false);
  };

  const handleClose = () => {
    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort();
      scanAbortControllerRef.current = null;
    }
    stopLiveCamera();
    handleReset();
    onClose();
  };

  const handleFileSelected = async (file: File) => {
    if (!file) return;

    dispatchFlow({ type: 'dismiss-error' });

    // REQUIREMENT 11: Maximum input size/resolution guard
    const validation = validateImageFile(file);
    if (!validation.valid) {
      const err = validation.error || t('scan.invalidImage');
      dispatchFlow({ type: 'file-error', reason: err });
      toast.error(err, t('scan.imageNotice'));
      return;
    }

    setIsProcessingImage(true);

    try {
      // REQUIREMENT 2 & 3: Immediately resize to max 1280px on longest side and compress to JPEG 0.75
      const { blob } = await resizeAndCompressImage(file, {
        maxDimension: 1280,
        quality: 0.75,
        format: 'image/jpeg',
      });

      // REQUIREMENT 8: Revoke any existing preview URL before allocating a new one
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }

      // REQUIREMENT 4 & 10: Create URL strictly for the small compressed blob (~80-150KB)
      const objectUrl = URL.createObjectURL(blob);
      previewUrlRef.current = objectUrl;

      // Update state with only the small compressed blob and object URL
      setPreviewUrl(objectUrl);
      setProcessedBlob(blob);
    } catch (err: any) {
      console.error('Image compression failed:', err);
      // REQUIREMENT 13 + QA4-016: never render raw err.message — the
      // central sanitizer maps memory/quota and everything else to
      // safe, actionable copy (no URLs, status codes, provider names).
      const message = localizedUserMessage(t, language, err, 'image', false);

      dispatchFlow({ type: 'file-error', reason: message });
      toast.error(message, t('scan.photoNotice'));
      cleanupPreview();
    } finally {
      setIsProcessingImage(false);
    }
  };

  const toggleHiddenIngredient = (item: string) => {
    setSelectedHiddenIngredients((prev) =>
      prev.includes(item) ? prev.filter((i) => i !== item) : [...prev, item]
    );
  };

  const applyLearnedPortionPreferences = (result: MealAnalysisResult): MealAnalysisResult => {
    const preferences = userPortionPreferences || {};
    // M1: even with no portion preferences, the result still passes
    // through recalculateMealResult for database verification — the
    // early return that used to sit here bypassed it entirely.
    if (Object.keys(preferences).length === 0) {
      return recalculateMealResult(result, result.items);
    }

    let hasChanges = false;
    const adjustedItems = result.items.map((item) => {
      const prefGrams = preferences[item.name.toLowerCase().trim()];
      if (prefGrams && prefGrams > 0 && prefGrams !== item.estimatedGrams) {
        hasChanges = true;
        const est = estimateMacros(item.name, prefGrams, 'g');
        return {
          ...item,
          estimatedGrams: prefGrams,
          quantity: `${prefGrams}g`,
          calories: est.calories,
          proteinG: est.proteinG,
          carbsG: est.carbsG,
          fatG: est.fatG,
        };
      }
      return item;
    });

    // M1 (bug program Phase 3): EVERY ingested result passes through
    // recalculateMealResult, which re-resolves macros from the
    // verified food database — not only when a portion preference
    // changed the grams. Model numbers never reach the review
    // unverified-by-default again.
    void hasChanges;
    return recalculateMealResult(result, adjustedItems);
  };

  const handleOfflineEstimate = () => {
    try {
      const rawResult = generateOfflineMealEstimate(
        userNotes.trim() || 'Standard balanced meal',
        selectedHiddenIngredients,
        previewUrl || undefined
      );
      const result = applyLearnedPortionPreferences(rawResult);
      setOilLevels({});
      setEditedIndices(new Set());
      setAnalysis(result);
      setMealName(result.mealName || t('scan.estimatedMealName'));
      dispatchFlow({ type: 'offline-estimate' });
      toast.info(t('scan.offlineEstimateMsg'), t('scan.offlineEstimateTitle'));
    } catch (err: any) {
      toast.error(t('scan.estimateErrorMsg'), t('scan.estimateErrorTitle'));
    }
  };

  const startAnalysis = async () => {
    if (!processedBlob) {
      toast.error(t('scan.noImageMsg'), t('scan.noImageTitle'));
      return;
    }

    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    scanAbortControllerRef.current = controller;

    setScanElapsedSec(0);
    dispatchFlow({ type: 'analyze-start' });
    try {
      const rawResult = await analyzeMealPhoto({
        file: processedBlob,
        userNotes: userNotes.trim(),
        hiddenIngredients: selectedHiddenIngredients,
        signal: controller.signal,
        language: getCurrentLanguage(),
      });

      const result = applyLearnedPortionPreferences(rawResult);
      setOilLevels({});
      setEditedIndices(new Set());
      setAnalysis(result);
      setMealName(result.mealName || t('scan.defaultMealName'));
      dispatchFlow({ type: 'analyze-succeeded', source: 'cloud' });
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.message?.toLowerCase().includes('abort')) {
        dispatchFlow({ type: 'analyze-aborted' });
        return;
      }
      console.error('Meal scan failed:', err);
      // QA4-016: ALL errors go through the central sanitizer now — the
      // old code only sanitized provider-named errors and rendered
      // err.message raw for everything else (URLs, status codes, JSON).
      const errorMsg = localizedUserMessage(t, language, err, 'scan', false);
      dispatchFlow({ type: 'analyze-failed', reason: errorMsg });
      toast.error(errorMsg, t('scan.noticeTitle'));
    } finally {
      if (scanAbortControllerRef.current === controller) {
        scanAbortControllerRef.current = null;
      }
    }
  };

  const openEditItem = (index: number) => {
    if (editingItemIndex === index) {
      setEditingItemIndex(null);
      return;
    }
    const targetItem = analysis?.items[index];
    if (!targetItem) return;

    setEditingItemIndex(index);
    setEditName(targetItem.name);
    setEditGrams(targetItem.estimatedGrams || 100);
    setEditCalories(targetItem.calories || 0);
    setEditProtein(targetItem.proteinG || 0);
    setEditCarbs(targetItem.carbsG || 0);
    setEditFat(targetItem.fatG || 0);
  };

  const handleEditGramsChange = (newGrams: number) => {
    setEditGrams(newGrams);
    if (!analysis || editingItemIndex === null) return;
    const targetItem = analysis.items[editingItemIndex];
    if (!targetItem) return;

    const oldGrams = targetItem.estimatedGrams > 0 ? targetItem.estimatedGrams : 100;
    if (newGrams > 0 && oldGrams > 0 && targetItem.calories > 0) {
      const ratio = newGrams / oldGrams;
      setEditCalories(Math.round(targetItem.calories * ratio));
      setEditProtein(Math.round(targetItem.proteinG * ratio * 10) / 10);
      setEditCarbs(Math.round(targetItem.carbsG * ratio * 10) / 10);
      setEditFat(Math.round(targetItem.fatG * ratio * 10) / 10);
    } else if (newGrams > 0) {
      const est = estimateMacros(editName || targetItem.name, newGrams, 'g');
      setEditCalories(est.calories);
      setEditProtein(est.proteinG);
      setEditCarbs(est.carbsG);
      setEditFat(est.fatG);
    }
  };

  const handleSaveItemEdit = (index: number) => {
    if (!analysis) return;
    const itemsCopy = [...analysis.items];
    const targetItem = itemsCopy[index];
    if (!targetItem) return;

    const finalName = editName.trim() || targetItem.name;
    const finalGrams = editGrams > 0 ? editGrams : 100;
    const finalCalories = Math.max(0, Math.round(Number(editCalories) || 0));
    const finalProtein = Math.max(0, Math.round((Number(editProtein) || 0) * 10) / 10);
    const finalCarbs = Math.max(0, Math.round((Number(editCarbs) || 0) * 10) / 10);
    const finalFat = Math.max(0, Math.round((Number(editFat) || 0) * 10) / 10);

    // Save portion preference for future auto-calibration
    savePortionPreference(finalName, finalGrams);

    // M1: when the saved values differ from what the food database
    // gives for this name + grams, the USER is the source — their
    // numbers are kept verbatim and the item counts as verified-by-
    // user. Values equal to the DB estimate are left unstamped so
    // the recalculation marks them 'database'.
    const dbEst = estimateMacros(finalName, finalGrams, 'g');
    const userSourced =
      Math.abs(finalCalories - dbEst.calories) > 1 ||
      Math.abs(finalProtein - dbEst.proteinG) > 0.15 ||
      Math.abs(finalCarbs - dbEst.carbsG) > 0.15 ||
      Math.abs(finalFat - dbEst.fatG) > 0.15;
    itemsCopy[index] = {
      ...targetItem,
      name: finalName,
      estimatedGrams: finalGrams,
      quantity: `${finalGrams}g`,
      calories: finalCalories,
      proteinG: finalProtein,
      carbsG: finalCarbs,
      fatG: finalFat,
      macroSource: userSourced ? 'user' : undefined,
      userConfirmed: userSourced ? true : targetItem.userConfirmed,
    };

    const updated = recalculateMealResult(analysis, itemsCopy);
    setAnalysis(updated);
    setEditedIndices((prev) => new Set(prev).add(index));
    setEditingItemIndex(null);
    toast.success(
      t('scan.itemUpdated', { name: finalName, grams: finalGrams, kcal: finalCalories }),
      t('scan.itemUpdatedTitle')
    );
  };

  /** M1: the user accepts an unverified estimate as-is. The numbers
   * stay flagged with their real source; the flag only records that
   * the user saw the "Not verified" state and chose to keep it. */
  const handleConfirmItem = (index: number) => {
    if (!analysis) return;
    setAnalysis({
      ...analysis,
      items: analysis.items.map((it, i) =>
        i === index ? { ...it, userConfirmed: true } : it
      ),
    });
  };

  const handleDeleteItem = (index: number) => {
    if (!analysis) return;
    const updatedItems = analysis.items.filter((_, i) => i !== index);
    if (updatedItems.length === 0) {
      toast.error(t('scan.mealNeedsItem'), t('scan.cannotDeleteTitle'));
      return;
    }
    const updated = recalculateMealResult(analysis, updatedItems);
    setAnalysis(updated);
    // Keep edit flags aligned after the index shift.
    setEditedIndices((prev) => {
      const next = new Set<number>();
      prev.forEach((i) => {
        if (i < index) next.add(i);
        else if (i > index) next.add(i - 1);
      });
      return next;
    });
  };

  const handleAddNewItem = () => {
    if (!analysis || !newItemName.trim()) return;
    const grams = newItemGrams > 0 ? newItemGrams : 100;
    const est = estimateMacros(newItemName.trim(), grams, 'g');

    const newItem: ScannedFoodItem = {
      name: newItemName.trim(),
      quantity: `${grams}g`,
      estimatedGrams: grams,
      calories: est.calories,
      proteinG: est.proteinG,
      carbsG: est.carbsG,
      fatG: est.fatG,
      confidence: 'high',
    };

    const updated = recalculateMealResult(analysis, [...analysis.items, newItem]);
    setAnalysis(updated);
    // A hand-added item is user-supplied data (signal d).
    setEditedIndices((prev) => new Set(prev).add(analysis.items.length));
    setNewItemName('');
    setNewItemGrams(100);
    setShowAddItem(false);
    toast.success(t('scan.itemAdded', { name: newItem.name, grams }), t('scan.itemAddedTitle'));
  };

  // "Tell AI" refinement
  const handleRefineWithAI = async () => {
    if (!analysis || !refinementInput.trim()) return;
    setIsRefining(true);

    const inputLower = refinementInput.toLowerCase();
    const itemsCopy = [...analysis.items];

    // Check if input mentions specific grams or items
    let matched = false;
    const refinedIndices: number[] = [];
    itemsCopy.forEach((item, idx) => {
      if (inputLower.includes(item.name.toLowerCase().split(' ')[0])) {
        const gramMatch = inputLower.match(/(\d+)\s*g/);
        if (gramMatch) {
          const grams = parseInt(gramMatch[1], 10);
          const est = estimateMacros(item.name, grams, 'g');
          itemsCopy[idx] = {
            ...item,
            estimatedGrams: grams,
            quantity: `${grams}g`,
            calories: est.calories,
            proteinG: est.proteinG,
            carbsG: est.carbsG,
            fatG: est.fatG,
          };
          matched = true;
          refinedIndices.push(idx);
        }
      }
    });

    if (matched) {
      const updated = recalculateMealResult(analysis, itemsCopy);
      setAnalysis(updated);
      setEditedIndices((prev) => {
        const next = new Set(prev);
        refinedIndices.forEach((i) => next.add(i));
        return next;
      });
      // This path is a purely local edit (regex match + offline DB
      // re-estimate) — no AI call happens, so it is labelled with the
      // honest offline label, never "AI Adjusted".
      toast.success(t('scan.localAdjustMsg'), t('scan.offlineAdjustTitle'));
      setRefinementInput('');
      setIsRefining(false);
      return;
    }

    // If more complex or re-evaluating with photo, re-run analysis with feedback notes
    if (processedBlob) {
      try {
        const refinedResult = await analyzeMealPhoto({
          file: processedBlob,
          userNotes: `${userNotes ? userNotes + '. ' : ''}Correction from user: ${refinementInput.trim()}`,
          hiddenIngredients: selectedHiddenIngredients,
          language: getCurrentLanguage(),
        });
        setOilLevels({});
        setEditedIndices(new Set());
        // M1: refined results re-verify against the food database too.
        setAnalysis(recalculateMealResult(refinedResult, refinedResult.items));
        dispatchFlow({ type: 'analyze-succeeded', source: 'refined' });
        toast.success(t('scan.aiRefinedMsg'), t('scan.aiRefinedTitle'));
        setRefinementInput('');
      } catch {
        toast.info(t('scan.offlineAdjustMsg'), t('scan.offlineAdjustTitle'));
      }
    }

    setIsRefining(false);
  };

  const handleSaveToNutrition = () => {
    if (!analysis || analysis.items.length === 0) return;
    // M1 defense in depth: the button is disabled in this state, but
    // the handler refuses too — an unverified estimate is never
    // logged silently.
    if (analysis.items.some((it) => itemNeedsConfirmation(it))) {
      toast.error(t('scan.confirmHint', {
        count: analysis.items.filter((it) => itemNeedsConfirmation(it)).length,
      }), t('scan.notVerified'));
      return;
    }

    const today = getLocalTodayStr();
    const validFoods: FoodItem[] = analysis.items.map((it, idx) => {
      // Apply the user's ghee/oil answer on top of the AI draft — the AI
      // cannot see absorbed fat, the user can correct it in one tap.
      const oilDefault = defaultOilForFood(it.name);
      const level = oilLevels[idx] ?? oilDefault?.level;
      // The DB assumption is per standard serving — a 300 g (2 katori)
      // portion carries twice the assumed oil, so scale the delta.
      const servings = servingsForOil(it.name, undefined, undefined, it.estimatedGrams);
      const adj =
        oilDefault && level
          ? applyOilDelta(it, oilDefault.assumedTsp * servings, tspForOilLevel(level) * servings)
          : it;
      // Drafts land in household units when the grams map cleanly
      // ("2 katori dal"), grams otherwise.
      const draft = householdDraftFor(it.name, it.estimatedGrams);
      return {
        name: it.name,
        quantity: draft ? draft.quantity : it.estimatedGrams,
        unit: draft ? draft.unit : 'g',
        calories: adj.calories,
        proteinG: it.proteinG,
        carbsG: it.carbsG,
        fatG: adj.fatG,
        oilLevel: oilDefault && level ? level : undefined,
        oilAssumedTsp: oilDefault?.assumedTsp,
      };
    });

    const newMeal: MealEntry = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `meal_${Date.now()}`,
      date: today,
      name: mealName.trim() || t('scan.defaultMealName'),
      foods: validFoods,
    };

    addMeal(newMeal);

    // Feedback must quote what was actually saved — the AI totals omit
    // the user's ghee/oil corrections, so the day total used to jump by
    // more than the toast claimed (R3 finding).
    const savedCalories = Math.round(validFoods.reduce((s, f) => s + (f.calories || 0), 0));
    const savedProtein = Math.round(validFoods.reduce((s, f) => s + (f.proteinG || 0), 0));

    // Calculate remaining protein for immediate feedback
    const todayMeals = meals.filter((m) => m.date === today);
    const existingProtein = todayMeals.flatMap((m) => m.foods).reduce((sum, f) => sum + (f.proteinG || 0), 0);
    const currentProteinTotal = Math.round(existingProtein + savedProtein);
    const targetProtein = macroGoals?.proteinG || Math.round((profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG) * 2);
    const remainingProtein = Math.max(0, targetProtein - currentProteinTotal);

    toast.success(
      t('scan.mealLogged', {
        kcal: savedCalories,
        protein: savedProtein,
        today: currentProteinTotal,
        target: targetProtein,
        tilde: tildeForFoods(validFoods),
      }),
      t('scan.mealLoggedTitle')
    );
    warnIfSaveNotPersisted(toast, t); // P3-C4

    if (onMealSaved) {
      onMealSaved(newMeal);
    }

    handleClose();
  };

  return (
    <div ref={modalRef} {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-fade-in overflow-y-auto">
      {/* Hidden file input for Gallery / Fallback (no capture attribute to prevent OS camera low-memory kills) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        aria-label={t('scan.uploadGallery')}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Clear input value immediately so user can retry or select another photo cleanly
          e.target.value = '';
          if (!file) return;
          handleFileSelected(file);
        }}
      />

      <div className="bg-bg-card border border-border rounded-2xl w-full max-w-lg shadow-2xl relative animate-scale-in my-auto overflow-hidden">
        {/* Task 1.2: first-use AI disclosure (once, local, non-blocking) */}
        <div className="px-4 sm:px-5 pt-4">
          <AiNoticeBanner feature="meal-scan" />
        </div>
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-border">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-accent/15 flex items-center justify-center text-accent">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-black text-base sm:text-lg text-text-primary tracking-tight leading-tight">
                {t('scan.title')}
              </h2>
              <p className="text-xs text-text-muted font-sans mt-0.5">
                {t('scan.subtitle')}
              </p>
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

        {/* ── STEP 1: SELECT / CAPTURE PHOTO ───────────────────────────────── */}
        {isSelectFamily(flow) && (
          <div className="p-4 sm:p-5 space-y-4 max-h-[80vh] overflow-y-auto">
            {scanError && (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-800 dark:text-red-300 dark:text-red-400 space-y-2 animate-fade-in">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-800 dark:text-red-300" />
                  <div className="space-y-1 flex-1">
                    <span className="font-bold block">{t('scan.notice')}</span>
                    <p className="text-xs text-text-muted leading-relaxed">{scanError}</p>
                  </div>
                </div>

                {/* Quick actions for error recovery */}
                <div className="flex items-center gap-2 pt-1 border-t border-red-500/20">
                  <button
                    type="button"
                    onClick={handleOfflineEstimate}
                    className="text-xs font-semibold text-accent-text hover:underline flex items-center gap-1"
                  >
                    <Zap className="w-3 h-3 text-amber-800 dark:text-amber-400" />
                    <span>{t('scan.estimateOfflineDb')}</span>
                  </button>
                </div>
              </div>
            )}

            {cameraDenied && !isLiveCameraActive && (
              <PermissionHelp
                permission="camera"
                onRetry={() => startLiveCamera()}
              />
            )}

            {/* Upload Area / Live In-App Camera Viewfinder / Processing State */}
            {isLiveCameraActive ? (
              <div className="space-y-3 animate-fade-in">
                <div className="relative rounded-2xl overflow-hidden border border-border aspect-video bg-black flex items-center justify-center shadow-inner">
                  <video
                    ref={videoRef}
                    playsInline
                    autoPlay
                    muted
                    className="w-full h-full object-cover"
                  />

                  {/* Framing viewfinder guide */}
                  <div className="absolute inset-4 rounded-xl border border-white/20 pointer-events-none flex items-center justify-center">
                    <div className="w-8 h-8 border-t-2 border-l-2 border-accent absolute top-0 left-0 rounded-tl" />
                    <div className="w-8 h-8 border-t-2 border-r-2 border-accent absolute top-0 right-0 rounded-tr" />
                    <div className="w-8 h-8 border-b-2 border-l-2 border-accent absolute bottom-0 left-0 rounded-bl" />
                    <div className="w-8 h-8 border-b-2 border-r-2 border-accent absolute bottom-0 right-0 rounded-br" />
                    <span className="text-2xs font-mono font-bold uppercase tracking-wider text-white/90 bg-black/60 px-2.5 py-0.5 rounded-full border border-white/10 shadow-xs">
                      {t('scan.framePlate')}
                    </span>
                  </div>

                  {/* Top action controls: Flip Camera & Close Camera */}
                  <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleFlipCamera}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors shadow-sm"
                      title={t('scan.flipCamera')}
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={stopLiveCamera}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors shadow-sm"
                      title={t('scan.closeCamera')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Shutter Button & Choose File fallback */}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSnapFrame}
                    disabled={isCapturingFrame}
                    className="btn-primary flex-1 py-3 text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-accent/25"
                  >
                    <Camera className="w-4 h-4" />
                    <span>{isCapturingFrame ? t('scan.capturing') : t('scan.snapPhoto')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopLiveCamera();
                      fileInputRef.current?.click();
                    }}
                    className="btn-secondary py-3 px-3.5 text-xs font-bold flex items-center justify-center gap-1.5"
                    title={t('scan.uploadInstead')}
                  >
                    <Upload className="w-4 h-4 text-accent" />
                    <span className="hidden sm:inline">{t('scan.chooseFile')}</span>
                  </button>
                </div>
              </div>
            ) : isProcessingImage ? (
              <div className="border border-border rounded-2xl p-8 text-center bg-bg-secondary/20 space-y-3 animate-fade-in">
                <RefreshCw className="w-7 h-7 mx-auto animate-spin text-accent" />
                <div className="space-y-1">
                  <h4 className="font-bold text-xs sm:text-sm text-text-primary">
                    {t('scan.optimizing')}
                  </h4>
                  <p className="text-xs text-text-muted">
                    {t('scan.optimizingHint')}
                  </p>
                </div>
              </div>
            ) : !previewUrl ? (
              <div className="border-2 border-dashed border-border hover:border-accent/60 rounded-2xl p-6 text-center transition-colors bg-bg-secondary/20 space-y-4">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-accent/10 flex items-center justify-center text-accent">
                  <Camera className="w-7 h-7" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-text-primary">
                    {t('scan.captureOrUpload')}
                  </h3>
                  <p className="text-xs text-text-muted mt-1 max-w-xs mx-auto">
                    {t('scan.captureHint')}
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => startLiveCamera('environment')}
                    className="btn-primary flex-1 py-2.5 text-xs font-bold flex items-center justify-center gap-2 shadow-xs"
                  >
                    <Camera className="w-4 h-4" />
                    <span>{t('scan.takePhoto')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-secondary flex-1 py-2.5 text-xs font-bold flex items-center justify-center gap-2"
                  >
                    <Upload className="w-4 h-4 text-accent" />
                    <span>{t('scan.uploadGallery')}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="relative rounded-2xl overflow-hidden border border-border aspect-video bg-black/40 flex items-center justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={previewUrl}
                    alt={t('scan.mealPreviewAlt')}
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      cleanupPreview();
                    }}
                    className="absolute top-2.5 right-2.5 min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors"
                    title={t('scan.changePhoto')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Scan + Describe / Context hints */}
                <div className="space-y-2">
                  <label htmlFor="scan-meal-notes" className="text-2xs font-bold uppercase tracking-wider text-text-muted block">
                    {t('scan.describeLabel')}
                  </label>
                  <input
                    id="scan-meal-notes"
                    type="text"
                    value={userNotes}
                    onChange={(e) => setUserNotes(e.target.value)}
                    placeholder={t('scan.describePlaceholder')}
                    className="w-full py-2 px-3 rounded-xl bg-bg-secondary border border-border text-xs text-text-primary focus:border-accent outline-none placeholder:text-text-muted"
                  />
                </div>

                {/* "Anything I can't see?" pills */}
                <div className="space-y-1.5 pt-1">
                  <span className="text-2xs font-bold uppercase tracking-wider text-text-muted block">
                    {t('scan.cantSee')}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {HIDDEN_INGREDIENT_OPTIONS.map((opt, optIdx) => {
                      const isSelected = selectedHiddenIngredients.includes(opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => toggleHiddenIngredient(opt)}
                          className={`text-xs font-semibold py-1 px-2.5 rounded-lg border transition-colors ${
                            isSelected
                              ? 'bg-accent/15 border-accent text-accent-text'
                              : 'bg-bg-secondary border-border text-text-secondary hover:border-accent/40'
                          }`}
                        >
                          {t(HIDDEN_INGREDIENT_LABEL_KEYS[optIdx])}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Action CTA */}
                <button
                  type="button"
                  onClick={startAnalysis}
                  className="btn-primary w-full py-3 text-sm font-bold flex items-center justify-center gap-2 shadow-md shadow-accent/20 mt-2"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{t('scan.analyzeCta')}</span>
                </button>

                <div className="flex items-center justify-center gap-2 pt-1 text-xs text-text-muted">
                  <span>{t('scan.preferOffline')}</span>
                  <button
                    type="button"
                    onClick={handleOfflineEstimate}
                    className="text-accent underline font-semibold hover:text-accent-text flex items-center gap-1"
                  >
                    <Zap className="w-3 h-3 text-amber-800 dark:text-amber-400" />
                    <span>{t('scan.estimateOfflineDb')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── STEP 2: ANALYZING ANIMATION ──────────────────────────────────── */}
        {step === 'analyzing' && (
          <div className="p-8 sm:p-12 text-center space-y-4">
            {/* P0-4: the user's own photo stays visible while the scan
                runs, with a live elapsed-time progress signal. */}
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={t('scan.mealPreviewAlt')}
                width={96}
                height={96}
                decoding="async"
                className="w-24 h-24 mx-auto rounded-2xl object-cover border border-border shadow-xs"
              />
            ) : (
              <div className="w-16 h-16 mx-auto rounded-2xl bg-accent/10 border border-accent/30 flex items-center justify-center text-accent relative">
                <Sparkles className="w-8 h-8" />
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="font-black text-lg text-text-primary">
                {t('scan.analyzingTitle')}
              </h3>
              <p className="text-xs text-text-muted max-w-xs mx-auto">
                {t('scan.analyzingHint')}
              </p>
            </div>

            <div className="flex items-center justify-center gap-1.5 text-xs text-text-secondary font-mono">
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-accent" />
              <span>{t('scan.checkingDb')}</span>
              <span aria-hidden="true">•</span>
              <span>{t('scan.elapsed', { sec: scanElapsedSec })}</span>
            </div>

            <div className="pt-3 flex flex-col sm:flex-row items-center justify-center gap-2 max-w-xs mx-auto">
              <button
                type="button"
                onClick={() => {
                  if (scanAbortControllerRef.current) {
                    scanAbortControllerRef.current.abort();
                    scanAbortControllerRef.current = null;
                  }
                  dispatchFlow({ type: 'analyze-aborted' });
                }}
                className="btn-secondary w-full py-2 text-xs font-semibold"
              >
                {t('scan.cancelScan')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (scanAbortControllerRef.current) {
                    scanAbortControllerRef.current.abort();
                    scanAbortControllerRef.current = null;
                  }
                  handleOfflineEstimate();
                }}
                className="btn-ghost w-full py-2 text-xs text-accent-text font-semibold hover:bg-accent/10 flex items-center justify-center gap-1"
              >
                <Zap className="w-3.5 h-3.5 text-amber-800 dark:text-amber-400" />
                <span>{t('scan.instantOffline')}</span>
              </button>
            </div>
          </div>
        )}

        {/* ── STEP 3: REVIEW / "LOOKS RIGHT?" STEP ──────────────────────────── */}
        {step === 'review' && analysis && (() => {
          const isEmptyDetection = analysis.items.length === 0;
          const hasCreatine = analysis.items.some((item) =>
            item.name.toLowerCase().includes('creatine')
          );
          const todayStr = getLocalTodayStr();
          const isCreatineLoggedToday = !!creatineLogs?.[todayStr]?.taken;
          // P0-4: displayed confidence is computed from checkable
          // signals (DB match, portion plausibility, item-set
          // consistency, user edits) — the model's self-reported
          // confidence (analysis.confidence / item.confidence) is
          // never rendered.
          const confidence = computeMealConfidence(analysis.items, {
            hiddenIngredients: analysis.hiddenIngredients,
            editedIndices,
          });

          return (
            <div className="p-4 sm:p-5 max-h-[80vh] flex flex-col gap-4">
              {/* §29: the review shows WHERE the result came from —
                  the source travels in the flow state itself. */}
              {flow.step === 'review' && (
                <p className="text-2xs font-semibold uppercase tracking-wider text-text-muted">
                  {t(
                    flow.source === 'offline'
                      ? 'scan.sourceOffline'
                      : flow.source === 'refined'
                        ? 'scan.sourceRefined'
                        : 'scan.sourceCloud'
                  )}
                </p>
              )}
              {isEmptyDetection ? (
                /* Empty / Non-food detection state */
                <div className="space-y-4 overflow-y-auto min-h-0">
                  <div className="p-5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-center space-y-3">
                    <div className="w-12 h-12 mx-auto rounded-xl bg-amber-500/20 flex items-center justify-center text-amber-800 dark:text-amber-400">
                      <AlertCircle className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="font-black text-sm sm:text-base text-text-primary">
                        {analysis.mealName && !analysis.mealName.toLowerCase().includes('scanned')
                          ? analysis.mealName
                          : t('scan.noFoodDetected')}
                      </h3>
                      <p className="text-xs text-text-muted max-w-sm mx-auto leading-relaxed">
                        {analysis.coachingNote || t('scan.noFoodHint')}
                      </p>
                    </div>

                    <div className="text-xs text-text-secondary bg-bg-secondary/60 p-3 rounded-xl border border-border text-left space-y-1.5">
                      <span className="font-bold text-text-primary flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-accent" />
                        <span>{t('scan.tipsTitle')}</span>
                      </span>
                      <ul className="list-disc list-inside space-y-1 text-text-muted">
                        <li>{t('scan.tip1')}</li>
                        <li>{t('scan.tip2')}</li>
                        <li>{t('scan.tip3')}</li>
                      </ul>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowReportAI(true)}
                      aria-label={t('common.reportAiContent')}
                      title={t('common.reportAiContent')}
                      data-testid="report-ai-scan-meal-empty"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-text-muted hover:text-danger transition-colors"
                    >
                      <Flag className="w-3 h-3" />
                      <span>{t('common.reportAiResult')}</span>
                    </button>
                  </div>

                  {/* Manual entry fallback */}
                  {showAddItem ? (
                    <div className="p-3.5 rounded-xl border border-accent/30 bg-accent/5 space-y-2.5 animate-fade-in">
                      <span className="text-xs font-bold text-text-primary block">
                        {t('scan.addItemManually')}
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <TextInput
                          placeholder={t('scan.itemPlaceholder')}
                          aria-label={t('scan.addItemManually')}
                          value={newItemName}
                          onChange={setNewItemName}
                          className="py-1.5 px-2.5 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent"
                        />
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            placeholder={t('scan.gramsPlaceholder')}
                            aria-label={t('scan.portionWeight')}
                            value={newItemGrams || ''}
                            onChange={(e) => setNewItemGrams(Number(e.target.value))}
                            className="w-20 py-1.5 px-2 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent"
                          />
                          <span className="text-xs text-text-muted">g</span>
                          <button
                            type="button"
                            onClick={handleAddNewItem}
                            disabled={!newItemName.trim()}
                            className="btn-primary py-1.5 px-2.5 text-xs font-bold"
                          >
                            {t('common.add')}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAddItem(true)}
                        className="btn-secondary flex-1 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5"
                      >
                        <Plus className="w-4 h-4" />
                        <span>{t('scan.enterItemManually')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          cleanupPreview();
                          dispatchFlow({ type: 'reset' });
                        }}
                        className="btn-primary flex-1 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5"
                      >
                        <Camera className="w-4 h-4" />
                        <span>{t('scan.retakePhoto')}</span>
                      </button>
                    </div>
                  )}

                  {/* Empty Detection Actions */}
                  <div className="flex gap-2 pt-2 border-t border-border">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="btn-secondary py-2.5 text-xs font-semibold flex-1"
                    >
                      {t('common.close')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        cleanupPreview();
                        dispatchFlow({ type: 'reset' });
                      }}
                      className="btn-primary py-2.5 text-xs font-bold flex-1 flex items-center justify-center gap-1.5"
                    >
                      <Camera className="w-4 h-4" />
                      <span>{t('scan.scanAnother')}</span>
                    </button>
                  </div>
                </div>
              ) : (
                /* Successful Detection Review State */
                <>
                  {/* MEAL ESTIMATE Summary Header */}
                  <div className="card p-4 bg-bg-card border border-border space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="section-title text-2xs mb-0">{t('scan.mealEstimate')}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-bg-secondary text-text-muted border border-border">
                          {t('scan.estimatedBadge')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowReportAI(true)}
                          aria-label={t('common.reportAiContent')}
                          title={t('common.reportAiContent')}
                          data-testid="report-ai-scan-meal"
                          className="p-1.5 rounded-lg text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-baseline gap-2 pt-0.5">
                      <span className="text-3xl font-black text-accent font-sans">
                        ~{analysis.totalCalories}
                      </span>
                      <span className="text-sm font-semibold text-text-muted">kcal</span>
                    </div>

                    <div className="flex items-center gap-2 text-xs font-semibold text-text-secondary pt-0.5">
                      <span className="text-macro-protein font-bold">{t('scan.proteinSuffix', { amount: analysis.totalProtein })}</span>
                      <span>•</span>
                      <span className="text-text-primary">{t('scan.carbsSuffix', { amount: analysis.totalCarbs })}</span>
                      <span>•</span>
                      <span className="text-text-primary">{t('scan.fatSuffix', { amount: analysis.totalFat })}</span>
                    </div>
                    <p className="text-xs text-text-muted pt-0.5">
                      {t('scan.overallConfidence', {
                        level:
                          confidence.level === 'high'
                            ? t('scan.confHigh')
                            : confidence.level === 'medium'
                            ? t('scan.confMedium')
                            : t('scan.confLow'),
                      })}
                    </p>

                    <p className="text-xs text-text-muted border-t border-border/60 pt-2 mt-1">
                      {t('scan.reviewHint')}
                    </p>
                  </div>

                  {/* P0-4: the summary card above (Estimated badge +
                      meal total) stays pinned outside this scroll
                      region; only the detail below scrolls. */}
                  <div className="space-y-4 overflow-y-auto min-h-0 pr-0.5">
                  {/* Creatine Habit Quick-Action Card if detected */}
                  {hasCreatine && (
                    <div className="p-3.5 rounded-xl bg-creatine/10 border border-creatine/40 space-y-2 animate-fade-in">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-lg bg-creatine/20 flex items-center justify-center text-warning">
                            <Zap className="w-3.5 h-3.5" />
                          </div>
                          <span className="font-bold text-xs text-text-primary">
                            {t('scan.creatineDetected')}
                          </span>
                        </div>
                        {isCreatineLoggedToday ? (
                          <span className="text-2xs font-semibold px-2 py-0.5 rounded bg-success/15 text-success flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> {t('scan.loggedToday')}
                          </span>
                        ) : (
                          <span className="text-2xs font-semibold px-2 py-0.5 rounded bg-creatine/20 text-warning font-mono">
                            {t('scan.dailyHabit')}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-text-muted leading-relaxed">
                        {t('scan.creatineNote')}
                      </p>
                      {!isCreatineLoggedToday && (
                        <button
                          type="button"
                          onClick={() => {
                            toggleCreatine(todayStr, 5);
                            toast.success(t('scan.creatineTakenMsg'), t('scan.creatineTitle'));
                          }}
                          className="w-full py-2 px-3 rounded-lg bg-accent text-accent-on hover:bg-accent-dim hover:text-accent-on-dim font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-sm"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{t('scan.markCreatine')}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Editable Meal Name */}
                  <div>
                    <label htmlFor="scan-meal-name" className="text-2xs font-bold uppercase tracking-wider text-text-muted block mb-1">
                      {t('scan.mealNameLabel')}
                    </label>
                    <input
                      id="scan-meal-name"
                      type="text"
                      value={mealName}
                      onChange={(e) => setMealName(e.target.value)}
                      className="w-full py-1.5 px-3 rounded-xl bg-bg-secondary border border-border text-sm font-bold text-text-primary focus:border-accent outline-none"
                    />
                  </div>

                  {/* Food items breakdown list */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-2xs font-bold uppercase tracking-wider text-text-muted">
                        {t('scan.detectedFoods', { count: analysis.items.length })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAddItem(true)}
                        className="text-xs font-bold text-accent-text hover:underline flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t('scan.addItem')}</span>
                      </button>
                    </div>

                    {/* Add item form modal inline */}
                    {showAddItem && (
                      <div className="p-3 rounded-xl border border-accent/30 bg-accent/5 space-y-2.5 animate-fade-in">
                        <span className="text-xs font-bold text-text-primary block">
                          {t('scan.addFoodItem')}
                        </span>
                        <div className="grid grid-cols-2 gap-2">
                          <TextInput
                            placeholder={t('scan.foodNamePlaceholder')}
                            aria-label={t('scan.foodNameLabel')}
                            value={newItemName}
                            onChange={setNewItemName}
                            className="py-1.5 px-2.5 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent"
                          />
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              placeholder={t('scan.gramsPlaceholder')}
                              aria-label={t('scan.portionWeight')}
                              value={newItemGrams || ''}
                              onChange={(e) => setNewItemGrams(Number(e.target.value))}
                              className="w-20 py-1.5 px-2 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent"
                            />
                            <span className="text-xs text-text-muted">g</span>
                            <button
                              type="button"
                              onClick={handleAddNewItem}
                              disabled={!newItemName.trim()}
                              className="btn-primary py-1.5 px-2.5 text-xs font-bold"
                            >
                              {t('common.add')}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="space-y-2">
                      {analysis.items.map((item, idx) => {
                        const isEditing = editingItemIndex === idx;
                        const itemLevel = confidence.perItem[idx]?.level ?? 'low';
                        const oilDefault = defaultOilForFood(item.name);
                        const oilLevel = oilLevels[idx] ?? oilDefault?.level;
                        const servings = servingsForOil(item.name, undefined, undefined, item.estimatedGrams);
                        const adjItem =
                          oilDefault && oilLevel
                            ? applyOilDelta(item, oilDefault.assumedTsp * servings, tspForOilLevel(oilLevel) * servings)
                            : item;
                        const householdDraft = householdDraftFor(item.name, item.estimatedGrams);

                        return (
                          <div
                            key={idx}
                            className="p-3 rounded-xl border border-border bg-bg-card hover:border-border/80 transition-colors space-y-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-bold text-xs sm:text-sm text-text-primary">
                                    {item.name}
                                  </span>
                                  {/* SIM-P3-02: per-item confidence is
                                      shown so a weak guess does not look
                                      as certain as a clean read. P0-4:
                                      the level is COMPUTED from
                                      checkable signals (scan-confidence),
                                      never the model's self-report. */}
                                  <span className={`text-2xs font-mono font-semibold uppercase tracking-wide ${
                                    itemLevel === 'high'
                                      ? 'text-emerald-800 dark:text-emerald-400'
                                      : itemLevel === 'medium'
                                      ? 'text-amber-800 dark:text-amber-400'
                                      : 'text-danger'
                                  }`}>
                                    {itemLevel === 'high'
                                      ? t('scan.confHigh')
                                      : itemLevel === 'medium'
                                      ? t('scan.confMedium')
                                      : t('scan.confLow')}
                                  </span>
                                </div>
                                <span className="text-xs text-text-secondary mt-0.5 block">
                                  {item.quantity} (~{item.estimatedGrams}g)
                                  {householdDraft
                                    ? ` ≈ ${householdDraft.quantity} ${householdDraft.unit}`
                                    : ''}
                                  {item.preparation ? ` • ${item.preparation}` : ''}
                                </span>
                                {/* M1: where this item's numbers came
                                    from. Verified database values say
                                    so; anything else is labelled an
                                    unverified estimate with a confirm
                                    action — never presented as fact. */}
                                {item.verified ? (
                                  <span className="text-xs text-emerald-800 dark:text-emerald-400 font-semibold mt-0.5 block">
                                    {item.macroSource === 'user'
                                      ? t('scan.sourceUser')
                                      : t('scan.sourceDatabase')}
                                  </span>
                                ) : item.userConfirmed ? (
                                  <span className="text-xs text-text-muted font-semibold mt-0.5 block">
                                    {t('scan.sourceUserConfirmed')}
                                  </span>
                                ) : (
                                  <span className="mt-0.5 flex items-center gap-2">
                                    <span className="text-2xs font-bold uppercase tracking-wide text-amber-800 dark:text-amber-400">
                                      {t('scan.notVerified')}
                                    </span>
                                    {item.matchedEntry && (
                                      <span className="text-xs text-text-muted">
                                        {t('scan.estimateFrom', { entry: item.matchedEntry })}
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleConfirmItem(idx)}
                                      className="text-xs font-bold text-accent underline underline-offset-2"
                                    >
                                      {t('scan.confirmEstimate')}
                                    </button>
                                  </span>
                                )}
                              </div>

                              {/* Macros & Action Buttons */}
                              <div className="flex items-center gap-2 shrink-0">
                                <div className="text-right">
                                  <span className="font-bold text-xs text-accent-text block">
                                    ~{adjItem.calories} kcal
                                  </span>
                                  <span className="text-2xs text-text-muted block">
                                    P: {round1(item.proteinG)}g • C: {round1(item.carbsG)}g • F: {round1(adjItem.fatG)}g
                                  </span>
                                </div>

                                <div className="flex items-center gap-0.5 border-l border-border pl-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditItem(idx)}
                                    className="p-1 rounded-md text-text-muted hover:text-accent hover:bg-bg-secondary transition-colors"
                                    title={t('scan.editPortion')}
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteItem(idx)}
                                    className="p-1 rounded-md text-text-muted hover:text-red-800 dark:hover:text-red-300 hover:bg-red-500/10 transition-colors"
                                    title={t('scan.removeFood')}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* Ghee/oil honesty prompt — the AI can't see
                                absorbed fat; one tap corrects it. */}
                            {oilDefault && oilLevel && (
                              <div className="flex items-center justify-between gap-2 pt-1">
                                <span className="text-xs text-text-muted font-mono shrink-0">
                                  {t('scan.gheeOil')}
                                </span>
                                <div className="flex gap-1">
                                  {OIL_LEVELS.map((level) => (
                                    <button
                                      key={level.id}
                                      type="button"
                                      onClick={() =>
                                        setOilLevels((prev) => ({ ...prev, [idx]: level.id }))
                                      }
                                      className={`px-2 py-0.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                                        oilLevel === level.id
                                          ? 'bg-accent text-accent-on'
                                          : 'bg-bg-secondary text-text-muted border border-border/60 hover:text-text-primary'
                                      }`}
                                    >
                                      {level.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Inline food & portion editor */}
                            {isEditing && (
                              <div className="pt-2 border-t border-border/60 space-y-2.5 animate-fade-in bg-bg-secondary/40 -mx-3 -mb-3 p-3 rounded-b-xl">
                                <div className="space-y-1">
                                  <label htmlFor={`scan-edit-name-${idx}`} className="text-2xs font-mono uppercase tracking-wider text-text-muted block">{t('scan.foodNameLabel')}</label>
                                  <TextInput
                                    id={`scan-edit-name-${idx}`}
                                    value={editName}
                                    onChange={setEditName}
                                    className="w-full py-1.5 px-2.5 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent"
                                    placeholder={t('scan.foodNameEditPlaceholder')}
                                  />
                                </div>

                                <div className="space-y-1">
                                  <div className="flex items-center justify-between">
                                    <label htmlFor={`scan-edit-grams-${idx}`} className="text-2xs font-mono uppercase tracking-wider text-text-muted">{t('scan.portionWeight')}</label>
                                    <span className="text-xs text-accent-text font-mono font-medium">{t('scan.autoScales')}</span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleEditGramsChange(Math.max(10, editGrams - 25))}
                                      className="px-2 py-1 rounded bg-bg-card border border-border text-xs font-mono font-bold text-text-muted hover:text-text-primary min-h-[44px] cursor-pointer"
                                    >
                                      -25g
                                    </button>
                                    <input
                                      id={`scan-edit-grams-${idx}`}
                                      type="number"
                                      value={editGrams}
                                      onChange={(e) => handleEditGramsChange(Math.max(0, Number(e.target.value)))}
                                      className="w-24 py-1.5 px-2.5 rounded-lg bg-bg-card border border-border text-xs text-text-primary outline-none focus:border-accent text-center font-mono font-bold"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleEditGramsChange(editGrams + 25)}
                                      className="px-2 py-1 rounded bg-bg-card border border-border text-xs font-mono font-bold text-text-muted hover:text-text-primary min-h-[44px] cursor-pointer"
                                    >
                                      +25g
                                    </button>
                                  </div>
                                </div>

                                {/* Direct Macro Adjustments */}
                                <div className="grid grid-cols-4 gap-1.5 pt-1">
                                  <div>
                                    <label htmlFor={`scan-edit-calories-${idx}`} className="text-2xs font-mono uppercase text-text-muted block">Calories</label>
                                    <input
                                      id={`scan-edit-calories-${idx}`}
                                      type="number"
                                      value={editCalories}
                                      onChange={(e) => setEditCalories(Math.max(0, Number(e.target.value)))}
                                      className="w-full py-1 px-1.5 rounded bg-bg-card border border-border text-xs font-mono text-accent-text outline-none text-center font-bold"
                                    />
                                  </div>
                                  <div>
                                    <label htmlFor={`scan-edit-protein-${idx}`} className="text-2xs font-mono uppercase text-text-muted block">{t('scan.proteinLabel')}</label>
                                    <input
                                      id={`scan-edit-protein-${idx}`}
                                      type="number"
                                      value={round1(editProtein)}
                                      onChange={(e) => setEditProtein(Math.max(0, Number(e.target.value)))}
                                      className="w-full py-1 px-1.5 rounded bg-bg-card border border-border text-xs font-mono text-emerald-800 dark:text-emerald-400 outline-none text-center font-bold"
                                    />
                                  </div>
                                  <div>
                                    <label htmlFor={`scan-edit-carbs-${idx}`} className="text-2xs font-mono uppercase text-text-muted block">{t('scan.carbsLabel')}</label>
                                    <input
                                      id={`scan-edit-carbs-${idx}`}
                                      type="number"
                                      value={round1(editCarbs)}
                                      onChange={(e) => setEditCarbs(Math.max(0, Number(e.target.value)))}
                                      className="w-full py-1 px-1.5 rounded bg-bg-card border border-border text-xs font-mono text-sky-800 dark:text-sky-400 outline-none text-center font-bold"
                                    />
                                  </div>
                                  <div>
                                    <label htmlFor={`scan-edit-fat-${idx}`} className="text-2xs font-mono uppercase text-text-muted block">{t('scan.fatLabel')}</label>
                                    <input
                                      id={`scan-edit-fat-${idx}`}
                                      type="number"
                                      value={round1(editFat)}
                                      onChange={(e) => setEditFat(Math.max(0, Number(e.target.value)))}
                                      className="w-full py-1 px-1.5 rounded bg-bg-card border border-border text-xs font-mono text-amber-800 dark:text-amber-400 outline-none text-center font-bold"
                                    />
                                  </div>
                                </div>

                                <div className="flex items-center justify-end gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingItemIndex(null)}
                                    className="px-2.5 py-1 text-xs text-text-muted hover:text-text-primary min-h-[44px] cursor-pointer"
                                  >
                                    {t('common.cancel')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveItemEdit(idx)}
                                    className="btn-primary py-1 px-3 text-xs font-bold cursor-pointer"
                                  >
                                    {t('scan.saveChanges')}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* "Tell AI" / Improve Estimate */}
                  <div className="p-3 rounded-xl bg-bg-secondary/40 border border-border space-y-2">
                    <span className="text-2xs font-bold uppercase tracking-wider text-text-muted flex items-center gap-1">
                      <MessageSquare className="w-3 h-3 text-accent" />
                      {t('scan.fineTune')}
                    </span>
                    <div className="flex gap-2">
                      <TextInput
                        value={refinementInput}
                        onChange={setRefinementInput}
                        placeholder={t('scan.refinePlaceholder')}
                        aria-label={t('scan.fineTune')}
                        className="flex-1 py-1.5 px-3 rounded-xl bg-bg-card border border-border text-xs text-text-primary focus:border-accent outline-none placeholder:text-text-muted"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleRefineWithAI();
                          }
                        }}
                      />
                      <button
                        type="button"
                        onClick={handleRefineWithAI}
                        disabled={!refinementInput.trim() || isRefining}
                        className="btn-secondary py-1.5 px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <Send className={`w-3 h-3 ${isRefining ? 'animate-spin' : ''}`} />
                        <span>{t('scan.refine')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Coaching Observation */}
                  {analysis.coachingNote && scrubHealthClaims(analysis.coachingNote) && (
                    <div className="p-3 rounded-xl bg-accent/10 border border-accent/20 text-xs text-text-secondary leading-relaxed flex items-start gap-2">
                      <Sparkles className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                      {/* M2: display-time scrub as well as the route's
                          — a stored or offline note can't sneak a
                          health claim past the filter. */}
                      <span>{scrubHealthClaims(analysis.coachingNote)}</span>
                    </div>
                  )}
                  </div>

                  {/* M1: saving is blocked while any item is an
                      unverified estimate the user has neither edited
                      nor confirmed. */}
                  {analysis.items.some((it) => itemNeedsConfirmation(it)) && (
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-400">
                      {t('scan.confirmHint', {
                        count: analysis.items.filter((it) => itemNeedsConfirmation(it)).length,
                      })}
                    </p>
                  )}

                  {/* Bottom Actions */}
                  <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-border">
                    <button
                      type="button"
                      onClick={() => {
                        cleanupPreview();
                        dispatchFlow({ type: 'reset' });
                      }}
                      className="btn-secondary py-2.5 text-xs font-semibold order-2 sm:order-1"
                    >
                      {t('scan.scanAnother')}
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveToNutrition}
                      disabled={analysis.items.some((it) => itemNeedsConfirmation(it))}
                      className="btn-primary py-3 text-sm font-bold flex-1 flex items-center justify-center gap-2 shadow-md shadow-accent/25 order-1 sm:order-2"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{t('scan.addToNutrition')}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })()}
      </div>
      {analysis && (
        <ReportAIModal
          isOpen={showReportAI}
          onClose={() => setShowReportAI(false)}
          sourceFeature="Meal Scan (Macro Lens)"
          aiContentSnippet={[
            analysis.mealName,
            analysis.items.map((i) => i.name).join(', '),
            analysis.coachingNote || '',
            `~${formatCalories(analysis.totalCalories)}, ${analysis.totalProtein}g protein`,
          ]
            .filter(Boolean)
            .join(' — ')}
        />
      )}
    </div>
  );
}
