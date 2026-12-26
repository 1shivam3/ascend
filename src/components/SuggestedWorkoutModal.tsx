"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import {
  X,
  Sparkles,
  Play,
  BookmarkPlus,
  Plus,
  Trash2,
  Dumbbell,
  Zap,
  Flame,
  Shield,
  Layers,
  Check,
  Search,
  ChevronRight,
  Sliders,
  Settings,
  Repeat,
  Target,
  Box,
  Crown,
  Activity,
  Calendar,
} from 'lucide-react';
import { getExerciseList, getExerciseEquipment, isBodyweightExercise } from '@/lib/strength-standards';
import { PlannedExercise, PlannedWorkout, useStore } from '@/lib/store';
import { generateSplitWeeklySchedule } from '@/lib/workout-schedule';
import {
  prepareGeneratedPlans,
  getInjuryBannedFamilies,
  getInjuryBannedJoints,
  getMovementFamily,
  isExerciseJointBanned,
  type GeneratedPlanContext,
} from '@/lib/workout-engine';
import { EquipmentType, dayPlanRef } from '@/lib/types';
import { useToast } from '@/components/ui/Toast';
import { useTranslation } from '@/lib/i18n';
import type { StringKey } from '@/lib/i18n/en';

export type BodyPartOption =
  | 'chest'
  | 'back'
  | 'legs'
  | 'shoulders'
  | 'arms'
  | 'core'
  | 'push'
  | 'pull'
  | 'full_body';

export type IntensityOption = 'low' | 'medium' | 'high';

interface SuggestedWorkoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  userUnit: 'kg' | 'lbs';
  defaultIntensity?: IntensityOption;
  onStartWorkout: (workoutName: string, exercises: PlannedExercise[]) => void;
  onSavePlan: (plan: Omit<PlannedWorkout, 'id' | 'createdAt'>) => void;
}

export const BODY_PARTS: { id: BodyPartOption; labelKey: StringKey; icon: React.ComponentType<{ className?: string }>; descKey: StringKey }[] = [
  { id: 'chest',      labelKey: 'sg.bp.chest',      icon: Target,   descKey: 'sg.bp.chestDesc' },
  { id: 'back',       labelKey: 'sg.bp.back',       icon: Layers,   descKey: 'sg.bp.backDesc' },
  { id: 'shoulders',  labelKey: 'sg.bp.shoulders',  icon: Shield,   descKey: 'sg.bp.shouldersDesc' },
  { id: 'arms',       labelKey: 'sg.bp.arms',       icon: Dumbbell, descKey: 'sg.bp.armsDesc' },
  { id: 'legs',       labelKey: 'sg.bp.legs',       icon: Activity, descKey: 'sg.bp.legsDesc' },
  { id: 'core',       labelKey: 'sg.bp.core',       icon: Box,      descKey: 'sg.bp.coreDesc' },
  { id: 'push',       labelKey: 'sg.bp.push',       icon: Flame,    descKey: 'sg.bp.pushDesc' },
  { id: 'pull',       labelKey: 'sg.bp.pull',       icon: Zap,      descKey: 'sg.bp.pullDesc' },
  { id: 'full_body',  labelKey: 'sg.bp.full',       icon: Crown,    descKey: 'sg.bp.fullDesc' },
];

interface SplitPreset {
  id: string;
  name: string;
  description: string;
  days: { name: string; bodyParts: BodyPartOption[] }[];
}

const SPLIT_PRESETS: SplitPreset[] = [
  {
    id: 'ppl',
    name: 'Push / Pull / Legs (PPL)',
    description: '3-day or 6-day split grouping push, pull, and leg movements.',
    days: [
      { name: 'Push Day (Chest & Triceps)', bodyParts: ['push'] },
      { name: 'Pull Day (Back & Biceps)', bodyParts: ['pull'] },
      { name: 'Leg Day (Quads & Posterior)', bodyParts: ['legs', 'core'] },
    ],
  },
  {
    id: 'upper_lower',
    name: 'Upper / Lower',
    description: 'High-frequency 4-day split alternating upper body and lower body.',
    days: [
      { name: 'Upper A (Bench & Row)', bodyParts: ['chest', 'back', 'shoulders'] },
      { name: 'Lower A (Squat & Quads)', bodyParts: ['legs', 'core'] },
      { name: 'Upper B (Incline & OHP)', bodyParts: ['shoulders', 'chest', 'back'] },
      { name: 'Lower B (Deadlift & Posterior)', bodyParts: ['legs', 'core'] },
    ],
  },
  {
    id: 'arnold',
    name: 'Arnold Split',
    description: 'Agonist & antagonist pairing for balanced upper body and arm development.',
    days: [
      { name: 'Chest & Back', bodyParts: ['chest', 'back'] },
      { name: 'Shoulders & Arms', bodyParts: ['shoulders', 'arms'] },
      { name: 'Legs & Abs', bodyParts: ['legs', 'core'] },
    ],
  },
  {
    id: 'bro_split',
    name: 'Targeted Bodypart Split',
    description: 'Focused 5-day split targeting one primary muscle group per session.',
    days: [
      { name: 'Chest Day', bodyParts: ['chest'] },
      { name: 'Back Day', bodyParts: ['back'] },
      { name: 'Shoulders Day', bodyParts: ['shoulders'] },
      { name: 'Arms Day', bodyParts: ['arms'] },
      { name: 'Legs Day', bodyParts: ['legs'] },
    ],
  },
  {
    id: 'full_body',
    name: 'Full Body Compound',
    description: '3 days a week full body strength progression for maximum efficiency.',
    days: [
      { name: 'Full Body A', bodyParts: ['full_body'] },
      { name: 'Full Body B', bodyParts: ['full_body'] },
    ],
  },
];

