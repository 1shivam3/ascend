'use client';

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { WorkoutExercise, RealWorldConstraint } from '@/lib/types';
import { adaptWorkoutForConstraints, getStimulusPreservingSwaps, estimateAdaptedMinutes } from '@/lib/lifter-twin';
import {
  Clock,
  Dumbbell,
  BatteryLow,
  Check,
  X,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  Sparkles,
} from 'lucide-react';
import { useToast } from './ui/Toast';
import { Button } from '@/components/ui/Button';
import { useTranslation } from '@/lib/i18n';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';

interface ConstraintAdapterModalProps {
  isOpen: boolean;
  onClose: () => void;
  exercises: WorkoutExercise[];
  userUnit?: 'kg' | 'lbs';
  onApplyAdaptedWorkout: (adaptedExercises: WorkoutExercise[]) => void;
}

export default function ConstraintAdapterModal({
  isOpen,
  onClose,
  exercises,
  userUnit = 'kg',
  onApplyAdaptedWorkout,
}: ConstraintAdapterModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t } = useTranslation();
  const toast = useToast();

  const [activeConstraintType, setActiveConstraintType] = useState<'time' | 'readiness' | 'equipment'>('time');
  const [selectedMinutes, setSelectedMinutes] = useState<number>(30);
  const [step, setStep] = useState<'summary' | 'swap_picker'>('summary');
  const [selectedExName, setSelectedExName] = useState<string>(exercises[0]?.name || '');
  const [selectedSubstitute, setSelectedSubstitute] = useState<string>('');
  const [showDetailedExplanation, setShowDetailedExplanation] = useState<boolean>(false);

  // FUNC-53: reset every open — stale constraint/substitute state from
  // a previous session must not leak into the next adaptation.
  useEffect(() => {
    if (!isOpen) return;
    setActiveConstraintType('time');
    setSelectedMinutes(30);
    setStep('summary');
    setSelectedExName(exercises[0]?.name || '');
    setSelectedSubstitute('');
    setShowDetailedExplanation(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Run adaptation engine
  const constraintConfig: RealWorldConstraint = useMemo(() => ({
    type: activeConstraintType,
    availableMinutes: selectedMinutes,
    targetExerciseName: selectedExName,
    substituteExerciseName: selectedSubstitute || undefined,
  }), [activeConstraintType, selectedMinutes, selectedExName, selectedSubstitute]);

  const { adaptedExercises, changesSummary, timeSavedMinutes, changed, estimatedMinutes } = useMemo(() => {
    if (!exercises || exercises.length === 0) {
      return { adaptedExercises: [], changesSummary: [], timeSavedMinutes: 0, changed: false, estimatedMinutes: 0 };
    }
    return adaptWorkoutForConstraints(exercises, constraintConfig, userUnit);
  }, [exercises, constraintConfig, userUnit]);

  const availableSwaps = useMemo(() => {
    return getStimulusPreservingSwaps(selectedExName);
  }, [selectedExName]);

  // FUNC-53: the engine's estimate (no 20-minute floor).
  const estimatedTotalMinutes = estimatedMinutes || estimateAdaptedMinutes(adaptedExercises);

  if (!isOpen || !exercises || exercises.length === 0) return null;

  const handleConfirm = () => {
    // FUNC-53: a no-op adaptation must not toast success.
    if (!changed) {
      toast.error(t('adapt.noChangeMsg'), t('adapt.noChangeTitle'));
      return;
    }
    onApplyAdaptedWorkout(adaptedExercises);
    toast.success(t('adapt.appliedMsg'), t('adapt.appliedTitle'));
    onClose();
  };

  return (
    <div ref={modalRef} {...dialogProps}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-bg-card border-t sm:border border-border/80 rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile drag handle */}
        <div className="w-10 h-1 bg-border/70 rounded-full mx-auto -mt-1 mb-2 sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between pb-1">
          <div className="flex items-center gap-2">
            {step === 'swap_picker' && (
              <button
                type="button"
                onClick={() => setStep('summary')}
                aria-label={t('common.back')}
                className="p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center -ml-1 text-text-muted hover:text-text-primary cursor-pointer"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}
            <div>
              <span className="text-2xs font-mono font-bold uppercase tracking-wider text-accent-text block">
                {t('adapt.system')}
              </span>
              <h2 className="text-xl font-black text-text-primary tracking-tight font-display">
                {step === 'swap_picker' ? t('adapt.chooseAlt') : t('adapt.title')}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
          aria-label={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'summary' ? (
          <>
            {/* 1. Why? Reason selector */}
            <div className="space-y-1.5">
              <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted block">
                {t('adapt.why')}
              </span>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setActiveConstraintType('time')}
                  className={`p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                    activeConstraintType === 'time'
                      ? 'border-accent bg-accent/15 text-text-primary shadow-xs ring-1 ring-accent/30'
                      : 'border-border/70 bg-bg-secondary text-text-secondary hover:border-border'
                  }`}
                >
                  <Clock className={`w-4 h-4 mb-1.5 ${activeConstraintType === 'time' ? 'text-accent' : 'text-text-muted'}`} />
                  <span className="text-xs font-bold block">{t('adapt.minLimit', { minutes: selectedMinutes })}</span>
                  <span className="text-xs text-text-muted">{t('adapt.shortTime')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveConstraintType('readiness')}
                  className={`p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                    activeConstraintType === 'readiness'
                      ? 'border-accent bg-accent/15 text-text-primary shadow-xs ring-1 ring-accent/30'
                      : 'border-border/70 bg-bg-secondary text-text-secondary hover:border-border'
                  }`}
                >
                  <BatteryLow className={`w-4 h-4 mb-1.5 ${activeConstraintType === 'readiness' ? 'text-accent' : 'text-text-muted'}`} />
                  <span className="text-xs font-bold block">{t('adapt.tired')}</span>
                  <span className="text-xs text-text-muted">{t('adapt.lowEnergy')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveConstraintType('equipment');
                    setStep('swap_picker');
                  }}
                  className={`p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                    activeConstraintType === 'equipment'
                      ? 'border-accent bg-accent/15 text-text-primary shadow-xs ring-1 ring-accent/30'
                      : 'border-border/70 bg-bg-secondary text-text-secondary hover:border-border'
                  }`}
                >
                  <Dumbbell className={`w-4 h-4 mb-1.5 ${activeConstraintType === 'equipment' ? 'text-accent' : 'text-text-muted'}`} />
                  <span className="text-xs font-bold block">{t('adapt.equipmentBusy')}</span>
                  <span className="text-xs text-text-muted">{t('adapt.stationTaken')}</span>
                </button>
              </div>

              {/* Time limits quick selector */}
              {activeConstraintType === 'time' && (
                <div className="flex items-center gap-2 pt-1.5">
                  <span className="text-xs text-text-muted font-medium">{t('adapt.minutesAvailable')}</span>
                  {[20, 30, 45, 60].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSelectedMinutes(m)}
                      className={`px-3 py-1 rounded-lg text-xs font-bold font-mono transition-all min-h-[44px] cursor-pointer ${
                        selectedMinutes === m
                          ? 'bg-accent text-accent-on shadow-xs'
                          : 'bg-bg-secondary text-text-muted border border-border/70 hover:text-text-primary'
                      }`}
                    >
                      {m}m
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 2. ASCEND will: Clean bullet list */}
            <div className="space-y-1.5 pt-1">
              <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted block">
                {t('adapt.will')}
              </span>
              <div className="p-3.5 rounded-xl bg-bg-secondary/70 border border-border/70 space-y-1.5">
                <div className="flex items-start gap-2 text-xs text-text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-accent mt-1.5 shrink-0" />
                  <span>{t('adapt.will1')}</span>
                </div>
                <div className="flex items-start gap-2 text-xs text-text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-accent mt-1.5 shrink-0" />
                  <span>{t('adapt.will2')}</span>
                </div>
                <div className="flex items-start gap-2 text-xs text-text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-accent mt-1.5 shrink-0" />
                  <span>{t('adapt.will3')}</span>
                </div>
              </div>
            </div>

            {/* 3. Estimated session duration */}
            <div className="flex items-center justify-between px-1 text-xs">
              <span className="text-text-muted font-medium">{t('adapt.estimated')}</span>
              <span className="font-mono font-black text-text-primary text-sm">
                {t('adapt.minUnit', { minutes: estimatedTotalMinutes })}
              </span>
            </div>

            {/* Progressive disclosure: View details */}
            <div>
              <button
                type="button"
                onClick={() => setShowDetailedExplanation((prev) => !prev)}
                className="text-xs text-accent-text hover:underline flex items-center gap-1 cursor-pointer font-semibold"
              >
                <span>{showDetailedExplanation ? t('adapt.hideDetails') : t('adapt.viewDetails')}</span>
                {showDetailedExplanation ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showDetailedExplanation && (
                <div className="mt-2 p-3 rounded-xl bg-bg-secondary border border-border/70 text-xs space-y-1.5 animate-fade-in font-mono">
                  {changesSummary.map((change, i) => (
                    <div key={i} className="text-text-secondary">
                      &bull; {change}
                    </div>
                  ))}
                  {timeSavedMinutes > 0 && (
                    <div className="text-accent font-semibold pt-1">
                      {t('adapt.timeSaved', { minutes: timeSavedMinutes })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 4. Action button */}
            <Button
              variant="primary"
              size="lg"
              fullWidth
              onClick={handleConfirm}
              leftIcon={<Check className="w-4 h-4 stroke-[3]" />}
            >
              {t('adapt.apply')}
            </Button>
          </>
        ) : (
          /* Step 2: Equipment Swap Picker */
          <div className="space-y-4">
            <div className="space-y-1.5">
              <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted block">
                {t('adapt.whichOccupied')}
              </span>
              <select
                aria-label={t('adapt.whichOccupied')}
                value={selectedExName}
                onChange={(e) => {
                  setSelectedExName(e.target.value);
                  setSelectedSubstitute('');
                }}
                className="w-full bg-bg-secondary border border-border/80 rounded-xl py-2 px-3 text-xs font-semibold text-text-primary outline-none focus:border-accent"
              >
                {exercises.map((ex, i) => (
                  <option key={i} value={ex.name}>
                    {t('adapt.setsCount', { name: ex.name, sets: ex.sets.length })}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted block">
                {t('adapt.selectSub')}
              </span>
              {availableSwaps.length > 0 ? (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {availableSwaps.map((alt) => (
                    <button
                      key={alt.target}
                      type="button"
                      onClick={() => {
                        setSelectedSubstitute(alt.target);
                        setStep('summary');
                      }}
                      className={`w-full p-3 rounded-xl text-left border transition-all cursor-pointer ${
                        selectedSubstitute === alt.target
                          ? 'border-accent bg-accent/15 text-text-primary ring-1 ring-accent/30'
                          : 'border-border/70 bg-bg-secondary/70 text-text-secondary hover:border-accent/40'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-xs text-text-primary">{alt.target}</span>
                        <span className="text-2xs font-mono text-accent-text">
                          {alt.targetSets}×{alt.targetReps} @{alt.targetRpe}
                        </span>
                      </div>
                      <p className="text-xs text-text-muted mt-1 leading-snug">
                        {alt.stimulusReason}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-bg-secondary/50 text-xs text-text-muted">
                  {t('adapt.noSwap')}
                </div>
              )}
            </div>

            <Button
              variant="secondary"
              size="md"
              fullWidth
              onClick={() => setStep('summary')}
            >
              {t('adapt.backSummary')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
