'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useStore } from '@/lib/store';
import { useShallow } from 'zustand/react/shallow';
import { AIPostWorkoutTake, isSetCompleted, type WorkoutEntry } from '@/lib/types';
import { calculateWorkoutVolumeKg } from '@/lib/volume';
import { fetchPostWorkoutTake, generateDeterministicPostWorkoutTake } from '@/lib/ai-coach';
import { detectSessionPRs } from '@/lib/session-pr-detection';
import { buildSessionDebrief } from '@/lib/weekly-review';
import { getNextSessionTarget, exerciseHadPain } from '@/lib/workout-engine';
import { formatDuration, getLocalTodayStr, formatVolume } from '@/lib/formatters';
import { CollapsibleDetails } from '@/components/ui/CollapsibleDetails';
import ReportAIModal from '@/components/ReportAIModal';
import AiNoticeBanner from '@/components/AiNoticeBanner';
import { hasSeenAiNotice } from '@/lib/ai-notices';
import { useTranslation } from '@/lib/i18n';
import {
  Trophy,
  X,
  Sparkles,
  ArrowRight,
  TrendingUp,
  Clock,
  Dumbbell,
  CheckCircle2,
  Zap,
  Target,
  Flag
} from 'lucide-react';
import { kgToLbs } from '@/lib/units';

interface PostWorkoutTakeModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * Final-cert UX F-02: the finish SUMMARY (duration / volume / lifts /
   * sets / PRs) always renders; only the AI Coach's Take content is
   * conditional on the Coach toggle. Defaults to true so existing
   * coach-surface callers are unchanged.
   */
  coachEnabled?: boolean;
  completedWorkout: {
    /** FUNC-89: session attribution for the PR banner. */
    id?: string;
    date?: string;
    name: string;
    durationMinutes?: number;
    durationSeconds?: number;
    exercises: Array<{
      name: string;
      sets: Array<{ reps: number; weight?: number; unit: string; completed?: boolean; status?: string; rpe?: number }>;
    }>;
  };
}