export const INTENSITIES: { id: IntensityOption; labelKey: StringKey; tagKey: StringKey; description: string; badgeColor: string }[] = [
  {
    id: 'low',
    labelKey: 'sg.int.low',
    tagKey: 'sg.int.lowTag',
    description: '4 exercises • 2–3 sets • 12–15 reps • Focus on technique',
    badgeColor: 'text-sky-800 dark:text-sky-400 bg-sky-500/10 border-sky-500/30',
  },
  {
    id: 'medium',
    labelKey: 'sg.int.medium',
    tagKey: 'sg.int.mediumTag',
    description: '5 exercises • 3–4 sets • 8–10 reps • Weights rise gradually as you get stronger',
    badgeColor: 'text-amber-800 dark:text-amber-400 bg-amber-500/10 border-amber-500/30',
  },
  {
    id: 'high',
    labelKey: 'sg.int.high',
    tagKey: 'sg.int.highTag',
    description: '5 exercises • 4–5 sets • 4–6 reps (compounds) • Peak neural drive',
    badgeColor: 'text-accent bg-accent/10 border-accent/30',
  },
];

// Exercise pool mapped per body part
const BODY_PART_POOLS: Record<BodyPartOption, { compound: string[]; isolation: string[] }> = {
  chest: {
    compound: ['Bench Press', 'Incline Bench', 'Dips', 'Incline Dumbbell Press', 'Dumbbell Press'],
    isolation: ['Chest Fly', 'Dumbbell Fly', 'Cable Crossover', 'Push-ups'],
  },
  back: {
    compound: ['Deadlift', 'Barbell Row', 'Pull-ups', 'Lat Pulldown', 'T-Bar Row'],
    isolation: ['Face Pull', 'Cable Row', 'Dumbbell Row', 'Straight Arm Pulldown'],
  },
  legs: {
    compound: ['Squat', 'Front Squat', 'Romanian Deadlift', 'Leg Press'],
    isolation: ['Leg Extension', 'Hamstring Curl', 'Calf Raise', 'Bulgarian Split Squat', 'Dumbbell Lunge'],
  },
  shoulders: {
    compound: ['Overhead Press', 'Arnold Press', 'Dumbbell Shoulder Press', 'Push Press'],
    isolation: ['Dumbbell Lateral Raise', 'Cable Lateral Raise', 'Face Pull', 'Rear Delt Fly'],
  },
  arms: {
    compound: ['Close Grip Bench', 'Dips', 'Chin-ups'],
    isolation: ['Dumbbell Curl', 'Tricep Pushdown', 'Hammer Curl', 'Skull Crushers', 'Preacher Curl', 'Overhead Tricep Extension'],
  },
  core: {
    compound: ['Front Squat', 'Deadlift'],
    isolation: ['Hanging Leg Raise', 'Plank', 'Cable Crunch', 'Ab Wheel Rollout', 'Russian Twist'],
  },
  push: {
    compound: ['Bench Press', 'Overhead Press', 'Incline Bench', 'Dips'],
    isolation: ['Chest Fly', 'Dumbbell Lateral Raise', 'Tricep Pushdown'],
  },
  pull: {
    compound: ['Deadlift', 'Barbell Row', 'Pull-ups', 'Lat Pulldown'],
    isolation: ['Face Pull', 'Dumbbell Curl', 'Hammer Curl', 'Cable Row'],
  },
  full_body: {
    compound: ['Squat', 'Bench Press', 'Deadlift', 'Overhead Press', 'Barbell Row', 'Pull-ups'],
    isolation: ['Dumbbell Lateral Raise', 'Dumbbell Curl', 'Tricep Pushdown', 'Calf Raise'],
  },
};

const ALL_COMPOUND_NAMES = new Set<string>();
Object.values(BODY_PART_POOLS).forEach((p) => p.compound.forEach((c) => ALL_COMPOUND_NAMES.add(c)));

