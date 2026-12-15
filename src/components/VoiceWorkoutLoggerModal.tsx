"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { getAiAuthHeaders } from '@/lib/ai-client-auth';
import {
  parseHinglishWorkoutVoice,
  createSpeechRecognizer,
  isSpeechRecognitionSupported,
  isNativePlatform,
  VoiceSessionGuard,
  VoiceWorkoutResult,
} from '@/lib/voice-logger';
import {
  Mic,
  MicOff,
  X,
  Check,
  RotateCcw,
  Sparkles,
  Plus,
  Minus,
  Globe,
  SlidersHorizontal,
  Flag,
} from 'lucide-react';
import ReportAIModal from '@/components/ReportAIModal';
import AiNoticeBanner from '@/components/AiNoticeBanner';
import { useToast } from './ui/Toast';
import PermissionHelp from './ui/PermissionHelp';
import { useTranslation } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';

interface VoiceWorkoutLoggerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentExerciseName?: string;
  defaultUnit?: 'kg' | 'lbs';
  /** Returns false when the apply was rejected (nothing written). */
  onApplySet: (result: VoiceWorkoutResult) => boolean;
}

export default function VoiceWorkoutLoggerModal({
  isOpen,
  onClose,
  currentExerciseName,
  defaultUnit = 'kg',
  onApplySet,
}: VoiceWorkoutLoggerModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t, language } = useTranslation();
  const toast = useToast();

  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [parsedResult, setParsedResult] = useState<VoiceWorkoutResult | null>(null);
  const [isAiParsing, setIsAiParsing] = useState(false);
  const [autoApplyCountdown, setAutoApplyCountdown] = useState<number | null>(null);
  // Task 2.5: start from the app language (was hardcoded en-IN, so
  // Hindi users had to find the toggle before speaking Hindi). The
  // manual toggle still overrides for this session.
  const [speechLang, setSpeechLang] = useState<'en-IN' | 'hi-IN'>(() =>
    language === 'hi' ? 'hi-IN' : 'en-IN'
  );
  const [parseError, setParseError] = useState<string | null>(null);
  const [showReportAI, setShowReportAI] = useState(false);
  // Explicit recognizer failure states — never fail silently.
  const [voiceError, setVoiceError] = useState<'denied' | 'unavailable' | null>(null);

  const recognitionRef = useRef<any>(null);
  const countdownTimerRef = useRef<NodeJS.Timeout | null>(null);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const latestTranscriptRef = useRef<string>('');
  // FUNC-16: generation + transcript dedupe. Incremented on close and
  // on every new listening session; async work that resumes under a
  // stale generation must not touch state or auto-apply.
  const guardRef = useRef(new VoiceSessionGuard());
  // Recognizer callbacks capture stale closures, so open-ness is also
  // tracked in a ref they can trust.
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const supported = isSpeechRecognitionSupported();

  const stopListening = useCallback(() => {
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
    }
    setIsListening(false);
  }, []);

  const resetState = useCallback(() => {
    guardRef.current.resetProcessed();
    setTranscript('');
    latestTranscriptRef.current = '';
    setParsedResult(null);
    setIsAiParsing(false);
    setAutoApplyCountdown(null);
    setParseError(null);
    setVoiceError(null);
    if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
  }, []);

  // Handle countdown for hands-free auto-apply
  useEffect(() => {
    // FUNC-16: never count down (or apply) while closed.
    if (!isOpen || autoApplyCountdown === null) return;

    if (autoApplyCountdown <= 0) {
      if (parsedResult) {
        handleApply();
      }
      return;
    }

    countdownTimerRef.current = setTimeout(() => {
      setAutoApplyCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);

    return () => {
      if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoApplyCountdown, parsedResult, isOpen]);

  const handleProcessTranscript = async (rawText: string) => {
    const cleanText = rawText.trim();
    if (!cleanText) return;
    // FUNC-16: a recognizer callback racing a close must not process,
    // and the silence timer + onEnd must not both process one utterance.
    if (!isOpenRef.current) return;
    if (!guardRef.current.tryProcess(cleanText)) return;
    const gen = guardRef.current.current();
    const isStale = () => !guardRef.current.isCurrent(gen) || !isOpenRef.current;

    // 1. High-speed local regex & phonetic parser
    const localResult = parseHinglishWorkoutVoice(cleanText, currentExerciseName, defaultUnit);

    if (localResult) {
      setParsedResult(localResult);
      setParseError(null);
      // Start 4-second auto-apply timer for sweaty-hands hands-free logging
      setAutoApplyCountdown(4);
      return;
    }

    // 2. Fallback to Gemini if text exists but local parser couldn't detect numbers
    if (cleanText.length > 2) {
      setIsAiParsing(true);
      setParseError(null);
      try {
        // F-02 (audit): session token when signed in → higher
        // per-account daily AI quota; guests send nothing.
        const authHeaders = await getAiAuthHeaders();
        if (isStale()) return;
        const res = await apiFetch('/api/ai/parse-voice', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({
            transcript: cleanText,
            currentExercise: currentExerciseName,
            userUnit: defaultUnit,
          }),
        });

        // FUNC-16: closed or superseded while awaiting → discard.
        if (isStale()) return;
        const data = await res.json();
        if (isStale()) return;
        const r = data?.result;
        if (
          data?.success &&
          r &&
          Number.isFinite(r.weight) &&
          r.weight >= 0 &&
          Number.isInteger(r.reps) &&
          r.reps >= 1 &&
          r.reps <= 100
        ) {
          const ex = r.exerciseName || currentExerciseName;
          // FUNC-15: honor the unit the AI heard spoken; fall back to
          // the profile default only when it returned none/invalid.
          const unit: 'kg' | 'lbs' =
            r.unit === 'kg' || r.unit === 'lbs' ? r.unit : defaultUnit;
          const rpeLabel = r.rpe ? ` • RPE ${r.rpe}` : '';
          const summary = `${ex ? ex + ': ' : ''}${r.weight}${unit} × ${r.reps} reps${rpeLabel}`;

          const aiResult: VoiceWorkoutResult = {
            exerciseName: ex,
            weight: r.weight,
            unit,
            reps: r.reps,
            rpe: r.rpe,
            setIndex: r.setIndex,
            confidence: 'high',
            rawTranscript: cleanText,
            summary,
          };
          setParsedResult(aiResult);
          setAutoApplyCountdown(4);
        } else {
          setParseError(t('voice.parseNoDetect'));
        }
      } catch {
        if (!isStale()) setParseError(t('voice.parseError'));
      } finally {
        // A stale session must not clear a newer session's spinner.
        if (guardRef.current.isCurrent(gen)) setIsAiParsing(false);
      }
    }
  };

  const startListening = useCallback(() => {
    // FUNC-16: a new listening session supersedes any in-flight work.
    guardRef.current.begin();
    resetState();
    if (!supported) return;

    try {
      if (recognitionRef.current) {
        recognitionRef.current.abort();
      }

      const recognizer = createSpeechRecognizer({
        lang: speechLang,
        onResult: (text: string) => {
          if (!isOpenRef.current) return;
          setTranscript(text);
          latestTranscriptRef.current = text;
          setParseError(null);
          setVoiceError(null);

          // LIVE PREVIEW: test parsing as words stream in
          const live = parseHinglishWorkoutVoice(text, currentExerciseName, defaultUnit);
          if (live) {
            setParsedResult(live);
          }

          // Debounce silence timer (1.4s after user pauses speaking)
          if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = setTimeout(() => {
            stopListening();
            handleProcessTranscript(text);
          }, 1400);
        },
        onError: (err: string) => {
          console.warn('Speech recognition status:', err);
          // Surface blocking failures explicitly instead of dying silently.
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            setVoiceError('denied');
            setIsListening(false);
          } else if (err === 'unavailable') {
            setVoiceError('unavailable');
            setIsListening(false);
          }
        },
        onEnd: () => {
          if (!isOpenRef.current) return;
          setIsListening(false);
          // If ended naturally and we have a transcript that hasn't been finalized yet
          if (latestTranscriptRef.current) {
            handleProcessTranscript(latestTranscriptRef.current);
          }
        },
      });

      if (recognizer) {
        recognitionRef.current = recognizer;
        recognizer.start();
        setIsListening(true);
      }
    } catch (err) {
      console.error('Failed to start speech recognizer:', err);
      setIsListening(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, speechLang, currentExerciseName, defaultUnit, resetState, stopListening]);

  // Start listening automatically on modal open
  useEffect(() => {
    if (!isOpen) {
      // FUNC-16: closing invalidates in-flight AI work and any
      // pending auto-apply, even if the fetch resolves afterwards.
      guardRef.current.invalidate();
      stopListening();
      resetState();
      return;
    }

    if (supported) {
      startListening();
    }

    return () => {
      stopListening();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, speechLang]);

  const handleApply = () => {
    if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    // FUNC-16: never write from a closed modal.
    if (!isOpenRef.current || !parsedResult) return;
    const applied = onApplySet(parsedResult);
    if (!applied) {
      // Rejected (nothing written; parent already toasted why).
      // Stay open so the user can retry/edit; stop the countdown.
      setAutoApplyCountdown(null);
      return;
    }
    toast.success(t('voice.loggedMsg', { summary: parsedResult.summary }), t('voice.setCompleted'));
    onClose();
  };

  // User touched manual adjustments -> cancel auto countdown so they are not rushed
  const cancelCountdown = () => {
    if (autoApplyCountdown !== null) {
      setAutoApplyCountdown(null);
      if (countdownTimerRef.current) clearTimeout(countdownTimerRef.current);
    }
  };

  const adjustWeight = (delta: number) => {
    cancelCountdown();
    if (!parsedResult) return;
    const newWeight = Math.max(0, Math.round((parsedResult.weight + delta) * 10) / 10);
    const exLabel = parsedResult.exerciseName ? `${parsedResult.exerciseName}: ` : '';
    const rpeLabel = parsedResult.rpe ? ` • RPE ${parsedResult.rpe}` : '';
    setParsedResult({
      ...parsedResult,
      weight: newWeight,
      summary: `${exLabel}${newWeight}${parsedResult.unit} × ${parsedResult.reps} reps${rpeLabel}`,
    });
  };

  const adjustReps = (delta: number) => {
    cancelCountdown();
    if (!parsedResult) return;
    const newReps = Math.min(100, Math.max(1, parsedResult.reps + delta));
    const exLabel = parsedResult.exerciseName ? `${parsedResult.exerciseName}: ` : '';
    const rpeLabel = parsedResult.rpe ? ` • RPE ${parsedResult.rpe}` : '';
    setParsedResult({
      ...parsedResult,
      reps: newReps,
      summary: `${exLabel}${parsedResult.weight}${parsedResult.unit} × ${newReps} reps${rpeLabel}`,
    });
  };

  const setRpe = (rpeVal: number) => {
    cancelCountdown();
    if (!parsedResult) return;
    const exLabel = parsedResult.exerciseName ? `${parsedResult.exerciseName}: ` : '';
    setParsedResult({
      ...parsedResult,
      rpe: rpeVal,
      summary: `${exLabel}${parsedResult.weight}${parsedResult.unit} × ${parsedResult.reps} reps • RPE ${rpeVal}`,
    });
  };

  if (!isOpen) return null;

    // FUNC-15: steppers/display follow the spoken unit.
  const displayUnit = parsedResult?.unit ?? defaultUnit;
  const weightStep = displayUnit === 'lbs' ? 5 : 2.5;

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-sm w-full p-4 sm:p-5 space-y-3.5 text-center select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Language Selector */}
        <div className="flex items-center justify-between border-b border-border/70 pb-2.5">
          <div className="flex items-center gap-2 text-left">
            <div className="w-8 h-8 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
              <Mic className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-text-primary leading-tight">
                {t('voice.title')}
              </h3>
              <p className="text-xs text-text-muted font-mono break-words">
                {currentExerciseName || t('voice.activeWorkout')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Language toggle pill */}
            <button
              type="button"
              onClick={() => {
                const nextLang = speechLang === 'en-IN' ? 'hi-IN' : 'en-IN';
                setSpeechLang(nextLang);
              }}
              className="py-1 px-2 rounded-lg bg-bg-secondary border border-border/80 text-xs font-mono font-bold text-text-secondary hover:text-accent-text hover:border-accent/40 flex items-center gap-1 transition-colors"
              title={t('voice.toggleLang')}
            >
              <Globe className="w-2.5 h-2.5 text-accent" />
              <span>{speechLang === 'en-IN' ? 'Hinglish' : 'हिन्दी'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary transition-colors"
              aria-label={t('voice.closeLogger')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* P3-G2: first-use disclosure — audio to speech service,
            transcript to AI chain (P3-G1 truth) */}
        <AiNoticeBanner feature="voice-logger" />

        {!supported ? (
          <div className="py-4 space-y-2 text-text-muted">
            <MicOff className="w-9 h-9 mx-auto text-rose-800 dark:text-rose-300" />
            <p className="text-xs font-mono font-semibold text-text-primary">
              {t('voice.notAvailable')}
            </p>
            <p className="text-xs font-mono text-text-secondary">
              {t('voice.unsupported')}
            </p>
          </div>
        ) : voiceError === 'denied' ? (
          <div className="py-4">
            <PermissionHelp
              permission="microphone"
              isNative={isNativePlatform()}
              onRetry={startListening}
            />
          </div>
        ) : voiceError ? (
          <div className="py-4 space-y-2.5 text-text-muted">
            <MicOff className="w-9 h-9 mx-auto text-rose-800 dark:text-rose-300" />
            <p className="text-xs font-mono font-semibold text-text-primary">
              {t('voice.notOnDevice')}
            </p>
            <p className="text-xs font-mono text-text-secondary leading-relaxed">
              {t('voice.noService')}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Pulsing Mic Button */}
            <div className="flex flex-col items-center justify-center pt-1">
              <button
                type="button"
                onClick={() => {
                  if (isListening) {
                    stopListening();
                    if (latestTranscriptRef.current) {
                      handleProcessTranscript(latestTranscriptRef.current);
                    }
                  } else {
                    startListening();
                  }
                }}
                className={`w-16 h-16 rounded-full flex items-center justify-center transition-all ${
                  isListening
                    ? 'bg-accent text-accent-on shadow-lg shadow-accent/40 scale-105'
                    : 'bg-accent/20 text-accent hover:bg-accent/30 border-2 border-accent'
                }`}
                title={isListening ? t('voice.finishTitle') : t('voice.startTitle')}
              >
                {isListening ? (
                  <Mic className="w-8 h-8 animate-bounce" />
                ) : (
                  <Mic className="w-7 h-7" />
                )}
              </button>
              <span className="text-2xs font-mono font-bold mt-2 text-text-secondary uppercase tracking-wider">
                {isListening ? t('voice.listening') : t('voice.tapMic')}
              </span>
            </div>

            {/* Transcript Readout Box */}
            <div className="p-2.5 rounded-xl bg-bg-secondary border border-border/70 min-h-[52px] flex items-center justify-center text-center">
              {transcript ? (
                <p className="text-xs font-mono text-text-primary italic font-medium leading-snug">
                  &quot;{transcript}&quot;
                </p>
              ) : isListening ? (
                <p className="text-xs font-mono text-text-muted">
                  {t('voice.sayExample')}
                </p>
              ) : (
                <p className="text-xs font-mono text-text-muted">
                  {t('voice.ready')}
                </p>
              )}
            </div>

            {/* AI Parsing Spinner */}
            {isAiParsing && (
              <div className="flex items-center justify-center gap-1.5 text-accent-text text-2xs font-mono py-1">
                <Sparkles className="w-3.5 h-3.5 animate-spin" />
                <span>{t('voice.interpreting')}</span>
              </div>
            )}

            {/* Parse Error Notification */}
            {parseError && !parsedResult && !isAiParsing && (
              <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-400 text-xs font-mono text-left">
                {parseError}
              </div>
            )}

            {/* Recognized Set Card with Interactive Quick Adjust Steppers */}
            {parsedResult && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border-2 border-emerald-500/40 space-y-2.5 text-left animate-fade-in">
                <div className="flex items-center justify-between">
                  <span className="text-2xs font-mono font-black uppercase text-emerald-800 dark:text-emerald-400 bg-emerald-500/20 px-2 py-0.5 rounded tracking-wide">
                    {t('voice.recognized')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowReportAI(true)}
                    aria-label={t('common.reportAiContent')}
                    title={t('common.reportAiContent')}
                    data-testid="report-ai-voice-parse"
                    className="p-1.5 rounded-lg text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                  >
                    <Flag className="w-3.5 h-3.5" />
                  </button>
                  {autoApplyCountdown !== null && autoApplyCountdown > 0 ? (
                    <span className="text-2xs font-mono text-text-muted">
                      {t('voice.autoLogging', { seconds: autoApplyCountdown })}
                    </span>
                  ) : (
                    <span className="text-2xs font-mono text-text-muted">
                      {t('voice.readyApply')}
                    </span>
                  )}
                </div>

                {/* Target Exercise */}
                {parsedResult.exerciseName && (
                  <p className="text-xs text-text-secondary font-mono break-words">
                    {t('voice.target')} <strong className="text-text-primary">{parsedResult.exerciseName}</strong>
                  </p>
                )}

                {/* Interactive Stepper Row for Weight & Reps */}
                <div className="grid grid-cols-2 gap-2 font-mono">
                  {/* Weight Stepper */}
                  <div className="p-2 rounded-lg bg-bg-card border border-border flex items-center justify-between">
                    <div>
                      <span className="text-2xs text-text-muted block uppercase">{t('voice.weight')}</span>
                      <span className="text-sm font-black text-text-primary">
                        {parsedResult.weight} {parsedResult.unit}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustWeight(-weightStep)}
                        className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-lg bg-bg-secondary hover:bg-border text-text-primary flex items-center justify-center active:scale-90"
                        title={`Decrease ${weightStep}${displayUnit}`}
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustWeight(weightStep)}
                        className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-lg bg-bg-secondary hover:bg-border text-text-primary flex items-center justify-center active:scale-90"
                        title={`Increase ${weightStep}${displayUnit}`}
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Reps Stepper */}
                  <div className="p-2 rounded-lg bg-bg-card border border-border flex items-center justify-between">
                    <div>
                      <span className="text-2xs text-text-muted block uppercase">{t('voice.reps')}</span>
                      <span className="text-sm font-black text-text-primary">
                        {parsedResult.reps}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustReps(-1)}
                        className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-lg bg-bg-secondary hover:bg-border text-text-primary flex items-center justify-center active:scale-90"
                        title={t('voice.decreaseRep')}
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustReps(1)}
                        className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-lg bg-bg-secondary hover:bg-border text-text-primary flex items-center justify-center active:scale-90"
                        title={t('voice.increaseRep')}
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Quick RPE Pills */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-2xs font-mono text-text-muted">
                    <span className="flex items-center gap-1">
                      <SlidersHorizontal className="w-2.5 h-2.5" />
                      <span>{t('voice.rpeLabel')}</span>
                    </span>
                    <span className="font-bold text-accent">
                      {parsedResult.rpe ? `@ RPE ${parsedResult.rpe}` : t('voice.optional')}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    {[7, 7.5, 8, 8.5, 9, 9.5, 10].map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setRpe(val)}
                        className={`flex-1 py-2 min-h-[44px] rounded text-xs font-mono font-bold transition-all ${
                          parsedResult.rpe === val
                            ? 'bg-accent text-accent-on shadow-xs'
                            : 'bg-bg-card hover:bg-bg-secondary border border-border/70 text-text-secondary'
                        }`}
                      >
                        {val}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleApply}
                    className="btn-primary py-2 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <Check className="w-4 h-4" />
                    <span>{t('voice.applySet')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={startListening}
                    className="btn-secondary py-2 text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{t('voice.retry')}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Quick Example Chips */}
            <div className="pt-1 text-left">
              <span className="text-2xs uppercase font-mono text-text-muted block mb-1">
                {t('voice.examples')}
              </span>
              <div className="flex flex-wrap gap-1">
                {[
                  '80 pe 5, RPE 8',
                  'bench 100 x 3',
                  'squat 140 kilo 3 rep',
                  '12.5 pe 10',
                  'assi pe paanch',
                  'bodyweight 10 reps',
                ].map((eg, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      setTranscript(eg);
                      handleProcessTranscript(eg);
                    }}
                    className="text-2xs font-mono px-2 py-0.5 rounded bg-bg-secondary border border-border/60 text-text-secondary hover:text-accent-text hover:border-accent/40 transition-colors"
                  >
                    &quot;{eg}&quot;
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      {parsedResult && (
        <ReportAIModal
          isOpen={showReportAI}
          onClose={() => setShowReportAI(false)}
          sourceFeature="Voice Workout Logger"
          aiContentSnippet={parsedResult.summary || transcript}
        />
      )}
    </div>
  );
}