export default function PostWorkoutTakeModal({
  isOpen,
  onClose,
  coachEnabled = true,
  completedWorkout,
}: PostWorkoutTakeModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t } = useTranslation();
  const { plannedWorkouts, coachBlocks, profile, prs } = useStore(
    // PERF-10: selector + shallow compare — no re-render on
    // unrelated store writes.
    useShallow((s) => ({
      plannedWorkouts: s.plannedWorkouts,
      coachBlocks: s.coachBlocks,
      profile: s.profile,
      prs: s.prs,
    })),
  );
  // "Vs your block" (PR-C): deterministic, local, and only present when
  // this workout belongs to a coach-managed plan. Never blocks the take.
  const blockDebrief = useMemo(() => {
    if (!isOpen) return null;
    try {
      return buildSessionDebrief({
        workoutName: completedWorkout.name,
        exercises: completedWorkout.exercises,
        plannedWorkouts,
        coachBlocks,
        dateStr: getLocalTodayStr(),
        unit: profile?.unit ?? 'kg',
      });
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, completedWorkout]);
  const [take, setTake] = useState<AIPostWorkoutTake | null>(null);
  const [showReportAI, setShowReportAI] = useState(false);
  const [loading, setLoading] = useState(true);
  // P4-M4 (Batch 17): this modal auto-fetches the AI take on open,
  // so first use must acknowledge the disclosure BEFORE anything
  // is sent. Returning users (notice already seen) fetch as before.
  const [noticeAcknowledged, setNoticeAcknowledged] = useState<boolean>(() =>
    hasSeenAiNotice('post-workout-take'),
  );
  // The engine's reason for the next-session target — shown only on demand.
  const [targetRationale, setTargetRationale] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && coachEnabled && !noticeAcknowledged) {
      // P4-M4: disclosure first — no fetch (nothing leaves the
      // device) until the banner's Got it. The summary above the
      // banner still renders; only the AI take waits. Re-check
      // storage in case the notice was acknowledged elsewhere
      // while this modal stayed mounted.
      if (hasSeenAiNotice('post-workout-take')) {
        setNoticeAcknowledged(true);
        return;
      }
      setLoading(false);
      setTake(null);
      setTargetRationale(null);
      return;
    }
    if (isOpen && !coachEnabled) {
      // UX F-02: Coach off — the summary renders without any take
      // fetch (no AI call, no loading state to resolve).
      setLoading(false);
      setTake(null);
      setTargetRationale(null);
      return;
    }
    if (isOpen) {
      let isMounted = true;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      setLoading(true);
      setTake(null);
      setTargetRationale(null);
      // Canonical next-session target, computed once from the completed
      // primary exercise — used by both the AI and fallback paths below.
      const primaryExercise = completedWorkout.exercises[0];
      const primarySets = (primaryExercise?.sets || [])
        .filter((s) => isSetCompleted(s as any))
        .map((s) => ({
          weight: parseFloat(String(s.weight)) || 0,
          reps: parseInt(String(s.reps), 10) || 0,
          rpe: typeof s.rpe === 'number' ? s.rpe : undefined,
          isWarmup: !!(s as any).isWarmup,
          unit: (s.unit as 'kg' | 'lbs') || profile?.unit || 'kg',
        }));
      const canonicalTarget =
        primaryExercise && primarySets.length > 0
          ? getNextSessionTarget(
              primaryExercise.name,
              primarySets,
              // Same unit fallback as ai-coach's deterministic take, so the
              // rationale shown always belongs to the target displayed.
              (primarySets[0]?.unit as 'kg' | 'lbs') || 'kg',
              { hadPain: exerciseHadPain(completedWorkout, primaryExercise.name) }
            )
          : null;
      // Timeout guard: never leave the athlete stuck on "Generating...".
      // After 20s, fall back to the deterministic local take.
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Coach take timed out')), 20000);
      });
      // PERF-10: fetchPostWorkoutTake builds the AI user context from
      // the whole state — read it imperatively at call time instead
      // of subscribing this modal to every store write.
      Promise.race([fetchPostWorkoutTake(useStore.getState(), completedWorkout), timeoutPromise])
        .then((res) => {
          if (isMounted) {
            // The next-session target always comes from the canonical
            // getNextSessionTarget() — the same function the Training
            // Adaptation Summary reads — so the two surfaces agree even
            // when Gemini generates the rest of the take.
            setTake(
              canonicalTarget
                ? { ...res, nextSessionTarget: `NEXT SESSION TARGET: ${canonicalTarget.summaryText}` }
                : res
            );
            setTargetRationale(canonicalTarget?.rationale ?? null);
            setLoading(false);
          }
        })
        .catch((err) => {
          console.error('Failed to get post-workout take:', err);
          if (isMounted) {
            setTargetRationale(canonicalTarget?.rationale ?? null);
            // Fallback: deterministic local take so the modal always has content.
            try {
              setTake(generateDeterministicPostWorkoutTake(completedWorkout));
            } catch {
              setTake({
                headline: t('take.fallbackHeadline'),
                summary: t('take.fallbackSummary'),
                nextSessionTarget: '',
                source: 'offline_heuristic',
              } as unknown as AIPostWorkoutTake);
            }
            setLoading(false);
          }
        });

      return () => {
        isMounted = false;
        if (timeoutId) clearTimeout(timeoutId);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, coachEnabled, noticeAcknowledged]);

  const userUnit = profile?.unit || 'kg';
  const totalSets = useMemo(() => {
    return completedWorkout.exercises.reduce((acc, e) => acc + e.sets.filter((s) => isSetCompleted(s as any)).length, 0);
  }, [completedWorkout.exercises]);

  const totalVolume = useMemo(() => {
    // Final-cert D-3: canonical DI-05 volume (lib/volume) — the old
    // loop required w > 0 and never added bodyweight load, so a
    // pull-ups-only session displayed 0 kg instead of 2400 kg.
    const volKg = calculateWorkoutVolumeKg(
      completedWorkout as unknown as WorkoutEntry,
      profile?.bodyweightKg,
    );
    return formatVolume(volKg, userUnit);
  }, [completedWorkout, profile?.bodyweightKg, userUnit]);

  // QA-hardening R2: the banner reads the ONE session-PR detection
  // (lib/session-pr-detection) — records attributable to the session
  // just finished, not every record dated today. A PR from an earlier
  // session today is not this session's news; the old date-only
  // filter let the banner and the headline celebrate different PRs.
  const todayStr = useMemo(() => getLocalTodayStr(), []);
  const todayPRs = useMemo(() => {
    return detectSessionPRs(prs || [], {
      id: completedWorkout.id,
      date: completedWorkout.date || todayStr,
      exercises: completedWorkout.exercises || [],
    });
  }, [prs, todayStr, completedWorkout]);

  if (!isOpen) return null;

  return (
    <div ref={modalRef} {...dialogProps}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t('take.aria')}
    >
      <div className="bg-bg-card border border-border rounded-2xl w-full max-w-md max-h-[88dvh] flex flex-col shadow-2xl relative animate-scale-in overflow-hidden">
        {/* Sticky Header */}
        <div className="p-4 pb-3 border-b border-border flex items-center justify-between shrink-0 bg-bg-card z-10">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-800 dark:text-emerald-400 shrink-0">
              <Trophy className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-base text-text-primary leading-tight">
                {t('take.title')}
              </h3>
              <p className="text-xs text-text-muted break-words">
                {t('take.loggedTo', { name: completedWorkout.name || t('take.workoutFallback') })}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer transition-colors"
            aria-label={t('take.closeAria')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4">
          {/* Quick Numbers Bar: 4 Core Athletic Metrics */}
        <div className="grid grid-cols-4 gap-1.5 py-2.5 border-y border-border text-center bg-bg-secondary/30 rounded-xl px-2">
          <div>
            <span className="text-2xs uppercase tracking-wider text-text-muted block">{t('take.duration')}</span>
            <span className="font-bold text-xs sm:text-sm text-text-primary font-mono">
              {completedWorkout.durationSeconds !== undefined
                ? formatDuration(completedWorkout.durationSeconds)
                : completedWorkout.durationMinutes !== undefined
                ? formatDuration(completedWorkout.durationMinutes * 60)
                : '--'}
            </span>
          </div>
          <div>
            <span className="text-2xs uppercase tracking-wider text-text-muted block">{t('take.volume')}</span>
            <span className="font-bold text-xs sm:text-sm text-accent-text font-mono truncate block" title={totalVolume}>
              {totalVolume}
            </span>
          </div>
          <div>
            <span className="text-2xs uppercase tracking-wider text-text-muted block">{t('take.lifts')}</span>
            <span className="font-bold text-xs sm:text-sm text-text-primary font-mono">
              {completedWorkout.exercises.length}
            </span>
          </div>
          <div>
            <span className="text-2xs uppercase tracking-wider text-text-muted block">{t('take.sets')}</span>
            <span className="font-bold text-xs sm:text-sm text-emerald-800 dark:text-emerald-400 font-mono">
              {totalSets}
            </span>
          </div>
        </div>

        {/* New PR Milestone Banner (if achieved) */}
        {todayPRs.length > 0 && (
          <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2 animate-scale-in">
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-400">
              <Zap className="w-4 h-4 fill-amber-500" />
              <span>{t(todayPRs.length > 1 ? 'take.newPrs' : 'take.newPr', { count: todayPRs.length })}</span>
            </div>
            <div className="space-y-1.5">
              {todayPRs.map((pr) => {
                const isRepPR = pr.prType === 'reps' || pr.notes?.includes('Rep PR');
                const displayWeight = userUnit === 'lbs' ? pr.weightLbs : pr.weightKg;
                return (
                  <div
                    key={pr.id}
                    className="flex items-center justify-between p-2 rounded-xl bg-bg-card/90 border border-amber-500/30 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-accent/15 flex items-center justify-center shrink-0">
                        {isRepPR ? (
                          <Zap className="w-3.5 h-3.5 text-accent fill-accent" />
                        ) : (
                          <Trophy className="w-3.5 h-3.5 text-accent" />
                        )}
                      </div>
                      <div>
                        <span className="font-bold text-text-primary block">{pr.exercise}</span>
                        <span className="text-xs text-text-muted font-mono">
                          {isRepPR ? (pr.notes || t('take.repMilestone')) : `1RM: ${userUnit === 'lbs' ? Math.round(kgToLbs(pr.oneRepMax)) : pr.oneRepMax} ${userUnit}`}
                        </span>
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <span className="font-black text-amber-800 dark:text-amber-400 text-xs block">
                        {displayWeight} {userUnit} × {pr.reps}
                      </span>
                      <span className="text-2xs text-text-muted uppercase font-sans font-semibold">
                        {isRepPR ? t('take.repPr') : t('take.oneRmPr')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* P3-G2 + P4-M4: first-use AI disclosure for the coach's
            take; acknowledging it releases the gated first fetch. */}
        {coachEnabled && (
          <AiNoticeBanner
            feature="post-workout-take"
            onAcknowledge={() => setNoticeAcknowledged(true)}
          />
        )}

        {/* Coach's Take Card — the ONLY coach-conditional section
            (UX F-02): the summary above always renders. */}
        {coachEnabled && (loading ? (
          <div className="py-6 text-center space-y-2">
            <Sparkles className="w-5 h-5 text-accent animate-spin mx-auto" />
            <p className="text-xs text-text-muted font-medium">
              {t('take.generating')}
            </p>
          </div>
        ) : take ? (
          <div className="p-4 rounded-xl bg-accent/10 border border-accent/20 space-y-3 animate-fade-in">
            <div className="flex items-center justify-between text-2xs">
              <span className="font-bold uppercase tracking-wider text-accent flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" /> {t('take.coachTake')}
              </span>
              <div className="flex items-center gap-1.5">
                {take.source === 'gemini' ? (
                  <span className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-800 dark:text-emerald-400">
                    {t('take.autoregulated')}
                  </span>
                ) : (
                  <span className="text-2xs font-semibold px-2 py-0.5 rounded-full bg-bg-secondary text-text-muted border border-border">
                    {t('take.localCoach')}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowReportAI(true)}
                  aria-label={t('common.reportAiContent')}
                  title={t('common.reportAiContent')}
                  data-testid="report-ai-coach-take"
                  className="p-1.5 rounded-lg text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                >
                  <Flag className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <p className="text-sm font-black text-text-primary leading-snug">
              {take.headline}
            </p>

            <p className="text-xs text-text-secondary leading-relaxed">
              {take.volumeVsLastWeek}
            </p>

            {/* Next session target */}
            <div className="p-3 rounded-lg bg-bg-secondary border border-border space-y-1">
              <div className="flex items-center gap-1 text-2xs font-bold text-text-muted uppercase tracking-wider">
                <Target className="w-3.5 h-3.5 text-accent" />
                <span>{t('take.nextTarget')}</span>
              </div>
              <p className="text-xs font-semibold text-text-primary">
                {take.nextSessionTarget}
              </p>
              {targetRationale && (
                <CollapsibleDetails label={t('take.whyTarget')}>
                  <p>{targetRationale}</p>
                </CollapsibleDetails>
              )}
            </div>
          </div>
        ) : null)}

        {/* Vs your block (PR-C) — coach-managed workouts only */}
        {blockDebrief && (
          <div className="p-4 rounded-xl bg-bg-secondary border border-border space-y-2 animate-fade-in">
            <span className="font-bold uppercase tracking-wider text-accent-text flex items-center gap-1 text-2xs">
              <Flag className="w-3.5 h-3.5" /> {t('weeklyReview.vsBlockTitle')}
            </span>
            {blockDebrief.lines.map((line, i) => (
              <p key={i} className="text-xs text-text-secondary leading-relaxed">
                {line}
              </p>
            ))}
            <p className="text-xs font-semibold text-text-primary">{blockDebrief.cue}</p>
          </div>
        )}
        </div>

        {take && (
          <ReportAIModal
            isOpen={showReportAI}
            onClose={() => setShowReportAI(false)}
            sourceFeature="AI Coach — Post-Workout Take"
            aiContentSnippet={[take.headline, take.volumeVsLastWeek, take.nextSessionTarget]
              .filter(Boolean)
              .join(' — ')}
          />
        )}

        {/* Sticky Pinned Footer with Done CTA */}
        <div className="p-4 pt-3 border-t border-border shrink-0 bg-bg-card z-10">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3.5 rounded-xl bg-accent text-accent-on font-bold text-xs hover:bg-accent-dim hover:text-accent-on-dim active:scale-98 transition-all shadow-md cursor-pointer flex items-center justify-center gap-1.5"
            aria-label={t('take.doneAria')}
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
            <span>{t('take.done')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