export function generateExercisesFromSelection(
  bodyParts: BodyPartOption[],
  intensity: IntensityOption = 'medium',
  userUnit: 'kg' | 'lbs' = 'kg'
): PlannedExercise[] {
  const isHigh = intensity === 'high';
  const isLow = intensity === 'low';

  // Strict target count: 4 for low (deload), exactly 5 for medium & high
  const maxTotal = isLow ? 4 : 5;
  const validParts = bodyParts.length > 0 ? bodyParts : (['full_body'] as BodyPartOption[]);

  const selectedExercises: string[] = [];
  const added = new Set<string>();

  const addEx = (name: string) => {
    if (!added.has(name) && selectedExercises.length < maxTotal) {
      selectedExercises.push(name);
      added.add(name);
      return true;
    }
    return false;
  };

  // Specific handling for pure 'push' routine
  if (validParts.length === 1 && validParts[0] === 'push') {
    // 1. Primary chest compound
    addEx('Bench Press');
    // 2. Primary shoulder compound
    addEx('Overhead Press');
    // 3. Secondary chest (incline)
    addEx('Incline Bench');
    // 4. Chest isolation
    addEx('Chest Fly');
    // 5. Lateral raise or triceps
    addEx('Dumbbell Lateral Raise');
    if (selectedExercises.length < maxTotal) {
      addEx('Tricep Pushdown');
    }
  } else if (validParts.length === 1 && validParts[0] === 'pull') {
    // 1. Primary back compound
    addEx('Barbell Row');
    // 2. Primary vertical pull
    addEx('Lat Pulldown');
    // 3. Heavy hinge / deadlift
    addEx('Deadlift');
    // 4. Rear delt / posture
    addEx('Face Pull');
    // 5. Bicep isolation
    addEx('Dumbbell Curl');
  } else {
    // Generic multi-body part allocation
    const hasArms = validParts.includes('arms');

    // Step 1: Ensure primary compound for each non-arm body part first
    for (const bp of validParts) {
      if (bp === 'arms') continue;
      const pool = BODY_PART_POOLS[bp] || BODY_PART_POOLS.chest;
      for (const c of pool.compound) {
        if (addEx(c)) break;
      }
    }

    // Step 2: If arms is explicitly selected (and not push), guarantee tricep & bicep
    if (hasArms && !validParts.includes('push')) {
      const biceps = ['Dumbbell Curl', 'Hammer Curl', 'Preacher Curl'];
      for (const b of biceps) {
        if (addEx(b)) break;
      }
      const triceps = ['Tricep Pushdown', 'Skull Crushers', 'Dips'];
      for (const t of triceps) {
        if (addEx(t)) break;
      }
    }

    // Step 3: Add second compound or primary accessory for each body part
    for (const bp of validParts) {
      if (selectedExercises.length >= maxTotal) break;
      const pool = BODY_PART_POOLS[bp] || BODY_PART_POOLS.chest;
      for (const c of pool.compound) {
        if (addEx(c)) break;
      }
      for (const iso of pool.isolation) {
        if (addEx(iso)) break;
      }
    }

    // Step 4: Fill remaining slots if still below maxTotal
    if (selectedExercises.length < maxTotal) {
      for (const bp of validParts) {
        const pool = BODY_PART_POOLS[bp] || BODY_PART_POOLS.chest;
        for (const iso of pool.isolation) {
          addEx(iso);
          if (selectedExercises.length >= maxTotal) break;
        }
        if (selectedExercises.length >= maxTotal) break;
      }
    }
  }

  // Sort exercises: heavy primary compounds first, then accessories & isolations
  const priorityLifts = ['Squat', 'Bench Press', 'Deadlift', 'Overhead Press', 'Barbell Row', 'Incline Bench', 'Pull-ups', 'Front Squat', 'Romanian Deadlift'];
  selectedExercises.sort((a, b) => {
    const aPri = priorityLifts.indexOf(a);
    const bPri = priorityLifts.indexOf(b);
    if (aPri !== -1 && bPri !== -1) return aPri - bPri;
    if (aPri !== -1) return -1;
    if (bPri !== -1) return 1;

    const aComp = ALL_COMPOUND_NAMES.has(a);
    const bComp = ALL_COMPOUND_NAMES.has(b);
    if (aComp && !bComp) return -1;
    if (!aComp && bComp) return 1;
    return 0;
  });

  return selectedExercises.map((name) => {
    const isCompound = ALL_COMPOUND_NAMES.has(name);
    // Calibrated sets & reps:
    // High (Maximum Strength): compounds 4-5 sets x 3-5 reps; accessories 3-4 sets x 6 reps
    // Medium (Hypertrophy): compounds 3-4 sets x 8 reps; accessories 3 sets x 10 reps
    // Low (Deload/Endurance): 2-3 sets x 12 reps
    const targetSets = isHigh ? (isCompound ? 5 : 4) : isLow ? 2 : (isCompound ? 4 : 3);
    const targetReps = isHigh ? (isCompound ? 4 : 6) : isLow ? 12 : (isCompound ? 8 : 10);

    return {
      name,
      targetSets,
      targetReps,
      // P0-1 (UI/UX audit 2026-11-06): never stamp a placeholder 0 on a
      // loaded exercise — it flowed into every set as a fabricated
      // "0 kg" start. Unset means the active workout pre-fills from
      // history or asks. Bodyweight work keeps 0 (= no added load).
      targetWeight: isBodyweightExercise(name) ? 0 : undefined,
      targetUnit: userUnit,
      notes: '',
    };
  });
}

/**
 * F4-3: names in a list that clash with the user's DECLARED limitations
 * — the same detection the hand-built plan editor warns with
 * (SIM-P1-02): a banned movement family, or an exercise flagging a
 * limited joint (full joint set — warning is informational, so unlike
 * plan adaptation it does not exempt lower_back).
 */
export function findLimitationClashes(
  exercises: PlannedExercise[],
  limitations: string[] = []
): string[] {
  if (!limitations || limitations.length === 0) return [];
  const bannedFamilies = getInjuryBannedFamilies(limitations);
  const bannedJoints = getInjuryBannedJoints(limitations);
  if (bannedFamilies.size === 0 && bannedJoints.size === 0) return [];
  return exercises
    .map((e) => e.name.trim())
    .filter(
      (n) =>
        n &&
        (bannedFamilies.has(getMovementFamily(n)) || isExerciseJointBanned(n, bannedJoints))
    );
}

/**
 * F4-3 (Phase 4, safety): the modal's body-part generator used to hand
 * back its raw pool picks — it never passed through the adaptation
 * pipeline the split-schedule path uses, so declared limitations were
 * ignored and a Knee + Low-back user was prescribed barbell Squat with
 * no warning. Generated exercises now pass through
 * prepareGeneratedPlans with the same context as
 * handleApplySplitSchedule ("one helper, every door"): clashing
 * movements are swapped or dropped by the machinery itself.
 * `limitationAdjusted` reports whether the RAW picks clashed with the
 * declared limitations, so the modal can say what it did instead of
 * silently presenting a shortened list.
 */
