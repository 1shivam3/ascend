'use client';

import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Play,
  Edit2,
  Share2,
  Trash2,
  Clock,
  Flame,
} from 'lucide-react';
import { PlannedWorkout } from '@/lib/types';
import FormCuesSheet, { hasExerciseFormSurface } from '@/components/FormCuesSheet';
import Switch from '@/components/ui/Switch';
import { useStore } from '@/lib/store';
import { useShallow } from 'zustand/react/shallow';
import { getLastExercisePerformance, estimateSessionMinutes } from '@/lib/workout-engine';
import { buildPercentSuggestions } from '@/lib/percent-1rm';
import { getWorkoutBodyParts } from '@/lib/workout-schedule';
import { applyPackedSwapsToPlan } from '@/lib/crowded-gym';
import { useTranslation } from '@/lib/i18n';
import { kgToLbs } from '@/lib/units';
import { useModalA11y } from '@/lib/use-modal-a11y';

interface WorkoutDetailsViewProps {
  plan: PlannedWorkout;
  onBack: () => void;
  onStart: (plan: PlannedWorkout) => void;
  onEdit?: (plan: PlannedWorkout) => void;
  onShare?: (plan: PlannedWorkout) => void;
  onDelete?: (plan: PlannedWorkout) => void;
}

export default function WorkoutDetailsView({
  plan,
  onBack,
  onStart,
  onEdit,
  onShare,
  onDelete,
}: WorkoutDetailsViewProps) {
  const { profile, workouts, prs, trainingProfile } = useStore(
    // PERF-10: selector + shallow compare — no re-render on
    // unrelated store writes.
    useShallow((s) => ({
      profile: s.profile,
      workouts: s.workouts,
      prs: s.prs,
      trainingProfile: s.trainingProfile,
    })),
  );
  const { t, language } = useTranslation();
  const userUnit = profile?.unit || 'kg';

  // P3-C5: this full-screen overlay (fixed, z-60) had no modal or
  // back registration — hardware back fell through to tab navigation
  // instead of returning to the plan list, and TalkBack could wander
  // into the page behind it. Registering with the shared modal
  // system gives it dialog semantics, focus trap/restore, Escape,
  // background inert, and topmost-modal back handling (onBack).
  // The nested FormCuesSheet registers above it, so back closes the
  // sheet first. Accessible name derives from the plan-name h1.
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(overlayRef, true, onBack);

  // Plan-detail rows open the shared Form cues sheet (declutter PR 1:
  // the rows' chevrons used to be dead affordances). Only exercises
  // that actually have cues/a demo are tappable — no fake affordance.
  const [formCuesExercise, setFormCuesExercise] = useState<string | null>(null);

  // Crowded-gym pre-swap: a single toggle swaps the WHOLE session to
  // dumbbell/bodyweight equivalents on a copy — the saved plan is never
  // touched, and toggling OFF restores the original view. Start passes
  // whichever version is on screen.
  const [gymPacked, setGymPacked] = React.useState(false);
  const isLbs = (plan.exercises?.[0]?.targetUnit || userUnit) === 'lbs';
  const packedResult = React.useMemo(
    () =>
      gymPacked
        ? applyPackedSwapsToPlan(plan, isLbs, {
            exclusions: trainingProfile?.dislikedExercises || [],
          })
        : null,
    [gymPacked, plan, isLbs, trainingProfile?.dislikedExercises]
  );
  const displayPlan = packedResult?.plan ?? plan;

  // %1RM suggestions for the ORIGINAL plan (percent mode only). Keyed
  // by exercise index; packed-gym swaps change the exercise list, so
  // suggestions are shown only when the packed view is off.
  const percentSuggestions = React.useMemo(
    () =>
      !gymPacked && plan.intensityMode === 'percent'
        ? buildPercentSuggestions(plan, prs || [], workouts || [], userUnit)
        : {},
    [gymPacked, plan, prs, workouts, userUnit]
  );

  const exerciseCount = displayPlan.exercises?.length || 0;
  const estimatedDuration = estimateSessionMinutes(displayPlan);

  const bodyParts = React.useMemo(() => {
    const detected = getWorkoutBodyParts(displayPlan.exercises || []);
    if (detected.length > 0) return detected.slice(0, 2);
    if (displayPlan.goalTag) return [displayPlan.goalTag];
    return ['Strength', 'Full Body'];
  }, [displayPlan]);

  const defaultDescription =
    plan.description || t('train.defaultPlanDescription');

  return (
    <div ref={overlayRef} {...dialogProps} className="fixed inset-0 z-[60] bg-bg-primary text-text-primary flex flex-col justify-between max-w-md mx-auto overflow-y-auto animate-fade-in pb-28">
      {/* ── Top Navigation Bar ────────────────────────────────────────────── */}
      <div
        // AND-11: full-screen shell bar clears the status bar.
        style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
        className="sticky top-0 z-20 bg-bg-primary/90 backdrop-blur-md px-4 py-3 flex items-center justify-between border-b border-border/60"
      >
        <button
          type="button"
          onClick={onBack}
          aria-label={t('train.backToWorkouts')}
          className="w-11 h-11 rounded-full bg-bg-card border border-border flex items-center justify-center text-text-primary hover:bg-bg-elevated active:scale-95 transition-all cursor-pointer"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <span className="text-xs font-semibold tracking-wider uppercase text-text-muted">
          {t('train.detailsTitle')}
        </span>

        <div className="flex items-center gap-2">
          {onShare && (
            <button
              type="button"
              onClick={() => onShare(plan)}
              aria-label={t('train.sharePlan')}
              className="w-11 h-11 rounded-full bg-bg-card border border-border flex items-center justify-center text-text-primary hover:bg-bg-elevated active:scale-95 transition-all cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-text-muted" />
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(plan)}
              aria-label={t('train.editPlan')}
              className="w-11 h-11 rounded-full bg-bg-card border border-border flex items-center justify-center text-text-primary hover:bg-bg-elevated active:scale-95 transition-all cursor-pointer"
            >
              <Edit2 className="w-4 h-4 text-text-muted" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={() => onDelete(plan)}
              aria-label={t('train.deletePlan')}
              className="w-11 h-11 rounded-full bg-bg-card border border-border flex items-center justify-center text-text-primary hover:bg-bg-elevated active:scale-95 transition-all cursor-pointer"
            >
              <Trash2 className="w-4 h-4 text-text-muted" />
            </button>
          )}
        </div>
      </div>

      {/* pb-40 on the scrolling content itself: the fixed Start CTA
          below must never cover the last exercise row (declutter PR 1 —
          bottom padding on the outer scroller alone did not hold). */}
      <div className="px-4 pt-4 pb-40 space-y-5 flex-1">
        {/* ── Hero Photograph (Reference Screen 11) ───────────────────────── */}
        <div className="relative w-full h-44 rounded-2xl overflow-hidden bg-bg-card border border-border shadow-md">
          {/* PERF-12: WebP (31 KB). P2-P6: the 532 KB JPEG fallback
              is gone — Android WebView and all modern browsers
              decode WebP. (LEG-20 license deferral still applies
              to this WebP asset.) */}
          <picture className="block w-full h-full">
            <source srcSet="/images/splash-athlete.webp" type="image/webp" />
            <img
              src="/images/splash-athlete.webp"
              alt={t('train.detailsTitle')}
              width={768}
              height={1376}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover object-center filter brightness-90"
            />
          </picture>
          <div className="absolute inset-0 bg-gradient-to-t from-[#171916] via-transparent to-transparent opacity-90" />
          <div className="absolute bottom-3 left-3 flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-[#171916]/80 backdrop-blur-sm border border-[#2C302B] text-2xs font-semibold text-[#F3F0E7] flex items-center gap-1">
              <Clock className="w-3 h-3 text-accent" />
              {t('train.minutesShort', { count: estimatedDuration })}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-[#171916]/80 backdrop-blur-sm border border-[#2C302B] text-2xs font-semibold text-[#F3F0E7] flex items-center gap-1">
              <Flame className="w-3 h-3 text-accent" />
              {t('train.exercisesCount', { count: exerciseCount })}
            </span>
          </div>
        </div>

        {/* ── Title, Metadata & Description ───────────────────────────────── */}
        <div className="space-y-2">
          <h1 className="text-2xl font-bold text-text-primary tracking-tight leading-snug">
            {plan.name.replace(/^Builtin\s+/i, '')}
          </h1>

          <div className="flex items-center gap-2 flex-wrap">
            {bodyParts.map((tag, i) => (
              <span
                key={i}
                className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-bg-card text-text-muted border border-border"
              >
                {tag}
              </span>
            ))}
            {/* Declutter PR 1: duration + exercise count live in the
                hero chips above — the meta line used to repeat them
                verbatim a second time. */}
          </div>

          <p className="text-sm text-text-muted leading-relaxed pt-1">
            {defaultDescription}
          </p>
        </div>

        {/* ── Exercises Section ────────────────────────────────────────────── */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-text-primary tracking-tight">
              {t('train.exercises')}
            </h2>
          </div>

          {/* Crowded-gym pre-swap toggle */}
          <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-bg-card border border-border">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-text-primary">{t('packed.toggle')}</p>
              <p className="text-xs text-text-muted mt-0.5 leading-relaxed">
                {gymPacked && packedResult
                  ? t('packed.swappedCount', { count: packedResult.swappedCount })
                  : t('packed.previewHint')}
              </p>
            </div>
            <Switch
              checked={gymPacked}
              onChange={(next) => setGymPacked(next)}
              ariaLabel={t('packed.toggle')}
            />
          </div>

          <div className="space-y-2.5">
            {displayPlan.exercises?.map((ex, idx) => {
              const lastPerf = getLastExercisePerformance(ex.name, workouts, userUnit);
              const targetSets = ex.targetSets || 3;
              const targetReps = ex.targetReps || 8;
              const targetW = ex.targetWeight;

              const canShowForm = hasExerciseFormSurface(ex.name, language);
              const rowInner = (
                <>
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-bg-elevated border border-border flex items-center justify-center shrink-0 text-text-muted">
                      <Dumbbell className="w-4 h-4 text-accent" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-sm text-text-primary break-words">
                        {ex.name}
                      </h3>
                      <div className="flex items-center gap-2 flex-wrap text-xs text-text-muted mt-0.5">
                        <span>
                          {t('train.setsReps', { sets: targetSets, reps: targetReps })}
                          {targetW ? ` @ ${targetW} ${ex.targetUnit || userUnit}` : ''}
                        </span>
                        {!targetW && percentSuggestions[idx] && (
                          <span className="text-2xs text-accent-text font-mono">
                            {t('plan.suggestedFrom1rm', {
                              weight: percentSuggestions[idx].weights[0],
                              unit: percentSuggestions[idx].unit,
                              pct: 80,
                              e1rm:
                                percentSuggestions[idx].unit === 'lbs'
                                  ? Math.round(kgToLbs(percentSuggestions[idx].e1rmKg))
                                  : Math.round(percentSuggestions[idx].e1rmKg),
                            })}
                          </span>
                        )}
                        {lastPerf && lastPerf.bestWeight > 0 && (
                          <span className="text-2xs text-text-muted/80 font-mono">
                            {t('train.prevBest', { weight: lastPerf.bestWeight, unit: userUnit, reps: lastPerf.bestReps })}
                          </span>
                        )}
                      </div>
                      {gymPacked && ex.notes && (
                        <p className="text-xs text-accent-text mt-0.5">{ex.notes}</p>
                      )}
                    </div>
                  </div>

                  {canShowForm && <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />}
                </>
              );
              const rowClassName =
                'p-3.5 rounded-xl bg-bg-card border border-border flex items-center justify-between gap-3 shadow-xs hover:border-border-hover transition-colors w-full text-left';
              return canShowForm ? (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setFormCuesExercise(ex.name)}
                  className={`${rowClassName} cursor-pointer`}
                  aria-label={`${ex.name} — ${t('workout.formCuesHeading')}`}
                >
                  {rowInner}
                </button>
              ) : (
                <div key={idx} className={rowClassName}>
                  {rowInner}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {formCuesExercise && (
        <FormCuesSheet
          exerciseName={formCuesExercise}
          onClose={() => setFormCuesExercise(null)}
        />
      )}

      {/* ── Fixed Bottom CTA ──────────────────────────────────────────────── */}
      <div className="fixed bottom-0 left-0 right-0 max-w-md mx-auto p-4 bg-gradient-to-t from-bg-primary via-bg-primary/95 to-transparent z-[70]">
        <button
          type="button"
          onClick={() => onStart(displayPlan)}
          className="w-full py-4 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim active:scale-[0.99] text-accent-on font-bold text-base shadow-lg shadow-accent/25 flex items-center justify-center gap-2 transition-all cursor-pointer"
        >
          <Play className="w-4 h-4 fill-white" />
          <span>{t('train.startWorkout')}</span>
        </button>
      </div>
    </div>
  );
}
