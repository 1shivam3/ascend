'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useStore } from '@/lib/store';
import { AthleteGoal, ATHLETE_GOAL_CONFIGS, DEFAULT_GOALS, resolvePrimaryGoal } from '@/lib/types';
import { calculateRecommendedMacroGoals, dietForProteinTarget } from '@/lib/macros';
import { hasKnownAge } from '@/lib/minor-targets';
import { hasRealBodyStats } from '@/lib/body-stats';
import {
  X,
  Target,
  Flame,
  Dumbbell,
  Scale,
  Activity,
  Sparkles,
  Check,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { useToast } from './ui/Toast';
import { useTranslation } from '@/lib/i18n';

interface GoalSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const GOAL_ICONS: Record<AthleteGoal, React.ElementType> = {
  build_muscle: Flame,
  get_stronger: Dumbbell,
  lose_fat: Scale,
  stamina: Activity,
  general_fitness: Sparkles,
};

export default function GoalSelectorModal({ isOpen, onClose }: GoalSelectorModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const currentGoals = useStore((state) => state.goals && state.goals.length > 0 ? state.goals : DEFAULT_GOALS);
  const setGoals = useStore((state) => state.setGoals);
  const profile = useStore((state) => state.profile);
  const setProfile = useStore((state) => state.setProfile);
  const setMacroGoals = useStore((state) => state.setMacroGoals);
  const setTrainingProfile = useStore((state) => state.setTrainingProfile);
  const { t } = useTranslation();
  const toast = useToast();

  const [selectedGoals, setSelectedGoals] = useState<AthleteGoal[]>(currentGoals);
  const [recalcMacros, setRecalcMacros] = useState(true);

  // Re-sync local selection every time the modal opens. Without this, useState
  // keeps the selection from the first mount and reopening the modal shows
  // stale goals, making saved changes look like they "didn't stick".
  useEffect(() => {
    if (isOpen) {
      setSelectedGoals(currentGoals);
      setRecalcMacros(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  const handleToggle = (goal: AthleteGoal) => {
    setSelectedGoals((prev) => {
      if (prev.includes(goal)) {
        if (prev.length <= 1) {
          toast.info(t('goals.requiredMsg'), t('goals.requiredTitle'));
          return prev;
        }
        return prev.filter((g) => g !== goal);
      } else {
        return [...prev, goal];
      }
    });
  };

  const handleSave = () => {
    setGoals(selectedGoals);
    const primaryGoal = resolvePrimaryGoal(selectedGoals);
    if (profile) {
      setProfile({
        ...profile,
        goals: selectedGoals,
      });
    }
    setTrainingProfile({
      goal: primaryGoal,
    });

    // Task 1.1: recalculation derives targets from bodyweight/height —
    // only when those stats are real, never from placeholders.
    if (recalcMacros && profile?.bodyweightKg && hasRealBodyStats(profile)) {
      const newMacros = calculateRecommendedMacroGoals(
        profile.bodyweightKg,
        primaryGoal,
        profile.gender || 'male',
        profile.heightCm,
        profile.age,
        undefined,
        dietForProteinTarget(profile)
      );
      setMacroGoals(newMacros, 'recommended');
      toast.success(
        t('goals.recalcedMsg', { cal: newMacros.calories, protein: newMacros.proteinG, goal: ATHLETE_GOAL_CONFIGS[primaryGoal].label }),
        t('goals.recalcedTitle')
      );
    } else {
      const count = selectedGoals.length;
      toast.success(
        t(count > 1 ? 'goals.updatedMsg' : 'goals.updatedMsgOne', {
          goals: selectedGoals.map((g) => ATHLETE_GOAL_CONFIGS[g].label).join(' + '),
        }),
        t('goals.updatedTitle')
      );
    }
    // QA-hardening R5: choosing Lose Fat with no DOB on file prompts
    // for it — without an age no deficit target is written (the
    // engine and the store guard both hold the target at
    // maintenance), and the user should know why and what to do.
    if (primaryGoal === 'lose_fat' && !hasKnownAge(profile?.age)) {
      toast.info(t('goals.loseFatDobMsg'), t('goals.loseFatDobTitle'));
    }
    onClose();
  };

  // Derive dynamic synergy label
  const isPowerbuilding =
    selectedGoals.includes('get_stronger') && selectedGoals.includes('build_muscle');
  const isRecomp =
    selectedGoals.includes('lose_fat') && selectedGoals.includes('build_muscle');
  const isAthletic =
    selectedGoals.includes('stamina') && selectedGoals.includes('get_stronger');

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay z-50" onClick={onClose}>
      <div
        className="modal-content max-w-md w-full p-4 sm:p-5 space-y-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-accent/15 flex items-center justify-center text-accent">
              <Target className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-text-primary leading-tight">
                {t('goals.title')}
              </h2>
              <p className="text-xs text-text-muted font-mono">
                {t('goals.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
          aria-label={t('common.close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Dynamic Synergy Banner */}
        {(isPowerbuilding || isRecomp || isAthletic) && (
          <div className="p-2.5 rounded-xl bg-accent/10 border border-accent/30 flex items-center gap-2 text-xs text-accent-text">
            <Zap className="w-4 h-4 shrink-0" />
            <span>
              {isPowerbuilding
                ? 'Strength + muscle: very heavy sets of the big lifts for strength, plus lighter extra work to build muscle.'
                : isRecomp
                ? 'Lose fat, keep muscle: eat a little less than usual, keep protein high, and keep lifting so you hold on to your strength.'
                : 'Fit and strong: keep adding weight to the big lifts while keeping rests short, so fitness improves alongside strength.'}
            </span>
          </div>
        )}

        {/* 5 Selectable Goals */}
        <div className="space-y-2">
          {(Object.keys(ATHLETE_GOAL_CONFIGS) as AthleteGoal[]).map((goalId) => {
            const config = ATHLETE_GOAL_CONFIGS[goalId];
            const isSelected = selectedGoals.includes(goalId);
            const Icon = GOAL_ICONS[goalId];

            return (
              <button
                key={goalId}
                type="button"
                onClick={() => handleToggle(goalId)}
                className={`w-full p-3 rounded-xl border text-left transition-all flex items-start gap-3 ${
                  isSelected
                    ? 'border-accent bg-accent/15 shadow-xs'
                    : 'border-border/70 bg-bg-card hover:border-accent/40'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    isSelected ? 'bg-accent text-accent-on' : 'bg-bg-secondary text-text-muted'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-xs font-bold leading-tight ${
                        isSelected ? 'text-text-primary' : 'text-text-secondary'
                      }`}
                    >
                      {config.label}
                    </span>
                    <div
                      className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        isSelected
                          ? 'border-accent bg-accent text-accent-on'
                          : 'border-border bg-bg-secondary'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                  </div>

                  <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{config.tagline}</p>

                  {/* Impact preview pills */}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    <span className="text-2xs font-mono px-1.5 py-0.5 rounded bg-bg-secondary/80 text-text-muted border border-border/60">
                      {t('goals.reps')} {config.defaultRepRange.min}–{config.defaultRepRange.max}
                    </span>
                    <span className="text-2xs font-mono px-1.5 py-0.5 rounded bg-bg-secondary/80 text-text-muted border border-border/60">
                      {t('goals.rest')} {config.defaultRestSeconds}s
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Real Impact Summary */}
        <div className="p-3 rounded-xl bg-bg-secondary/70 border border-border/80 space-y-1.5 text-left">
          <div className="flex items-center gap-1.5 text-2xs font-mono font-bold uppercase text-accent-text">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{t('goals.howTitle')}</span>
          </div>
          <p className="text-xs text-text-secondary leading-relaxed">
            {t('goals.howIntro')}
          </p>
          <ul className="text-xs text-text-muted space-y-0.5 list-disc list-inside">
            <li><strong>Your workouts:</strong> Changes how many reps you aim for in each set and how long you rest between sets.</li>
            <li><strong>Your food targets:</strong> Recalculates how much to eat each day — a little extra (+250 kcal) to gain, or less (-450 kcal) to lose fat — and how much protein to aim for.</li>
            <li><strong>Your home screen:</strong> Shows the progress that matters for this goal — your strongest lifts, the total weight you have lifted, or how your body weight is changing.</li>
          </ul>
        </div>

        {/* Recalculate Nutrition Option — offered only when the stats
            it derives from are real (Task 1.1) */}
        {profile?.bodyweightKg && hasRealBodyStats(profile) && (
          <label className="flex items-center gap-2.5 p-3 min-h-[44px] rounded-xl bg-bg-card border border-border cursor-pointer select-none">
            <input
              type="checkbox"
              checked={recalcMacros}
              onChange={(e) => setRecalcMacros(e.target.checked)}
              className="w-4 h-4 rounded text-accent bg-bg-elevated border-border focus:ring-accent accent-accent"
            />
            <div className="text-left text-xs leading-tight">
              <span className="font-semibold text-text-primary block">
                {t('goals.recalcTitle')}
              </span>
              <span className="text-xs text-text-muted">
                {t('goals.recalcHint')}
              </span>
            </div>
          </label>
        )}

        {/* Action Buttons */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={handleSave}
            className="btn-primary py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm"
          >
            <Check className="w-4 h-4" />
            <span>{t('goals.apply')}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary py-2.5 text-xs font-semibold"
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