export function generateAdaptedExercisesFromSelection(
  bodyParts: BodyPartOption[],
  intensity: IntensityOption,
  userUnit: 'kg' | 'lbs',
  ctx: Omit<GeneratedPlanContext, 'unit'>
): { exercises: PlannedExercise[]; limitationAdjusted: boolean } {
  const raw = generateExercisesFromSelection(bodyParts, intensity, userUnit);
  const limitationAdjusted = findLimitationClashes(raw, ctx.limitations || []).length > 0;
  const plan: PlannedWorkout = {
    id: 'sg-modal-generated',
    name: 'Suggested workout',
    createdAt: new Date().toISOString(),
    exercises: raw,
  };
  const [adapted] = prepareGeneratedPlans([plan], { ...ctx, unit: userUnit });
  return { exercises: adapted?.exercises || raw, limitationAdjusted };
}

export default function SuggestedWorkoutModal({
  isOpen,
  onClose,
  userUnit,
  defaultIntensity = 'medium',
  onStartWorkout,
  onSavePlan,
}: SuggestedWorkoutModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const { t } = useTranslation();
  const toast = useToast();
  const setPlannedWorkouts = useStore((state) => state.setPlannedWorkouts);
  const plannedWorkouts = useStore((state) => state.plannedWorkouts);
  const weeklySchedule = useStore((state) => state.weeklySchedule);
  const setWeeklySchedule = useStore((state) => state.setWeeklySchedule);
  const trainingProfile = useStore((state) => state.trainingProfile);
  const setTrainingProfile = useStore((state) => state.setTrainingProfile);
  const profile = useStore((state) => state.profile);

  const todayDayName = useMemo(() => {
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
    return days[new Date().getDay()];
  }, []);

  const todaySchedule = useMemo(() => {
    return weeklySchedule ? weeklySchedule[todayDayName] : null;
  }, [weeklySchedule, todayDayName]);

  // §18: today's assignment via the one read (dayPlanRef).
  const todayRef = useMemo(() => dayPlanRef(todaySchedule), [todaySchedule]);

  const todayRoutineName = useMemo(() => {
    if (!todaySchedule) return '';
    if (todayRef.kind === 'rest') return t('sg.restRecovery');
    if (todaySchedule.customTitle) return todaySchedule.customTitle;
    const plan = todayRef.kind === 'plan'
      ? plannedWorkouts.find((p) => p.id === todayRef.planId)
      : undefined;
    return plan?.name || (todayRef.kind === 'plan' ? todayRef.planId : '') || t('sg.scheduledRoutine');
  }, [todaySchedule, todayRef, plannedWorkouts, t]);

  // Mode: 'bodyparts' | 'split'
  const [activeTab, setActiveTab] = useState<'bodyparts' | 'split'>('bodyparts');

  // Multi-select body parts
  const [selectedBodyParts, setSelectedBodyParts] = useState<BodyPartOption[]>(['chest', 'arms']);
  const [selectedIntensity, setSelectedIntensity] = useState<IntensityOption>(defaultIntensity);

  // Sync intensity with user's primary goal when opened
  useEffect(() => {
    if (isOpen) {
      setSelectedIntensity(defaultIntensity);
    }
  }, [isOpen, defaultIntensity]);

  // Auto-align with today's scheduled split routine when opened
  useEffect(() => {
    if (isOpen && todaySchedule && todayRef.kind !== 'rest') {
      const lowerName = todayRoutineName.toLowerCase();
      const validBodyParts: BodyPartOption[] = ['chest', 'back', 'legs', 'shoulders', 'arms', 'core', 'push', 'pull'];
      const matchedParts = (todaySchedule.bodyParts || [])
        .map((bp) => bp.toLowerCase() as BodyPartOption)
        .filter((bp) => validBodyParts.includes(bp));

      if (matchedParts.length > 0) {
        setSelectedBodyParts(matchedParts);
      } else if (lowerName.includes('push')) {
        setSelectedBodyParts(['push']);
      } else if (lowerName.includes('pull')) {
        setSelectedBodyParts(['pull']);
      } else if (lowerName.includes('leg')) {
        setSelectedBodyParts(['legs']);
      } else if (lowerName.includes('upper')) {
        setSelectedBodyParts(['chest', 'back', 'shoulders']);
      } else if (lowerName.includes('lower')) {
        setSelectedBodyParts(['legs', 'core']);
      }
    }
  }, [isOpen, todaySchedule, todayRef, todayRoutineName]);

  // Split selection state
  const [selectedSplitId, setSelectedSplitId] = useState<string>('ppl');
  const [selectedSplitDayIdx, setSelectedSplitDayIdx] = useState<number>(0);

  // Plan editor state
  const [planTitle, setPlanTitle] = useState('');
  const [exercises, setExercises] = useState<PlannedExercise[]>([]);
  // F4-3: true when the last generation's raw picks clashed with the
  // declared limitations and the pipeline swapped/dropped them.
  const [limitationAdjusted, setLimitationAdjusted] = useState(false);

  // Search & quick add exercise
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddDrawer, setShowAddDrawer] = useState(false);

  const allAvailableExercises = useMemo(() => getExerciseList(), []);

  // Filtered exercises for add drawer
  const filteredAvailableExercises = useMemo(() => {
    let list = allAvailableExercises;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((e) => e.toLowerCase().includes(q));
    }
    return list.slice(0, 15);
  }, [allAvailableExercises, searchQuery]);

  // Toggle body part selection
  const handleToggleBodyPart = (id: BodyPartOption) => {
    setSelectedBodyParts((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev; // Keep at least one
        return prev.filter((p) => p !== id);
      } else {
        return [...prev, id];
      }
    });
  };

  // F4-3: declared limitations / exclusions / equipment the generator
  // must respect, as primitives so the regeneration effect re-runs when
  // they change (same context handleApplySplitSchedule passes to the
  // pipeline — one helper, every door).
  const declaredLimitations = trainingProfile?.injuriesOrLimitations || [];
  const declaredExclusions = trainingProfile?.dislikedExercises || [];
  const limitationsKey = declaredLimitations.join('|');
  const exclusionsKey = declaredExclusions.join('|');
  const generationCtx: Omit<GeneratedPlanContext, 'unit'> = {
    bodyweightKg: profile?.bodyweightKg,
    experience: profile?.userMode,
    ageYears: profile?.age,
    equipment: trainingProfile?.equipment || 'full_gym',
    exclusions: declaredExclusions,
    limitations: declaredLimitations,
  };

  // Re-generate routine on changes
  useEffect(() => {
    if (!isOpen) return;

    if (activeTab === 'bodyparts') {
      const names = selectedBodyParts.map((bp) => { const f = BODY_PARTS.find((b) => b.id === bp); return f ? t(f.labelKey) : bp; }).join(' + ');
      setPlanTitle(`${names} (${t(INTENSITIES.find((i) => i.id === selectedIntensity)?.labelKey ?? 'sg.int.medium')})`);
      const generated = generateAdaptedExercisesFromSelection(selectedBodyParts, selectedIntensity, userUnit, generationCtx);
      setExercises(generated.exercises);
      setLimitationAdjusted(generated.limitationAdjusted);
    } else {
      // Split mode
      const split = SPLIT_PRESETS.find((s) => s.id === selectedSplitId);
      const day = split?.days[selectedSplitDayIdx] || split?.days[0];
      if (day) {
        setPlanTitle(day.name);
        const generated = generateAdaptedExercisesFromSelection(day.bodyParts, selectedIntensity, userUnit, generationCtx);
        setExercises(generated.exercises);
        setLimitationAdjusted(generated.limitationAdjusted);
      }
    }
    // generationCtx is rebuilt per render; its primitive inputs are
    // the deps that matter (userUnit covers ctx.unit).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeTab, selectedBodyParts, selectedIntensity, selectedSplitId, selectedSplitDayIdx, userUnit, t, limitationsKey, exclusionsKey, trainingProfile?.equipment, profile?.bodyweightKg, profile?.userMode, profile?.age]);

  if (!isOpen) return null;

  const handleUpdateExercise = (index: number, field: keyof PlannedExercise, value: any) => {
    setExercises((prev) =>
      prev.map((ex, i) => (i === index ? { ...ex, [field]: value } : ex))
    );
  };

  const handleRemoveExercise = (index: number) => {
    if (exercises.length <= 1) {
      toast.error(t('sg.toastMinOne'));
      return;
    }
    setExercises((prev) => prev.filter((_, i) => i !== index));
  };

  const handleQuickAddExercise = (exerciseName: string) => {
    if (exercises.some((e) => e.name.toLowerCase() === exerciseName.toLowerCase())) {
      toast.info(t('sg.toastAlreadyIn', { name: exerciseName }));
      return;
    }
    setExercises((prev) => [
      ...prev,
      {
        name: exerciseName,
        targetSets: 3,
        targetReps: 10,
        targetUnit: userUnit,
        notes: '',
      },
    ]);
    setShowAddDrawer(false);
    toast.success(t('sg.toastAdded', { name: exerciseName }));
  };

  const handleStartNow = () => {
    const valid = exercises.filter((e) => e.name.trim());
    if (valid.length === 0) {
      toast.error(t('sg.toastNamed'));
      return;
    }
    onStartWorkout(planTitle || t('sg.fallbackWorkout'), valid);
    onClose();
  };

  const handleSaveToPlans = () => {
    const valid = exercises.filter((e) => e.name.trim());
    if (valid.length === 0) {
      toast.error(t('sg.toastNamed'));
      return;
    }
    onSavePlan({
      name: planTitle || t('sg.fallbackRoutine'),
      exercises: valid,
    });
    onClose();
  };

  const handleApplySplitSchedule = () => {
    const result = generateSplitWeeklySchedule(selectedSplitId, userUnit);
    // Generated plans pass through the SAME pipeline as onboarding:
    // athlete-scaled loads + equipment/exclusion/injury adaptation.
    // Installing raw templates here used to hand beginners unscaled
    // loads and exercises their equipment/exclusions forbade.
    result.plans = prepareGeneratedPlans(result.plans, {
      unit: userUnit,
      bodyweightKg: profile?.bodyweightKg,
      experience: profile?.userMode,
      ageYears: profile?.age,
      equipment: trainingProfile?.equipment || 'full_gym',
      exclusions: trainingProfile?.dislikedExercises || [],
      limitations: trainingProfile?.injuriesOrLimitations || [],
    });
    const existing = useStore.getState().plannedWorkouts || [];
    const nonSplit = existing.filter((p) => !result.plans.some((rp) => rp.id === p.id));
    setPlannedWorkouts([...result.plans, ...nonSplit]);
    setWeeklySchedule(result.schedule);
    if (trainingProfile) {
      setTrainingProfile({
        ...trainingProfile,
        preferredSplit: (selectedSplitId === 'ppl' ? 'push_pull_legs' : (selectedSplitId as any)),
        daysPerWeek: result.daysPerWeek,
      });
    }
    toast.success(t('sg.toastGenerated', { days: result.daysPerWeek, split: result.splitName }), t('sg.toastGeneratedT'));
    onClose();
  };

  const currentSplit = SPLIT_PRESETS.find((s) => s.id === selectedSplitId) || SPLIT_PRESETS[0];

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-xl w-full max-h-[90vh] overflow-hidden p-0 bg-bg-card border border-border flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-border flex items-center justify-between bg-bg-elevated/70">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent/20 text-accent flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-text-primary leading-tight font-sans">
                {t('sg.title')}
              </h2>
              <p className="text-xs text-text-secondary">
                {t('sg.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
            aria-label={t('suggested.closeGenerator')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher: Multi Body Parts vs Split */}
        <div className="px-4 pt-3 flex gap-2 border-b border-border bg-bg-secondary/40 font-mono text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('bodyparts')}
            className={`pb-2.5 px-3 font-bold border-b-2 transition-all flex items-center gap-1.5 ${
              activeTab === 'bodyparts'
                ? 'border-accent text-accent'
                : 'border-transparent text-text-muted hover:text-text-primary'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{t('sg.tabParts')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('split')}
            className={`pb-2.5 px-3 font-bold border-b-2 transition-all flex items-center gap-1.5 ${
              activeTab === 'split'
                ? 'border-accent text-accent'
                : 'border-transparent text-text-muted hover:text-text-primary'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>{t('sg.tabSplit')}</span>
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* Today's Scheduled Routine Banner (from user's weekly routine) */}
          {todaySchedule && todayRef.kind !== 'rest' ? (
            <div className="p-3.5 rounded-2xl bg-gradient-to-r from-accent/15 via-bg-card to-accent/5 border border-accent/40 flex items-center justify-between gap-3 shadow-sm">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-accent/20 text-accent flex items-center justify-center shrink-0">
                  <Calendar className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-2xs font-mono font-bold text-accent-text uppercase tracking-wider block">
                    {t('sg.todayRoutine')}
                  </span>
                  <h3 className="text-xs sm:text-sm font-bold text-text-primary">
                    {todayRoutineName}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const matchedPlan = todayRef.kind === 'plan'
                    ? plannedWorkouts.find((p) => p.id === todayRef.planId)
                    : undefined;
                  if (matchedPlan && matchedPlan.exercises.length > 0) {
                    onStartWorkout(matchedPlan.name, matchedPlan.exercises);
                    onClose();
                  } else {
                    onStartWorkout(planTitle, exercises);
                    onClose();
                  }
                }}
                className="btn-primary py-1.5 px-3 text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0 shadow-sm"
              >
                <Play className="w-3.5 h-3.5 fill-stone-950 stroke-stone-950" />
                <span>{t('sg.startRoutine')}</span>
              </button>
            </div>
          ) : todaySchedule && todayRef.kind === 'rest' ? (
            <div className="p-3 rounded-xl bg-bg-secondary/60 border border-border/80 flex items-center gap-2.5 text-xs text-text-muted">
              <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" />
              <span>{t('sg.restBanner')}</span>
            </div>
          ) : null}

          {/* ── MODE 1: MULTI-BODY PART SELECTION ── */}
          {activeTab === 'bodyparts' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-label font-bold text-text-muted">
                  {t('sg.trainToday')}
                </span>
                <span className="text-xs text-accent-text font-bold font-mono">
                  {t('sg.selected', { count: selectedBodyParts.length })}
                </span>
              </div>

              {/* 1-Tap Quick Presets */}
              <div className="flex flex-wrap gap-1.5 pb-1">
                {([
                  { labelKey: 'sg.bp.push', parts: ['push'] as BodyPartOption[] },
                  { labelKey: 'sg.bp.pull', parts: ['pull'] as BodyPartOption[] },
                  { labelKey: 'sg.bp.legs', parts: ['legs'] as BodyPartOption[] },
                  { labelKey: 'sg.presetUpper', parts: ['chest', 'back', 'shoulders'] as BodyPartOption[] },
                  { labelKey: 'sg.bp.full', parts: ['full_body'] as BodyPartOption[] },
                ] as { labelKey: StringKey; parts: BodyPartOption[] }[]).map((preset) => (
                  <button
                    key={preset.labelKey}
                    type="button"
                    onClick={() => setSelectedBodyParts(preset.parts)}
                    className="px-2.5 py-1 rounded-lg bg-bg-secondary hover:bg-accent/15 hover:text-accent-text border border-border/80 text-text-secondary text-xs font-semibold active:scale-95 transition-all min-h-[44px] cursor-pointer"
                  >
                    {t(preset.labelKey)}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {BODY_PARTS.map((bp) => {
                  const isSelected = selectedBodyParts.includes(bp.id);
                  const Icon = bp.icon;
                  return (
                    <button
                      key={bp.id}
                      type="button"
                      onClick={() => handleToggleBodyPart(bp.id)}
                      className={`p-2 rounded-xl border text-left flex items-center gap-2 transition-all select-none active:scale-95 ${
                        isSelected
                          ? 'bg-accent/15 border-accent text-accent shadow-xs'
                          : 'bg-bg-secondary border-border/80 text-text-secondary hover:border-accent/40'
                      }`}
                    >
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                        isSelected ? 'bg-accent/25 text-accent' : 'bg-bg-card border border-border/60 text-text-muted'
                      }`}>
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className={`text-xs block font-bold leading-tight ${isSelected ? 'text-accent-text' : 'text-text-primary'}`}>
                          {t(bp.labelKey)}
                        </span>
                        <span className="text-xs text-text-muted block leading-tight mt-0.5">
                          {t(bp.descKey)}
                        </span>
                      </div>
                      {isSelected && <Check className="w-3.5 h-3.5 text-accent shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── MODE 2: SPLIT SELECTION ── */}
          {activeTab === 'split' && (
            <div className="space-y-3">
              <span className="text-2xs font-mono uppercase font-bold text-text-muted tracking-wider block">
                {t('sg.chooseSplit')}
              </span>

              {/* Split Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {SPLIT_PRESETS.map((s) => {
                  const isSelected = selectedSplitId === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setSelectedSplitId(s.id);
                        setSelectedSplitDayIdx(0);
                      }}
                      className={`p-2.5 rounded-xl border text-left transition-all ${
                        isSelected
                          ? 'bg-accent/15 border-accent text-accent shadow-xs'
                          : 'bg-bg-secondary border-border/80 text-text-secondary hover:border-accent/40'
                      }`}
                    >
                      <span className={`text-xs font-bold block ${isSelected ? 'text-accent-text' : 'text-text-primary'}`}>
                        {s.name}
                      </span>
                      <span className="text-xs text-text-muted line-clamp-2 mt-0.5">
                        {s.description}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Day selection within chosen split */}
              <div className="pt-1 space-y-1.5">
                <span className="text-2xs font-mono font-bold text-text-secondary uppercase block">
                  {t('sg.selectDay')}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {currentSplit.days.map((day, idx) => {
                    const isDaySelected = selectedSplitDayIdx === idx;
                    return (
                      <button
                        key={day.name}
                        type="button"
                        onClick={() => setSelectedSplitDayIdx(idx)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all ${
                          isDaySelected
                            ? 'bg-accent text-accent-on border-accent shadow-xs'
                            : 'bg-bg-secondary border-border text-text-secondary hover:text-text-primary'
                        }`}
                      >
                        {day.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Generate full weekly plan CTA */}
              <div className="pt-2 p-3 rounded-xl bg-accent/10 border border-accent/30 space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-text-primary block">
                      {t('sg.genWeekly')}
                    </span>
                    <span className="text-xs text-text-secondary block mt-0.5">
                      {t('sg.genWeeklySub', { name: currentSplit.name })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleApplySplitSchedule}
                    className="btn-primary py-1.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer shrink-0"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{t('sg.applyWeekly')}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Intensity Selector */}
          <div className="space-y-1.5 pt-1">
            <span className="text-2xs font-mono uppercase font-bold text-text-muted tracking-wider block">
              {t('sg.intensity')}
            </span>
            <div className="grid grid-cols-3 gap-2">
              {INTENSITIES.map((int) => {
                const isSelected = selectedIntensity === int.id;
                return (
                  <button
                    key={int.id}
                    type="button"
                    onClick={() => setSelectedIntensity(int.id)}
                    className={`p-2 rounded-xl border text-center transition-all min-w-0 ${
                      isSelected
                        ? 'bg-accent/15 border-accent text-accent shadow-xs'
                        : 'bg-bg-secondary border-border text-text-secondary hover:border-accent/40'
                    }`}
                  >
                    <span className="text-xs font-bold block break-words">{t(int.labelKey)}</span>
                    <span className="text-xs text-text-muted font-mono block mt-0.5 leading-tight break-words">
                      {t(int.tagKey)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Routine Preview & Exercise List */}
          <div className="pt-2 space-y-2 border-t border-border">
            {/* P1-2 (UI/UX audit phase 3): the plan-name field gets a
                full-width line of its own — sharing a row with the Add
                Exercise button clipped long plan names. */}
            <div className="space-y-2">
              <input
                type="text"
                value={planTitle}
                onChange={(e) => setPlanTitle(e.target.value)}
                placeholder={t('sg.planNamePlaceholder')}
                aria-label={t('sg.planNamePlaceholder')}
                className="w-full font-bold text-sm text-text-primary bg-transparent border-b border-border/80 focus:border-accent outline-none pb-0.5"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-2xs text-text-muted font-mono">
                  {t('sg.configured', { count: exercises.length })}
                </span>

                <button
                  type="button"
                  onClick={() => setShowAddDrawer(!showAddDrawer)}
                  className="btn-secondary py-1 px-2.5 text-xs font-semibold flex items-center gap-1 border-accent/40 text-accent-text hover:bg-accent/10 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('sg.addExercise')}</span>
                </button>
              </div>
            </div>

            {/* Quick Add Drawer */}
            {showAddDrawer && (
              <div className="p-3 rounded-xl bg-bg-secondary border border-accent/40 space-y-2 animate-fade-in">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-text-muted" />
                  <input
                    type="text"
                    placeholder={t('sg.searchPlaceholder')}
                    aria-label={t('sg.searchPlaceholder')}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-bg-card border border-border rounded-lg text-text-primary outline-none focus:border-accent font-sans"
                    autoFocus
                  />
                </div>

                <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto pr-1">
                  {filteredAvailableExercises.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => handleQuickAddExercise(name)}
                      className="px-2 py-1 rounded-lg bg-bg-card border border-border hover:border-accent text-xs font-medium text-text-primary flex items-center gap-1 active:scale-95 transition-all"
                    >
                      <Plus className="w-2.5 h-2.5 text-accent" />
                      <span>{name}</span>
                    </button>
                  ))}
                  {filteredAvailableExercises.length === 0 && (
                    <p className="text-xs text-text-muted py-2 w-full text-center">
                      {t('sg.noMatching')}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* F4-3: say what the pipeline did. When the raw picks
                clashed with the declared limitations, the list the
                user sees was swapped/shortened by the adaptation
                machinery — never present that silently. */}
            {limitationAdjusted && declaredLimitations.length > 0 && (
              <div className="rounded-xl border border-border bg-bg-secondary/60 p-3 text-xs leading-relaxed text-text-secondary">
                {t('sg.limitationsApplied', { limitations: declaredLimitations.join(', ') })}
              </div>
            )}

            {/* F4-3: a clash can still reach the list by hand (quick
                add) — generated exercises are adapted automatically,
                hand-added ones get the same warning the plan editor
                shows (SIM-P1-02). Warn, don't block: the user may
                have recovered. It renders above Start/Save, so it is
                always seen before the session opens. */}
            {(() => {
              const conflicts = findLimitationClashes(exercises, declaredLimitations);
              if (conflicts.length === 0) return null;
              return (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                  {t('sg.clashWarning', {
                    names: conflicts.join(', '),
                    limitations: declaredLimitations.join(', '),
                  })}
                </div>
              );
            })()}

            {/* Exercise Rows — P1-2 (UI/UX audit phase 3): two-line
                layout. Line 1 carries the full exercise name (wraps,
                never ellipsized) with the delete action right-aligned;
                line 2 carries the Sets/Reps steppers with their text
                labels. The old single row let the steppers squeeze the
                name down to "B..." / "I..." at phone widths. */}
            <div className="space-y-1.5">
              {exercises.map((ex, idx) => (
                <div
                  key={`${ex.name}-${idx}`}
                  className="p-2.5 rounded-xl bg-bg-secondary/60 border border-border space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-bg-elevated flex items-center justify-center text-2xs font-mono font-bold text-text-muted shrink-0">
                      {idx + 1}
                    </span>
                    <span className="text-xs font-bold text-text-primary flex-1 min-w-0 leading-snug break-words">
                      {ex.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveExercise(idx)}
                      className="w-8 h-8 tap-44 -mt-1.5 flex items-center justify-center rounded-lg text-text-muted hover:text-danger hover:bg-danger/10 transition-colors shrink-0"
                      title={t('suggested.removeExercise')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Steppers for Sets & Reps */}
                  <div className="flex items-center gap-1.5 flex-wrap font-mono text-xs pl-7">
                    <div className="flex items-center gap-1 bg-bg-card px-1.5 py-0.5 rounded-lg border border-border">
                      <span className="text-text-muted text-xs pl-1">{t('sg.sets')}</span>
                      <button
                        type="button"
                        onClick={() => handleUpdateExercise(idx, 'targetSets', Math.max(1, ex.targetSets - 1))}
                        className="w-7 h-7 tap-44 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-bg-secondary active:scale-95 transition-all text-sm font-bold"
                        aria-label={t('suggested.decreaseSets')}
                      >
                        −
                      </button>
                      <span className="font-bold text-text-primary min-w-[16px] text-center">{ex.targetSets}</span>
                      <button
                        type="button"
                        onClick={() => handleUpdateExercise(idx, 'targetSets', ex.targetSets + 1)}
                        className="w-7 h-7 tap-44 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-bg-secondary active:scale-95 transition-all text-sm font-bold"
                        aria-label={t('suggested.increaseSets')}
                      >
                        +
                      </button>
                    </div>

                    <div className="flex items-center gap-1 bg-bg-card px-1.5 py-0.5 rounded-lg border border-border">
                      <span className="text-text-muted text-xs pl-1">{t('sg.reps')}</span>
                      <button
                        type="button"
                        onClick={() => handleUpdateExercise(idx, 'targetReps', Math.max(1, ex.targetReps - 1))}
                        className="w-7 h-7 tap-44 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-bg-secondary active:scale-95 transition-all text-sm font-bold"
                        aria-label={t('workout.decreaseReps')}
                      >
                        −
                      </button>
                      <span className="font-bold text-text-primary min-w-[16px] text-center">{ex.targetReps}</span>
                      <button
                        type="button"
                        onClick={() => handleUpdateExercise(idx, 'targetReps', ex.targetReps + 1)}
                        className="w-7 h-7 tap-44 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-bg-secondary active:scale-95 transition-all text-sm font-bold"
                        aria-label={t('workout.increaseReps')}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-3.5 border-t border-border bg-bg-card flex flex-col sm:flex-row gap-2 shrink-0">
          {activeTab === 'split' && (
            <button
              type="button"
              onClick={handleApplySplitSchedule}
              className="btn-primary py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Calendar className="w-4 h-4" />
              <span>{t('sg.applyFull')}</span>
            </button>
          )}
          <div className="flex gap-2 flex-1">
            <button
              type="button"
              onClick={handleSaveToPlans}
              className="btn-secondary flex-1 py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <BookmarkPlus className="w-4 h-4 text-accent" />
              <span>{t('sg.saveDay')}</span>
            </button>
            <button
              type="button"
              onClick={handleStartNow}
              className="btn-primary flex-1 py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-white stroke-white" />
              <span>{t('sg.startWorkout')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
