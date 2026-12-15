'use client';

import React, { useState } from 'react';
import { TrainingDecision } from '@/lib/types';
import { useStore } from '@/lib/store';
import {
  Check,
  RotateCcw,
  TrendingUp,
  AlertTriangle,
  Info,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useToast } from './ui/Toast';
import { Button } from '@/components/ui/Button';
import { useTranslation } from '@/lib/i18n';
import { Card } from '@/components/ui/Card';
import { convertWeight } from '@/lib/units';
import { Badge } from '@/components/ui/Badge';

interface TrainingDecisionCardProps {
  decision: TrainingDecision;
  userUnit?: 'kg' | 'lbs';
  onAccepted?: (decision: TrainingDecision) => void;
  onOverridden?: (decision: TrainingDecision) => void;
  onDismissed?: (decision: TrainingDecision) => void;
}

export default function TrainingDecisionCard({
  decision,
  userUnit = 'kg',
  onAccepted,
  onOverridden,
  onDismissed,
}: TrainingDecisionCardProps) {
  const acceptTrainingDecision = useStore((state) => state.acceptTrainingDecision);
  const overrideTrainingDecision = useStore((state) => state.overrideTrainingDecision);
  const dismissTrainingDecision = useStore((state) => state.dismissTrainingDecision);
  const { t } = useTranslation();
  const toast = useToast();

  // FUNC-17: decision weights live in decision.unit; everything this
  // card shows or accepts is in userUnit. Legacy unitless decisions
  // are assumed already in userUnit (old behavior).
  const decisionUnit = decision.unit ?? userUnit;
  const disp = (w: number) => Math.round(convertWeight(w, decisionUnit, userUnit) * 10) / 10;
  // deltaKg is true kg on unit-tagged decisions; legacy stored the
  // delta in the then-current unit despite the name.
  const deltaDisplay = decision.unit
    ? Math.round(convertWeight(decision.deltaKg, 'kg', userUnit) * 10) / 10
    : decision.deltaKg;

  const [isOverriding, setIsOverriding] = useState(false);
  const [customWeight, setCustomWeight] = useState<number>(disp(decision.nextPrescription.weight));

  const isAccepted = decision.status === 'accepted';
  const isOverridden = decision.status === 'overridden';
  const isDismissed = decision.status === 'dismissed';

  const handleDismiss = () => {
    dismissTrainingDecision(decision.exerciseName, decision);
    if (onDismissed) onDismissed({ ...decision, status: 'dismissed' });
  };

  const handleAccept = () => {
    acceptTrainingDecision(decision.exerciseName, decision);
    toast.success(t('decision.acceptedMsg', { weight: disp(decision.nextPrescription.weight), unit: userUnit, exercise: decision.exerciseName }), t('decision.acceptedTitle'));
    if (onAccepted) onAccepted({ ...decision, status: 'accepted' });
  };

  const handleOverride = () => {
    // Input is in userUnit; storage is in decision.unit.
    const storedOverride = Math.round(convertWeight(customWeight, userUnit, decisionUnit) * 10) / 10;
    overrideTrainingDecision(decision.exerciseName, storedOverride, decision);
    toast.info(t('decision.overriddenMsg', { exercise: decision.exerciseName, weight: customWeight, unit: userUnit }), t('decision.overriddenTitle'));
    setIsOverriding(false);
    if (onOverridden) onOverridden({ ...decision, userOverrideWeight: storedOverride, status: 'overridden' });
  };

  const isPositive = deltaDisplay > 0;
  const isNegative = deltaDisplay < 0;

  return (
    <Card variant="default" padding="md" className="space-y-3 font-sans border-border/80">
      {/* Header Row: Exercise Name & Delta */}
      <div className="flex items-center justify-between">
        <div>
          <span className="text-2xs font-mono font-bold uppercase tracking-wider text-accent-text block">
            {t('decision.ledger')}
          </span>
          <h3 className="text-base font-black font-display text-text-primary tracking-tight">
            {decision.exerciseName.toUpperCase()}
          </h3>
        </div>

        <div>
          {isPositive ? (
            <Badge variant="success" size="sm">
              +{deltaDisplay} {userUnit}
            </Badge>
          ) : isNegative ? (
            <Badge variant="warning" size="sm">
              {deltaDisplay} {userUnit}
            </Badge>
          ) : (
            <Badge variant="neutral" size="sm">
              {t('decision.loadHeld')}
            </Badge>
          )}
        </div>
      </div>

      {/* Comparison: Previous vs Next (Understandable in 3 seconds) */}
      <div className="grid grid-cols-2 gap-2.5 font-mono">
        <div className="p-2.5 rounded-xl bg-bg-secondary border border-border/70 text-center">
          <span className="text-2xs uppercase font-bold text-text-muted block">{t('decision.previous')}</span>
          <span className="text-sm font-bold text-text-primary block mt-0.5">
            {disp(decision.previousPerformance.weight)} {userUnit} × {decision.previousPerformance.reps}
          </span>
          {decision.previousPerformance.rpe && (
            <span className="text-xs text-text-muted block">
              @{decision.previousPerformance.rpe} RPE
            </span>
          )}
        </div>

        <div className="p-2.5 rounded-xl bg-accent/10 border border-accent/30 text-center">
          <span className="text-2xs uppercase font-bold text-accent-text block">{t('decision.next')}</span>
          <span className="text-sm font-black text-text-primary block mt-0.5">
            {isOverridden
              ? t('decision.manual', { weight: decision.userOverrideWeight !== undefined ? disp(decision.userOverrideWeight) : '', unit: userUnit })
              : `${disp(decision.nextPrescription.weight)} ${userUnit} × ${decision.nextPrescription.reps}`}
          </span>
          <span className="text-xs text-accent-text block">
            {t('decision.target', { rpe: decision.expectedRpe || decision.nextPrescription.targetRpe || 8 })}
          </span>
        </div>
      </div>

      {/* Why? Audit & Evidence */}
      <div className="p-2.5 rounded-xl bg-bg-secondary/60 border border-border/60 text-left space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-2xs font-mono font-bold text-accent-text uppercase">{t('decision.why')}</span>
          <span className="text-2xs font-mono text-text-muted">
            {t(decision.evidenceCount === 1 ? 'decision.evidenceOne' : 'decision.evidence', { count: decision.evidenceCount })}
          </span>
        </div>
        <p className="text-xs text-text-secondary leading-snug">
          {decision.explanation}
        </p>
      </div>

      {/* Action Controls: Accept / Override */}
      {isOverriding ? (
        <div className="p-2.5 rounded-xl bg-bg-secondary border border-border/80 space-y-2 animate-fade-in text-left">
          <span className="text-2xs font-mono font-bold uppercase text-text-muted block">
            {t('decision.customWeight', { unit: userUnit })}
          </span>
          <div className="flex items-center gap-2">
            <input
              aria-label={t('decision.customWeight', { unit: userUnit })}
              type="number"
              step={userUnit === 'lbs' ? '5' : '2.5'}
              value={customWeight}
              onChange={(e) => setCustomWeight(parseFloat(e.target.value) || 0)}
              className="flex-1 bg-bg-card border border-border rounded-lg py-1.5 px-3 text-xs font-mono font-bold text-text-primary outline-none focus:border-accent"
            />
            <Button variant="primary" size="sm" onClick={handleOverride}>
              {t('common.save')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setIsOverriding(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          {isAccepted ? (
            <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-400 text-xs font-mono font-bold">
              <ShieldCheck className="w-4 h-4" />
              <span>{t('decision.targetAccepted')}</span>
            </div>
          ) : isOverridden ? (
            <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-400 text-xs font-mono font-bold">
              <Sparkles className="w-4 h-4" />
              <span>{t('decision.manualActive')}</span>
            </div>
          ) : isDismissed ? (
            <div className="flex items-center gap-1.5 text-text-muted text-xs font-mono font-bold">
              <X className="w-4 h-4" />
              <span>{t('decision.dismissedState')}</span>
            </div>
          ) : (
            <span className="text-2xs text-text-muted font-mono">
              {t('decision.suggested')}
            </span>
          )}

          {!isDismissed && (
            <div className="flex items-center gap-2">
              {!isAccepted && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleAccept}
                  leftIcon={<Check className="w-3.5 h-3.5 stroke-[3]" />}
                >
                  {t('decision.accept')}
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setCustomWeight(
                    disp(
                      isOverridden
                        ? decision.userOverrideWeight || decision.nextPrescription.weight
                        : decision.nextPrescription.weight
                    )
                  );
                  setIsOverriding(true);
                }}
              >
                {isOverridden ? t('decision.editOverride') : t('decision.override')}
              </Button>
              {!isAccepted && !isOverridden && (
                <Button variant="ghost" size="sm" onClick={handleDismiss}>
                  {t('decision.dismiss')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
