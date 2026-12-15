'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation, type StringKey } from '@/lib/i18n';
import { useStore } from '@/lib/store';
import { calculateRecommendedMacroGoals, normalizeCalorieDelta } from '@/lib/macros';
import { resolvePrimaryGoal, type DietPreference } from '@/lib/types';
import { resolveDietForSuggestions } from '@/lib/nutrition-coach';
import { validateBodyStats } from '@/lib/body-stats';
import { kgToLbs, lbsToKg } from '@/lib/units';

/**
 * Progressive prompt (simplified onboarding, track A).
 *
 * Activity / weight / height are no longer asked during onboarding —
 * they are asked HERE, as a dismissible card on the first Fuel visit,
 * because that is the first moment they matter (macro targets). Saving
 * writes the profile + trainingProfile activity level and recalculates
 * the macro goals from the real numbers, replacing the onboarding
 * estimates. Dismissing keeps the estimates and never blocks Fuel:
 * the card simply goes away and the flag is set.
 *
 * P3-P1 (Batch 15): diet is asked here too, before the first protein
 * suggestion can assume one. Until the user picks, the seeded
 * 'non_vegetarian' counts as unanswered and suggestions use the safe
 * pool (resolveDietForSuggestions) — skipping this card never makes
 * chicken the default suggestion. P3-R1: every label/error here goes
 * through i18n (en/hi) — no hardcoded English on this surface.
 */

const ACTIVITY_OPTIONS = [
  { id: 'sedentary', labelKey: 'fuelPrefs.activitySedentary' },
  { id: 'light', labelKey: 'fuelPrefs.activityLight' },
  { id: 'active', labelKey: 'fuelPrefs.activityActive' },
  { id: 'very_active', labelKey: 'fuelPrefs.activityVeryActive' },
] as const satisfies readonly { id: string; labelKey: StringKey }[];

const DIET_OPTIONS = [
  { id: 'vegetarian', labelKey: 'settings.dietVegetarian' },
  { id: 'eggitarian', labelKey: 'settings.dietEggetarian' },
  { id: 'non_vegetarian', labelKey: 'settings.dietNonVegetarian' },
  { id: 'vegan', labelKey: 'settings.dietVegan' },
] as const satisfies readonly { id: DietPreference; labelKey: StringKey }[];

interface FuelPrefsPromptProps {
  /** Called after save AND after dismiss — the caller hides the card. */
  onDone: () => void;
}

