"use client";

import React, { useRef, useState } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { DecodedProgram, findDuplicateProgram, programMetaText } from '@/lib/program-sharing';
import { useStore } from '@/lib/store';
import { PlannedWorkout, dayPlanRef } from '@/lib/types';
import { getTodayDayOfWeek } from '@/lib/workout-schedule';
import ConfirmationModal from '@/components/ConfirmationModal';
import { Download, Play, X, User, Dumbbell, Sparkles } from 'lucide-react';
import { useToast } from './ui/Toast';
import { useTranslation } from '@/lib/i18n';
import { warnIfSaveNotPersisted } from '@/lib/save-health-toast';

interface ImportProgramModalProps {
  program: DecodedProgram | null;
  isOpen: boolean;
  onClose: () => void;
  onStartWorkout?: (plan: PlannedWorkout) => void;
}

export default function ImportProgramModal({
  program,
  isOpen,
  onClose,
  onStartWorkout,
}: ImportProgramModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const addPlannedWorkout = useStore((state) => state.addPlannedWorkout);
  const [isReplaceConfirmOpen, setIsReplaceConfirmOpen] = useState(false);
  const { t } = useTranslation();
  const toast = useToast();

  if (!isOpen || !program) return null;

  const createPlanObject = (): PlannedWorkout => {
    return {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `plan_${Date.now()}`,
      name: program.name,
      exercises: program.exercises,
      // FUNC-102: keep the coach note — fold it into the stored
      // description instead of dropping it after display.
      description: programMetaText(program.notes, program.description),
      goalTag: program.goalTag,
      intensityMode: program.intensityMode,
      createdAt: new Date().toISOString(),
    };
  };

  // Re-importing the same link must not mint a duplicate plan every tap.
  const existingDuplicate = () =>
    findDuplicateProgram(useStore.getState().plannedWorkouts || [], program);

  const handleImportOnly = () => {
    if (existingDuplicate()) {
      toast.info(t('import.alreadyMsg', { name: program.name }), t('import.alreadyTitle'));
      onClose();
      return;
    }
    const newPlan = createPlanObject();
    addPlannedWorkout(newPlan);
    toast.success(t('import.savedMsg', { name: program.name }), t('import.savedTitle'));
    warnIfSaveNotPersisted(toast, t); // P4-C4T plan save
    onClose();
  };

  // FUNC-32: import-and-start schedules the imported plan today —
  // when today already has a different scheduled workout, that
  // replacement is confirmed explicitly, naming both plans.
  const todayScheduledPlanName = (): string | null => {
    const st = useStore.getState();
    const sched = st.weeklySchedule?.[getTodayDayOfWeek()];
    if (!sched) return null;
    const ref = dayPlanRef(sched);
    if (ref.kind !== 'plan') return null;
    const current = (st.plannedWorkouts || []).find((p) => p.id === ref.planId);
    if (!current || current.name.trim().toLowerCase() === program.name.trim().toLowerCase()) return null;
    return sched.customTitle || current.name;
  };

  const handleImportAndStart = () => {
    if (todayScheduledPlanName()) {
      setIsReplaceConfirmOpen(true);
      return;
    }
    importAndStartNow();
  };

  const importAndStartNow = () => {
    let planToStart = existingDuplicate();
    if (!planToStart) {
      planToStart = createPlanObject();
      addPlannedWorkout(planToStart, { scheduleToday: true });
    }
    toast.success(t('import.startedMsg', { name: program.name }), t('import.startedTitle'));
    warnIfSaveNotPersisted(toast, t); // P4-C4T plan save
    onClose();
    if (onStartWorkout) {
      onStartWorkout(planToStart);
    }
  };

  return (
    <>
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-md w-full p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/70 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-base text-text-primary leading-tight">
                {t('import.title')}
              </h3>
              <p className="text-xs text-text-muted font-mono">{t('import.subtitle')}</p>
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

        {/* Coach / Program Info */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <h4 className="text-lg font-black text-text-primary tracking-tight font-sans">
              {program.name}
            </h4>
            <span className="text-2xs font-mono font-bold text-accent-text bg-accent/15 px-2 py-0.5 rounded-md">
              {t('import.exercises', { count: program.exercises.length })}
            </span>
          </div>

          {program.coachName && (
            <div className="flex items-center gap-1.5 text-xs text-text-secondary font-mono">
              <User className="w-3.5 h-3.5 text-accent" />
              <span>{t('import.sharedBy')} <strong className="text-text-primary">{program.coachName}</strong></span>
            </div>
          )}

          {program.notes && (
            <p className="text-xs text-text-muted italic bg-bg-secondary p-2 rounded-lg border border-border/60">
              &quot;{program.notes}&quot;
            </p>
          )}
        </div>

        {/* Exercises List */}
        <div className="p-3 rounded-xl bg-bg-secondary border border-border/70 space-y-2 max-h-56 overflow-y-auto">
          <span className="text-2xs font-mono font-bold uppercase text-text-muted block">
            {t('import.breakdown')}
          </span>
          <div className="space-y-1.5">
            {program.exercises.map((ex, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between p-2 rounded-lg bg-bg-card border border-border/40 text-xs font-mono"
              >
                <div className="flex items-center gap-2">
                  <span className="text-xs text-accent-text font-bold">#{idx + 1}</span>
                  <span className="font-bold text-text-primary">{ex.name}</span>
                </div>
                <div className="text-2xs text-text-secondary">
                  {t('import.setsReps', { sets: ex.targetSets, reps: ex.targetReps })}
                  {ex.targetWeight ? (
                    <span className="text-accent ml-1 font-bold">
                      @{ex.targetWeight}{ex.targetUnit || 'kg'}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="space-y-2 pt-2">
          {onStartWorkout && (
            <button
              type="button"
              onClick={handleImportAndStart}
              className="btn-primary w-full py-2.5 text-xs font-bold flex items-center justify-center gap-2 shadow-md active:scale-[0.98] transition-all"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{t('import.startNow')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleImportOnly}
            className="btn-secondary w-full py-2 text-xs font-semibold flex items-center justify-center gap-2"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('import.savePlans')}</span>
          </button>
        </div>
      </div>
    </div>
    <ConfirmationModal
      isOpen={isReplaceConfirmOpen}
      onClose={() => setIsReplaceConfirmOpen(false)}
      onConfirm={() => {
        setIsReplaceConfirmOpen(false);
        importAndStartNow();
      }}
      title={t('import.replaceTodayTitle')}
      message={t('import.replaceTodayMsg', {
        current: todayScheduledPlanName() || '',
        next: program.name,
      })}
      confirmText={t('import.replaceTodayConfirm')}
      cancelText={t('train.keepDraft')}
      variant="warning"
      icon="alert"
    />
    </>
  );
}
