'use client';

import React, { useState, useMemo, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import {
  X,
  Droplet,
  Plus,
  RotateCcw,
  Sliders,
  Check,
  Flame,
  Sun,
  Dumbbell,
  Clock,
} from 'lucide-react';
import { useStore } from '@/lib/store';
import { useToday } from '@/lib/use-today';
import { useToast } from '@/components/ui/Toast';
import ConfirmationModal from '@/components/ConfirmationModal';
import { useTranslation } from '@/lib/i18n';
import {
  toLocalDateString,
  calculateHydrationTarget,
  getDayType,
} from '@/lib/habits';
import { formatWater } from '@/lib/formatters';
import { DEFAULT_BODYWEIGHT_KG } from '@/lib/defaults';

interface HydrationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function HydrationModal({ isOpen, onClose }: HydrationModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t } = useTranslation();
  const toast = useToast();
  const [selectedDay, setSelectedDay] = useState<'today' | 'yesterday'>('today');
  // A4 (audit): the reset confirm used to be a native window.confirm(),
  // which breaks the modal focus-trap/Escape contract and is not
  // localised. It is now the app's ConfirmationModal.
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const todayStr = useToday();
  const yesterdayStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return toLocalDateString(d);
  }, [todayStr]);

  const activeDateStr = selectedDay === 'today' ? todayStr : yesterdayStr;

  const profile = useStore((state) => state.profile);
  const workouts = useStore((state) => state.workouts);
  const waterLogs = useStore((state) => state.waterLogs || {});
  const waterBatches = useStore((state) => (state.waterBatches || {})[activeDateStr] || []);
  const hydrationConfig = useStore((state) => state.hydrationConfig);
  const dayTypeOverrides = useStore((state) => state.dayTypeOverrides || {});

  const logWater = useStore((state) => state.logWater);
  const resetWater = useStore((state) => state.resetWater);
  const setHydrationConfig = useStore((state) => state.setHydrationConfig);

  const currentDayType = getDayType(activeDateStr, workouts, dayTypeOverrides);

  // Form states for target adjustment
  const [showConfig, setShowConfig] = useState(false);
  const [customMl, setCustomMl] = useState(
    hydrationConfig?.isCustomTarget ? String(hydrationConfig.dailyTargetMl) : ''
  );
  const [isCustom, setIsCustom] = useState(!!hydrationConfig?.isCustomTarget);
  const [isHotEnvironment, setIsHotEnvironment] = useState(
    (hydrationConfig?.climateAdjustmentMl || 0) > 0
  );
  const [manualLogAmount, setManualLogAmount] = useState('');

  if (!isOpen) return null;

  const currentWaterMl = waterLogs[activeDateStr] || 0;

  const currentTargetMl = calculateHydrationTarget({
    bodyweightKg: profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG,
    isTrainingDay: currentDayType === 'training',
    climateHeat: isHotEnvironment,
    customTargetMl: isCustom && Number(customMl) > 0 ? Number(customMl) : undefined,
    isCustomTarget: isCustom,
  });

  const remainingMl = Math.max(0, currentTargetMl - currentWaterMl);
  const pct = Math.min(100, Math.round((currentWaterMl / currentTargetMl) * 100));

  const handleQuickAdd = (amt: number) => {
    logWater(amt, activeDateStr);
    const dayLabel = t(selectedDay === 'today' ? 'hydration.dayToday' : 'hydration.dayYesterday');
    toast.success(t('hydration.loggedForDay', { amt, day: dayLabel }), t('hydration.updatedTitle'));
  };

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseInt(manualLogAmount, 10);
    if (isNaN(amt) || amt <= 0) return;
    logWater(amt, activeDateStr);
    setManualLogAmount('');
    const dayLabel = t(selectedDay === 'today' ? 'hydration.dayToday' : 'hydration.dayYesterday');
    toast.success(t('hydration.loggedForDay', { amt, day: dayLabel }), t('hydration.updatedTitle'));
  };

  const handleReset = () => {
    setShowResetConfirm(true);
  };

  const handleConfirmReset = () => {
    setShowResetConfirm(false);
    resetWater(activeDateStr);
    toast.info(t(selectedDay === 'today' ? 'hydration.resetDoneToday' : 'hydration.resetDoneYesterday'), t('hydration.resetTitle2'));
  };

  const handleSaveConfig = () => {
    const customNum = parseInt(customMl, 10);
    setHydrationConfig({
      dailyTargetMl: isCustom && !isNaN(customNum) && customNum > 0 ? customNum : currentTargetMl,
      isCustomTarget: isCustom,
      climateAdjustmentMl: isHotEnvironment ? 300 : 0,
    });
    setShowConfig(false);
    toast.success(t('hydration.targetSaved'), t('hydration.prefsUpdated'));
  };

  return (
    <>
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-md w-full p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2 text-sky-800 dark:text-sky-400">
            <div className="w-8 h-8 rounded-xl bg-sky-500/15 flex items-center justify-center">
              <Droplet className="w-5 h-5 fill-sky-500/20 stroke-sky-500" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-text-primary leading-tight">
                {t('hydration.title')}
              </h2>
              <p className="text-xs text-text-muted">{t('hydration.subtitle')}</p>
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

        {/* Day Selector: Today vs Yesterday */}
        <div className="flex p-1 bg-bg-secondary rounded-2xl border border-border/70 text-xs">
          <button
            type="button"
            onClick={() => setSelectedDay('today')}
            className={`flex-1 py-1.5 rounded-xl font-bold transition-all text-center flex items-center justify-center gap-1.5 ${
              selectedDay === 'today'
                ? 'bg-sky-500 text-black shadow-xs'
                : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <span>{t('common.today')}</span>
            <span className="text-2xs opacity-80 font-mono">({todayStr})</span>
          </button>
          <button
            type="button"
            onClick={() => setSelectedDay('yesterday')}
            className={`flex-1 py-1.5 rounded-xl font-bold transition-all text-center flex items-center justify-center gap-1.5 ${
              selectedDay === 'yesterday'
                ? 'bg-sky-500 text-black shadow-xs'
                : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <span>{t('meals.yesterday')}</span>
            <span className="text-2xs opacity-80 font-mono">({yesterdayStr})</span>
          </button>
        </div>

        {/* Target & Current Progress Display */}
        <div className="card p-4 bg-gradient-to-br from-bg-card to-sky-500/5 border border-sky-500/20 space-y-3">
          <div className="flex items-baseline justify-between">
            <span className="section-title text-2xs text-sky-800 dark:text-sky-400 block mb-0">
              {selectedDay === 'today' ? t('hydration.todayTarget') : t('hydration.yesterdayTarget')}
            </span>
            <span className="text-xs font-semibold text-text-muted">
              {currentDayType === 'training' ? t('hydration.trainingDay') : t('hydration.restDay')}
            </span>
          </div>

          <div className="flex items-baseline justify-between">
            <div className="flex items-baseline gap-1.5">
              <span className="text-3xl font-black text-text-primary font-sans">
                {formatWater(currentWaterMl)}
              </span>
              <span className="text-sm font-bold text-text-muted">
                / {formatWater(currentTargetMl)}
              </span>
            </div>
            <span className="text-xs font-bold text-sky-800 dark:text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded-full">
              {remainingMl === 0 ? t('hydration.targetHit') : t('hydration.remaining', { amount: formatWater(remainingMl) })}
            </span>
          </div>

          {/* Progress Bar */}
          <div className="space-y-1">
            <div className="h-3 w-full bg-bg-secondary rounded-full overflow-hidden p-0.5">
              <div
                className="h-full bg-gradient-to-r from-sky-400 to-sky-600 rounded-full transition-all duration-500"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="flex justify-between items-center text-2xs text-text-muted font-mono font-medium">
              <span>0 ml</span>
              <span>{t('hydration.saturated', { pct })}</span>
              <span>{formatWater(currentTargetMl)}</span>
            </div>
          </div>
        </div>

        {/* 1-Tap Quick Log Strip */}
        <div className="space-y-1.5">
          <span className="text-2xs uppercase font-bold text-text-muted tracking-wider block px-1">
            {t('hydration.quickLog')}
          </span>
          <div className="grid grid-cols-4 gap-2">
            {[250, 500, 750, 1000].map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => handleQuickAdd(amt)}
                className="py-2.5 min-h-[44px] px-2 rounded-xl bg-bg-secondary hover:bg-sky-500/10 hover:border-sky-500/30 border border-transparent font-bold text-text-primary transition-all active:scale-95 text-center group"
              >
                <span className="text-xs group-hover:text-sky-800 dark:group-hover:text-sky-400 block leading-tight">
                  +{amt}
                </span>
                <span className="text-2xs text-text-muted font-normal">ml</span>
              </button>
            ))}
          </div>
        </div>

        {/* Manual Amount Input */}
        <form onSubmit={handleManualAdd} className="flex gap-2">
          <input
            type="number"
            min="10"
            max="3000"
            step="10"
            placeholder={t('hydration.customPlaceholder')}
            aria-label={t('hydration.customPlaceholder')}
            value={manualLogAmount}
            onChange={(e) => setManualLogAmount(e.target.value)}
            className="flex-1 px-3 py-2 rounded-xl bg-bg-secondary border border-border text-xs text-text-primary focus:outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={!manualLogAmount}
            className="btn-secondary px-3 py-2 text-xs font-bold"
          >
            {t('hydration.addWater')}
          </button>
          <button
            type="button"
            onClick={handleReset}
            title={t('hydration.resetTitle')}
            className="p-2 rounded-xl border border-border text-text-muted hover:text-red-800 dark:hover:text-red-300 hover:border-red-500/30 transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </form>

        {/* Target Estimator Settings Accordion */}
        <div className="border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setShowConfig(!showConfig)}
            className="w-full flex items-center justify-between text-xs font-semibold text-text-secondary hover:text-text-primary py-1"
          >
            <div className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-accent" />
              <span>{t('hydration.estimator')}</span>
            </div>
            <span className="text-2xs text-accent-text font-medium">
              {showConfig ? t('hydration.hide') : t('hydration.customize')}
            </span>
          </button>

          {showConfig && (
            <div className="mt-3 p-3 rounded-xl bg-bg-secondary space-y-3 text-xs animate-fade-in">
              <label className="flex items-center justify-between min-h-[44px] cursor-pointer">
                <div>
                  <span className="font-semibold text-text-primary block">{t('hydration.hotEnv')}</span>
                  <span className="text-xs text-text-muted">{t('hydration.hotEnvHint')}</span>
                </div>
                <input
                  type="checkbox"
                  checked={isHotEnvironment}
                  onChange={(e) => setIsHotEnvironment(e.target.checked)}
                  aria-label={t('hydration.hotEnv')}
                  className="rounded border-border text-accent focus:ring-accent w-5 h-5 shrink-0"
                />
              </label>

              <label className="flex items-center justify-between min-h-[44px] cursor-pointer">
                <div>
                  <span className="font-semibold text-text-primary block">{t('hydration.manualTarget')}</span>
                  <span className="text-xs text-text-muted">{t('hydration.manualTargetHint')}</span>
                </div>
                <input
                  type="checkbox"
                  checked={isCustom}
                  onChange={(e) => setIsCustom(e.target.checked)}
                  aria-label={t('hydration.manualTarget')}
                  className="rounded border-border text-accent focus:ring-accent w-5 h-5 shrink-0"
                />
              </label>

              {isCustom && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-text-secondary block">
                    {t('hydration.dailyTargetMl')}
                  </label>
                  <input
                    aria-label={t('hydration.dailyTargetMl')}
                    type="number"
                    min="1000"
                    max="8000"
                    step="100"
                    value={customMl}
                    onChange={(e) => setCustomMl(e.target.value)}
                    placeholder="2700"
                    className="w-full px-3 py-1.5 rounded-lg bg-bg-card border border-border text-xs text-text-primary focus:outline-none focus:border-accent"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={handleSaveConfig}
                className="btn-primary w-full py-2 text-xs font-bold mt-1"
              >
                {t('hydration.savePrefs')}
              </button>
            </div>
          )}
        </div>

        {/* Log Batches */}
        {waterBatches.length > 0 && (
          <div className="border-t border-border pt-3 space-y-2">
            <span className="text-2xs uppercase font-bold text-text-muted tracking-wider block">
              {selectedDay === 'today' ? t('hydration.todayEntries') : t('hydration.yesterdayEntries')} ({waterBatches.length})
            </span>
            <div className="max-h-28 overflow-y-auto space-y-1 text-xs pr-1">
              {waterBatches.map((b) => {
                let timeStr = t('hydration.loggedWord');
                try {
                  timeStr = new Date(b.timestamp).toLocaleTimeString('en-US', {
                    hour: 'numeric',
                    minute: '2-digit',
                  });
                } catch {}
                return (
                  <div
                    key={b.id}
                    className="flex justify-between items-center py-1 px-2 rounded-lg bg-bg-secondary text-text-primary"
                  >
                    <span className="text-text-muted flex items-center gap-1 text-2xs">
                      <Clock className="w-3 h-3" />
                      {timeStr}
                    </span>
                    <span className="font-bold text-sky-800 dark:text-sky-400">+{b.amountMl} ml</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
    <ConfirmationModal
      isOpen={showResetConfirm}
      onClose={() => setShowResetConfirm(false)}
      onConfirm={handleConfirmReset}
      title={t('hydration.resetTitle2')}
      message={t(selectedDay === 'today' ? 'hydration.resetConfirmToday' : 'hydration.resetConfirmYesterday')}
      confirmText={t('hydration.resetTitle')}
      cancelText={t('common.cancel')}
      variant="danger"
      icon="alert"
    />
    </>
  );
}