export default function FuelPrefsPrompt({ onDone }: FuelPrefsPromptProps) {
  const { t } = useTranslation();
  const profile = useStore((state) => state.profile);
  const setProfile = useStore((state) => state.setProfile);
  const trainingProfile = useStore((state) => state.trainingProfile);
  const setTrainingProfile = useStore((state) => state.setTrainingProfile);
  const setMacroGoals = useStore((state) => state.setMacroGoals);
  const updateBodyMetrics = useStore((state) => state.updateBodyMetrics);

  const unit = profile?.unit || 'kg';
  const [activity, setActivity] = useState<string>(trainingProfile?.activityLevel || 'light');
  // P3-P1: preselect only a diet the user actually answered; the
  // seeded default starts unselected so Save never silently
  // "confirms" a diet nobody chose.
  const [diet, setDiet] = useState<DietPreference | null>(() => {
    const resolved = resolveDietForSuggestions(profile);
    return resolved === 'unknown' ? null : resolved;
  });
  const [weight, setWeight] = useState<string>(() => {
    if (!profile) return '';
    const w = unit === 'lbs' ? profile.bodyweightLbs : profile.bodyweightKg;
    // Onboarding defaults (70 kg) are estimates, not answers — show them
    // as the starting value so the user corrects rather than types fresh.
    return w ? String(Math.round(w * 10) / 10) : '';
  });
  const [height, setHeight] = useState<string>(() => {
    if (!profile?.heightCm) return '';
    return unit === 'lbs'
      ? String(Math.round((profile.heightCm / 2.54) * 10) / 10)
      : String(profile.heightCm);
  });
  const [error, setError] = useState<string | null>(null);

  const handleSave = () => {
    setError(null);
    const w = parseFloat(weight);
    const h = parseFloat(height);
    const invalid = validateBodyStats(w, h, unit);
    if (invalid === 'weight') {
      setError(t(unit === 'lbs' ? 'fuelPrefs.weightRangeLbs' : 'fuelPrefs.weightRangeKg'));
      return;
    }
    if (invalid === 'height') {
      setError(t(unit === 'lbs' ? 'fuelPrefs.heightRangeIn' : 'fuelPrefs.heightRangeCm'));
      return;
    }
    if (!profile) {
      onDone();
      return;
    }
    const weightKg = unit === 'lbs' ? Math.round(lbsToKg(w) * 10) / 10 : Math.round(w * 10) / 10;
    const weightLbs = unit === 'lbs' ? Math.round(w * 10) / 10 : Math.round(kgToLbs(w) * 10) / 10;
    const heightCm = Math.round(unit === 'lbs' ? h * 2.54 : h);

    // Task 1.1: values typed here are the user's real stats — record
    // the provenance so targets may derive from them from now on.
    // P3-P1: a picked diet is recorded as the user's answer; no pick
    // leaves the seeded default unanswered (safe pool keeps applying).
    setProfile({
      ...profile,
      bodyweightKg: weightKg,
      bodyweightLbs: weightLbs,
      heightCm,
      bodyweightSource: 'user',
      heightSource: 'user',
      ...(diet ? { dietPreference: diet, dietPreferenceSource: 'user' as const } : {}),
    });
    setTrainingProfile({ activityLevel: activity as 'sedentary' | 'light' | 'active' | 'very_active' });
    updateBodyMetrics(weightKg, heightCm);

    // Recalculate macro goals from the real numbers (same shape as the
    // goals modal's save path), replacing the onboarding estimates.
    const primaryGoal = resolvePrimaryGoal(profile.goals);
    const rec = calculateRecommendedMacroGoals(
      weightKg,
      primaryGoal,
      profile.gender || 'male',
      heightCm,
      profile.age,
      activity as 'sedentary' | 'light' | 'active' | 'very_active',
      // P3-P3: the diet picked in this very prompt caps the protein
      // target it writes; no pick = unanswered = uncapped.
      diet ?? resolveDietForSuggestions(profile)
    );
    setMacroGoals({ ...rec, calorieDelta: normalizeCalorieDelta(rec.calories - (rec.maintenanceCalories as number)) }, 'recommended');
    onDone();
  };

  return (
    <section className="card p-4 bg-bg-card border border-border/80 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-text-primary">{t('fuelPrefs.title')}</p>
          <p className="text-xs text-text-muted leading-relaxed mt-0.5">{t('fuelPrefs.hint')}</p>
        </div>
        <button
          type="button"
          onClick={onDone}
          aria-label={t('common.close')}
          className="tap-44 p-1 min-h-[28px] min-w-[28px] inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {error && (
        <p className="text-xs text-accent-text">{error}</p>
      )}

      <div className="space-y-2">
        <span className="text-xs font-semibold text-text-secondary font-sans">{t('fuelPrefs.activity')}</span>
        <div className="flex flex-wrap gap-2">
          {ACTIVITY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setActivity(opt.id)}
              className={`px-3 py-2 rounded-full text-xs font-bold transition-all min-h-[44px] cursor-pointer border ${
                activity === opt.id
                  ? 'bg-accent border-accent text-accent-on'
                  : 'bg-bg-card border-border text-text-primary'
              }`}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <span className="text-xs font-semibold text-text-secondary font-sans block">
          {t('settings.dietPreference')}
        </span>
        <span className="text-xs text-text-muted block">{t('fuelPrefs.dietHint')}</span>
        <div className="grid grid-cols-2 gap-2">
          {DIET_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={diet === opt.id}
              onClick={() => setDiet(opt.id)}
              className={`px-3 py-2 rounded-full text-xs font-bold transition-all min-h-[44px] cursor-pointer border ${
                diet === opt.id
                  ? 'bg-accent border-accent text-accent-on'
                  : 'bg-bg-card border-border text-text-primary'
              }`}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label htmlFor="fuel-prefs-weight" className="text-xs font-semibold text-text-secondary font-sans">
            {t('fuelPrefs.weight', { unit })}
          </label>
          <input
            id="fuel-prefs-weight"
            type="number"
            step="0.1"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-bg-secondary border border-border focus:border-accent text-sm text-text-primary outline-none transition-colors"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="fuel-prefs-height" className="text-xs font-semibold text-text-secondary font-sans">
            {t('fuelPrefs.height', { unit: unit === 'lbs' ? 'in' : 'cm' })}
          </label>
          <input
            id="fuel-prefs-height"
            type="number"
            step="0.1"
            value={height}
            onChange={(e) => setHeight(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-bg-secondary border border-border focus:border-accent text-sm text-text-primary outline-none transition-colors"
          />
        </div>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleSave}
          className="flex-1 py-3 min-h-[44px] px-4 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim active:scale-[0.99] text-accent-on font-semibold text-sm transition-all cursor-pointer text-center"
        >
          {t('common.save')}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="flex-1 py-3 min-h-[44px] px-4 rounded-xl bg-bg-card hover:bg-bg-primary/60 active:scale-[0.99] text-text-primary border border-text-primary/20 font-semibold text-sm transition-all cursor-pointer text-center"
        >
          {t('fuelPrefs.skip')}
        </button>
      </div>
    </section>
  );
}
