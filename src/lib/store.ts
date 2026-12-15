import { create } from 'zustand';
import { persist, type StateStorage, type PersistStorage } from 'zustand/middleware';
import {
  createDebouncedPersistStorage,
  registerMainStorePersist,
  installPersistFlushTriggers,
  flushMainStorePersist,
  cancelMainStorePersist,
} from './debounced-persist';
import {
  UserProfile,
  PersonalRecord,
  ProgressPhoto,
  WorkoutEntry,
  WorkoutExercise,
  MealEntry,
  Theme,
  ThemeMode,
  themeModeFromLegacy,
  resolveTheme,
  NotificationPreferences,
  DEFAULT_NOTIFICATION_PREFERENCES,
  BodyMetricEntry,
  MacroGoals,
  MacroGoalSource,
  GoalDiagnosticEntry,
  resolvePrimaryGoal,
  PlannedWorkout,
  PlannedExercise,
  FavoriteFood,
  FoodItem,
  CustomFood,
  MealDayKind,
  DayType,
  HydrationConfig,
  WaterLogBatch,
  CreatineLog,
  CreatineConfig,
  CreatineSupply,
  DailyTimelineEvent,
  ActiveWorkoutDraft,
  AICoachInsight,
  AITrainingProfile,
  AIPlannedWorkout,
  AIWeeklyReview,
  TrainingDecision,
  LifterTwinProfile,
  AthleteGoal,
  UserMode,
  DayOfWeek,
  DayScheduleConfig,
  WeeklySchedule,
  isSetCompleted,
  isActiveSetCompleted,
  normalizePersistedWorkoutSet,
  dayPlanRef,
  TrainingDecisionRecord,
  CurrentPrescriptionTarget,
  DEFAULT_GOALS,
  Unit,
  AthleteSafetyFlags,
  PolicyDecisionApplicationAudit,
  ApplyPolicyDecisionOptions,
  ApplyPolicyDecisionResult,
  MAX_ATHLETE_NAME_LENGTH,
} from './types';
import { DEFAULT_AI_TRAINING_PROFILE } from './ai-context';
import {
  sanitizeStateSlices,
  sanitizeReportTotal,
  withCorruptBlobQuarantine,
  withPersistVersionGuard,
  recordPersistHealthNotice,
  type SanitizeReport,
} from './persist-sanitize';
import { sanitizeTodayLayout, DEFAULT_TODAY_LAYOUT } from './today-layout';
import { resolveAccentWrite } from './accent-themes';
import { purgeLocalAppData, purgeAppCaches, isRecognizedBackupData, buildFullBackup, getCustomBarcodes, getOrCreateGuestId, restoreBackupSideData } from './storage';
import { appendArchive, readArchiveResult, hasRetainedHistory } from './history-fork';
import { calculateHydrationTarget } from './habits';
import { getTabLeaderGuard, setTabPromotionHandler } from './tab-leader';
import { dropTombstonedRows } from './tombstone-heal';
import { tombstoneStampKey, type TombstoneCollection } from './supabase/reconcile';
import type { Language } from './i18n/en';
import { generateLifterTwinProfile, generateTrainingDecision } from './lifter-twin';
import { buildAthleteModel, type AthleteModel } from './athlete-model';
import { useCoachChatStore, COACH_CHAT_STORAGE_KEY } from './coach-chat-store';
import {
  applyPlateauProposalToPlan,
  archivePastBlock,
  buildPlateauProposals,
  deriveAdoptionSchemes,
  generateBlockProposal,
  getInitialCoachBlocksState,
  managedPlanIdByExerciseKey,
  materializeProposal,
  resolveManagedPolicy,
  settleCoachBlocks as settleCoachBlocksState,
  snapshotPlateauExpectations,
  MAX_DISMISSED_PROPOSALS,
  type BlockProposal,
  type CoachBlocksState,
} from './block-engine';
import type { BlockIntake } from './block-intake';
import { getInjuryBannedFamilies, clampWorkoutWeight, clampWorkoutReps } from './workout-engine';
import {
  buildWeeklyReview,
  isBlockEnded,
  lastCompletedWeekMonday,
  type WeeklyReview,
} from './weekly-review';
import { readFormSessions } from '../features/form-coach/repositories/form-session-storage';
import { buildDefaultWeeklySchedule, getTodayDayOfWeek, getWorkoutBodyParts, DAYS_OF_WEEK } from './workout-schedule';
import { safeRandomId, sanitizeAthleteName, isValidEntryDate, normalizeDateToLocalDay, normalizeRowDates, normalizeAndDedupeBodyMetricDates, getMondayOfWeek } from './formatters';
import { resolvePlannedDay } from './scheduled-days';
import {
  evaluateTrainingDecisionPolicyV0,
  canPersistDecisionToLedger,
  prunePolicyDecisionRecords,
  validatePolicyDecisionApplication,
} from './training-decision-policy';
import {
  aggregateMultiSessionEvidence,
  canonicalizeExerciseName,
} from './workout-outcome-evidence';
import { isSetPrescribed } from './workout-adherence';
import { planDerivedPRsAfterHistoryChange } from './pr-reevaluation';
import { clearLoggedOutLatch, isLoggedOutLatchSet, markLoggedOut } from './logged-out-latch';
import { DEFAULT_BODYWEIGHT_KG } from './defaults';
import { isBodyweightExercise } from './strength-standards';
import { apiFetch } from './api-client';
import {
  registerCustomExerciseMuscle,
  registerCustomExerciseMuscles,
  replaceCustomExerciseMuscles,
  type MuscleGroup as LibraryMuscleGroup,
} from './exercise-library';
import {
  XpState,
  XpEvent,
  getInitialXState as getInitialXpState,
  awardXp,
  xpEventId,
  xpForWorkout,
  xpForMeal,
} from './xp-system';
import {
  StreakState,
  getInitialStreakState,
  getInitialXState as getInitialStreakXState,
  refreshFreezeWeek,
  calculateStreak,
  applyStreakResult,
  buildActiveDays,
} from './streak-freeze';
import {
  sanitizePRUpdate,
  sanitizeMealUpdate,
  sanitizeFoodItem,
  sanitizeWorkoutUpdate,
  sanitizePlannedWorkout,
} from './update-sanitize';
import {
  ChallengesXState,
  getInitialXState as getInitialChallengesXState,
} from './challenges';
import {
  type FriendChallengesState,
  type FriendChallengeDef,
  type FriendScoreEntry,
  getInitialFriendChallengesState,
  addFriendChallenge as addFriendChallengeState,
  removeFriendChallenge as removeFriendChallengeState,
  mergeFriendScore as mergeFriendScoreState,
  markFriendRewardGranted as markFriendRewardGrantedState,
  sanitizeFriendChallengesState,
} from './friend-challenges';
import {
  type RunProgramState,
  sanitizeRunProgramState,
} from './run-program';
import {
  CoachPersistedState,
  CalorieAdjustmentRecord,
  ReadinessHistoryEntry,
  getInitialCoachState,
  detectStalls,
  calculateReadiness,
  type ManualCheckin,
} from './coach-engine';
import { kgToLbs, convertWeight } from './units';
import { calorieTargetWriteBlocked, enforceMinorMacroGoals, enforceStoredMacroGoals, enforceUnknownAgeMacroGoals, hasKnownAge, isMinorAge, isMinorOrUnknownAge, reconcileGramGoals } from './minor-targets';
import { goalSource, snapshotGoalInputs, stampMacroGoals } from './macro-goal-state';

/** N3: the goal-recompute diagnostics log is capped — it is a
 * debugging/explainability aid, not a history archive. */
const GOAL_DIAGNOSTICS_CAP = 50;
function appendGoalDiagnostic(
  list: GoalDiagnosticEntry[] | undefined,
  entry: GoalDiagnosticEntry,
): GoalDiagnosticEntry[] {
  return [...(list ?? []), entry].slice(-GOAL_DIAGNOSTICS_CAP);
}
import { deriveNutritionPhase } from './nutrition-phase';
import { calculateRecommendedMacroGoals, dietForProteinTarget } from './macros';
import { hasRealBodyStats } from './body-stats';

export * from './types';

// §15 (Phase 3.3): ActiveWorkoutDraft is defined ONCE, in types.ts
// (it used to be duplicated here verbatim). Its ownership contract
// — one slot, keyed by sessionStartTime — is documented there.

export interface UiPreferences {
  /** XP level card, streak card, monthly challenge card on Home. */
  gamificationEnabled: boolean;
  /** Coach check-in cards, calorie suggestions, readiness score on Home. */
  coachEnabled: boolean;
  /** The one-week habit matrix card on Home. */
  showHabitMatrix: boolean;
  /**
   * Weekly workout target. null = automatic (weekly schedule / days per
   * week), 0 = no target (count only), 1..7 = explicit day count.
   */
  weeklyTargetDays: number | null;
  /**
   * UI language ('en' | 'hi'). Persisted with the rest of uiPreferences
   * (partialize + backup import/export); old saves without the field
   * resolve to English in the i18n layer.
   */
  language: Language;
  /**
   * Text size (SIM-P1-08). 'normal' = browser default; 'large'/'xlarge'
   * scale the root font-size, which scales all rem-based text. Old
   * saves lack the field and resolve to 'normal' in the applier.
   */
  textScale: 'normal' | 'large' | 'xlarge';
  /**
   * The Muscle Volume + Recovery section on Progress. Default ON;
   * old saves lack the field, so consumers check `!== false`.
   */
  showMuscleVolume: boolean;
  /**
   * UX redesign — accent theme (personalization-spec §5.1). 'custom'
   * uses customAccentHex. Local-only: never synced (the sync payload
   * carries no uiPreferences field at all — see the Stage 1 sync
   * audit in docs/ux-redesign/implementation-summary.md). UI copy
   * must never promise cross-device sync for this key.
   */
  accentTheme: 'vermilion' | 'cobalt' | 'forest' | 'plum' | 'teal' | 'rose' | 'custom';
  /** Custom accent hex (normalized #RRGGBB) or null. Local-only. */
  customAccentHex: string | null;
  /**
   * UX redesign — information density. 'simple' | 'detailed',
   * presentation only (same data, logic, features). New accounts
   * default 'simple'; pre-redesign blobs migrate to 'detailed'
   * (persist version bump + migrate()). Local-only.
   */
  density: 'simple' | 'detailed';
  /** UX redesign — Today section visibility/order. Local-only. */
  todayLayout: { visible: Record<string, boolean | 'unset'>; order: string[] };
  /**
   * UX redesign — the workout-view preference (Beginner/Advanced
   * workout screens). Open-items J5.1: DECOUPLED from Today density —
   * this field IS the preference now. Legacy blobs carrying null
   * (the old "follow density" Auto) are materialized by
   * sanitizeUiPreferences to the mode density resolved at upgrade
   * time, so nobody's view changes on upgrade; null survives only in
   * unsanitized/legacy data. Local-only.
   */
  workoutModeOverride: 'beginner' | 'advanced' | null;
  /** UX redesign — pinned Progress spotlight chart id, or null. Local-only. */
  pinnedProgressChart: string | null;
  /**
   * Homepage matrix default view (Settings → Default matrix view).
   * 'weekly' = Mon–Sun week, 'monthly' = Mon-first calendar grid. The
   * widget's own toggle is session-local; this is what it opens as.
   * Old blobs lack the field and resolve to 'weekly' via sanitize.
   */
  defaultMatrixView: 'weekly' | 'monthly';
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  gamificationEnabled: true,
  coachEnabled: true,
  showHabitMatrix: true,
  weeklyTargetDays: null,
  language: 'en',
  textScale: 'normal',
  showMuscleVolume: true,
  // UX redesign defaults (fresh stores = new accounts = Simple).
  accentTheme: 'vermilion',
  customAccentHex: null,
  density: 'simple',
  todayLayout: { ...DEFAULT_TODAY_LAYOUT, order: [...DEFAULT_TODAY_LAYOUT.order] },
  workoutModeOverride: 'beginner',
  pinnedProgressChart: null,
  defaultMatrixView: 'weekly',
};

export interface AppState {
  profile: UserProfile | null;
  prs: PersonalRecord[];
  workouts: WorkoutEntry[];
  meals: MealEntry[];
  bodyMetrics: BodyMetricEntry[];
  progressPhotos: ProgressPhoto[];
  /** §35: the resolved appearance (runtime — derived from
   * themeMode, never the stored preference itself). */
  theme: Theme;
  /** §35: the stored preference: 'light' | 'dark' | 'system'. */
  themeMode: ThemeMode;
  prTargets: Record<string, number>;
  macroGoals: MacroGoals | null;
  plannedWorkouts: PlannedWorkout[];

  /** User-declared muscle groups for custom exercises (name → muscle).
   *  Without this, customs were classified by name keywords alone and
   *  could never be corrected. */
  customExerciseMuscles: Record<string, LibraryMuscleGroup>;
  setCustomExerciseMuscle: (name: string, muscle: LibraryMuscleGroup) => void;
  /**
   * Tombstones for user-deleted plans. Sync's pull-merge is union-based
   * (remote rows missing locally get added), which used to resurrect
   * deleted plans. Tombstoned ids are never merged back, and push deletes
   * them server-side; a tombstone is pruned once the server confirms the
   * row is gone.
   */
  deletedPlanIds: string[];
  /** Remove tombstones (sync calls this once deletions are server-confirmed). */
  clearDeletedPlanIds: (ids: string[]) => void;
  /**
   * Tombstones for user-deleted PRs / workouts / meals / body metrics —
   * the deletedPlanIds mechanism generalized (QA4-001). Same contract:
   * tombstoned ids are never pull-merged back, push deletes them
   * server-side, and a tombstone is pruned once the server confirms the
   * row is gone. A full reset (clearAllData) clears them WITHOUT pushing,
   * so a reset never wipes the cloud copy.
   */
  deletedPrIds: string[];
  deletedWorkoutIds: string[];
  deletedMealIds: string[];
  deletedBodyMetricIds: string[];
  clearDeletedPrIds: (ids: string[]) => void;
  clearDeletedWorkoutIds: (ids: string[]) => void;
  clearDeletedMealIds: (ids: string[]) => void;
  clearDeletedBodyMetricIds: (ids: string[]) => void;
  /**
   * Sync convergence S1/S2: when each tombstone above was created
   * (ISO), keyed `${collection}:${id}` with the sync table name as
   * collection. Absent stamp = a legacy tombstone recorded before
   * stamps existed; sync treats those as the oldest possible delete
   * (they lose to any stamped remote edit — see resolveDeleteVsEdit).
   */
  tombstoneStamps: Record<string, string>;
  favoriteFoods: FavoriteFood[];
  /** Household recipe learning — the user's own versions of foods.
   *  Local-persisted (partialize + backup import/export); no server
   *  table exists for these, custom_barcodes is barcode-only. */
  customFoods: CustomFood[];
  addCustomFood: (food: Omit<CustomFood, 'id' | 'createdAt'>) => CustomFood;
  updateCustomFood: (id: string, updated: Partial<CustomFood>) => void;
  deleteCustomFood: (id: string) => void;
  /** Per-date fasting/festival meal pattern. Absent date = normal day. */
  mealDayKinds: Record<string, MealDayKind>;
  setMealDayKind: (date: string, kind: MealDayKind | null) => void;
  _hasHydrated: boolean;

  // Athlete Multi-Goal Selection
  goals: AthleteGoal[];
  setGoals: (goals: AthleteGoal[]) => void;
  toggleGoal: (goal: AthleteGoal) => void;

  // Athlete Experience Mode (Beginner vs Advanced)
  userMode: UserMode;
  setUserMode: (mode: UserMode) => void;
  toggleUserMode: () => void;

  // Active workout persistence
  activeWorkoutDraft: ActiveWorkoutDraft | null;
  saveWorkoutDraft: (draft: ActiveWorkoutDraft) => void;
  clearWorkoutDraft: () => void;

  // Food Portion Memory
  userPortionPreferences: Record<string, number>;
  savePortionPreference: (foodName: string, grams: number) => void;

  // Notification Preferences
  notificationPreferences: NotificationPreferences;
  setNotificationPreferences: (prefs: NotificationPreferences) => void;

  // XP System (fun, never annoying)
  xp: XpState;
  awardXpEvents: (events: XpEvent[]) => { leveledUp: boolean; newLevel: number; awarded: number };

  // Streak System (forgiving, freeze auto-applies)
  streak: StreakState;
  refreshStreak: () => void;

  // UI Customization — "no user trapped in anything they don't want."
  // Defaults all-on; each surface can be hidden from Settings.
  uiPreferences: UiPreferences;
  setUiPreferences: (patch: Partial<UiPreferences>) => void;

  // Navigation persistence — a refresh or relaunch restores the tab and
  // sub-view the user was on instead of dumping them back on Home.
  // Tab ids mirror TabId/ProgressTabId in lib/navigation (kept as plain
  // strings here to avoid a store <-> navigation import cycle; the
  // navigation layer validates values before using them).
  lastActiveTab: string;
  lastProgressSubTab: string;
  lastTrainSubTab: 'plans' | 'coach' | 'history';
  setLastActiveTab: (tab: string, progressSubTab?: string) => void;
  setLastTrainSubTab: (subTab: 'plans' | 'coach' | 'history') => void;

  // Monthly Challenges (opt-in, dismissible)
  challenges: ChallengesXState;
  optInChallenge: (key: string) => void;
  optOutChallenge: (key: string) => void;
  dismissChallenge: (key: string) => void;
  grantChallengeReward: (key: string) => void;

  // Friend Challenges (local-first, code exchange — no server table)
  friendChallenges: FriendChallengesState;
  addFriendChallenge: (def: FriendChallengeDef) => void;
  removeFriendChallenge: (id: string) => void;
  applyFriendScore: (challengeId: string, entry: FriendScoreEntry) => void;
  grantFriendChallengeReward: (id: string) => void;

  // Run Program (Couch to 5K) — enrollment only; progress derives from
  // logged runs, so there is no separate progress counter to persist.
  runProgram: RunProgramState | null;
  enrollRunProgram: (dateStr: string) => void;
  leaveRunProgram: () => void;

  // Coach Engine (adaptive coaching state)
  coach: CoachPersistedState;
  /** Daily feel check-ins (sleep/soreness/energy, 1–5) by date. The
   *  readiness engine has supported these for months; until now no UI
   *  ever collected them, so the input was permanently dead. */
  dailyCheckins: Record<string, ManualCheckin>;
  setDailyCheckin: (dateStr: string, checkin: ManualCheckin) => void;

  dismissCheckIn: (id: string) => void;
  recordCalorieAdjustment: (record: CalorieAdjustmentRecord) => void;
  acknowledgeStall: (exercise: string) => void;
  recordReadiness: (date: string, score: number, band: ReadinessHistoryEntry['band']) => void;
  processCoachingAfterWorkout: (opts?: { recordReadiness?: boolean }) => void;

  // AI Training Profile & Plans
  trainingProfile: AITrainingProfile;

  // Habit Operating System (Tier 1 & 2)
  waterLogs: Record<string, number>;
  waterBatches: Record<string, WaterLogBatch[]>;
  hydrationConfig: HydrationConfig;
  creatineLogs: Record<string, CreatineLog>;
  creatineConfig: CreatineConfig;
  creatineSupply: CreatineSupply;
  dayTypeOverrides: Record<string, DayType>;
  gymLogs: Record<string, boolean>;
  toggleGymToday: (date?: string) => boolean;
  
  setHasHydrated: (state: boolean) => void;
  setProfile: (profile: UserProfile) => void;
  /** §35: the one theme write. Explicit modes resolve to
   * themselves; 'system' resolves from the OS at apply time. */
  setThemeMode: (mode: ThemeMode) => void;
  /** §35: system-following write — updates ONLY the resolved
   * runtime theme (+ document + boot cache), never themeMode. */
  applySystemTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  resetThemeToSystem: () => void;
  
  /** FUNC-58: returns false when the record was rejected (invalid or
   * duplicate) so callers can surface it instead of toasting success. */
  addPR: (pr: PersonalRecord) => boolean;
  /** T4 (bug program Phase 4) Undo: re-insert a deleted PR at its
   *  original index (no-op if present) and clear its tombstone —
   *  PR deletion was the one delete path with no Undo. */
  insertPRAt: (pr: PersonalRecord, index: number) => void;
  updatePR: (id: string, pr: Partial<PersonalRecord>) => void;
  deletePR: (id: string) => void;
  
  setPRTarget: (exercise: string, targetKg: number) => void;
  deletePRTarget: (exercise: string) => void;
  
  addWorkout: (workout: WorkoutEntry) => void;
  deleteWorkout: (id: string) => void;
  /** QA-hardening R1: re-base the DERIVED PR records (auto-minted from
   *  history — see lib/pr-reevaluation) for the named exercises on the
   *  history that remains. User-owned records are never touched.
   *  Called by deleteWorkout and insertWorkoutAt (delete + its Undo),
   *  the two store paths that remove or restore whole sessions. */
  reconcileDerivedPRs: (exerciseNames: string[]) => void;
  /** Persona-sim round 5 (SIM-P1-09) Undo: re-insert a deleted workout
   *  at its original index (no-op if present) and clear its tombstone,
   *  mirroring the QA4-014 meal/plan undo. QA-hardening R1: the restore
   *  also re-derives the workout's PR records — deletion recomputed
   *  them away (see reconcileDerivedPRs), so undo must bring back what
   *  the restored history earns. */
  insertWorkoutAt: (workout: WorkoutEntry, index: number) => void;
  /** Edit a saved workout in place (same update mechanism as
   *  updateMeal / updatePR: sanitize at the store boundary + stamp the
   *  edit so sync newest-wins sees it). First consumer: correcting a
   *  run's distanceKm from History. */
  updateWorkout: (id: string, updated: Partial<WorkoutEntry>) => void;

  addMeal: (meal: MealEntry) => void;
  deleteMeal: (id: string) => void;
  /** QA4-014 Undo: re-insert a deleted meal at its original index (no-op if present). */
  insertMealAt: (meal: MealEntry, index: number) => void;
  /** QA4-014 Undo: restore a food removed by deleteFoodFromMeal — back
   *  into its meal at the original index, or, when the food was the
   *  meal's last item (so the meal itself was removed), restore the
   *  whole meal snapshot at its original index. */
  restoreFoodToMeal: (mealSnapshot: MealEntry, mealIndex: number, foodIndex: number) => void;
  updateMeal: (id: string, updated: Partial<MealEntry>) => void;
  deleteFoodFromMeal: (mealId: string, foodIndex: number) => void;
  copyMealsFromDate: (sourceDate: string, targetDate?: string) => number;

  /**
   * N1 (bug program Phase 2): the ONE write path for macro targets.
   * Stamps provenance (source / updatedAt / inputsSnapshot), applies
   * the safety envelope, and RETURNS the goals as stored (read-back)
   * so callers report what actually landed. `source` defaults to
   * 'recommended'; the manual editor passes 'manual', coach paths
   * pass 'coach'.
   */
  setMacroGoals: (goals: MacroGoals | null, source?: MacroGoalSource) => MacroGoals | null;
  /** N1: automatic recalculation of derived targets on profile
   * changes. Default ON; old saves lack the field — consumers treat
   * anything but `false` as on. A 'manual' target is never
   * recalculated regardless of this setting. */
  autoRecalculateGoals: boolean;
  setAutoRecalculateGoals: (on: boolean) => void;
  /** N1: the ask-once "turn off auto-recalculate?" prompt has been
   * shown. Old saves lack the field (treated as not shown). */
  goalRecalcPromptSeen: boolean;
  setGoalRecalcPromptSeen: () => void;
  /** N3: local diagnostics log of automatic target changes. */
  goalDiagnostics: GoalDiagnosticEntry[];

  addBodyMetric: (entry: BodyMetricEntry) => void;
  deleteBodyMetric: (id: string) => void;
  /** Returns true when the photo was actually persisted; false means
   *  storage quota — the photo survives only for this session. */
  addProgressPhoto: (photo: ProgressPhoto) => boolean;
  removeProgressPhoto: (id: string) => boolean;
  updateBodyMetrics: (
    weightKg: number,
    heightCm?: number,
    bodyFatPct?: number,
    chestIn?: number,
    waistIn?: number,
    hipsIn?: number,
    entryDate?: string
  ) => void;

  addPlannedWorkout: (plan: PlannedWorkout, opts?: { scheduleToday?: boolean }) => void;
  updatePlannedWorkout: (id: string, plan: PlannedWorkout) => void;
  deletePlannedWorkout: (id: string) => void;
  /** QA4-014 Undo: restore a plan deleted by deletePlannedWorkout at
   *  its original index, with the pre-delete weekly schedule and
   *  tombstone list (the delete rewires both, so undo must too). */
  restorePlannedWorkout: (plan: PlannedWorkout, index: number, prevSchedule: WeeklySchedule, prevDeletedPlanIds: string[]) => void;
  setPlannedWorkouts: (plans: PlannedWorkout[]) => void;


  // Weekly Workout Schedule & Body Parts
  weeklySchedule: WeeklySchedule;
  setWeeklySchedule: (schedule: WeeklySchedule) => void;
  setDaySchedule: (day: DayOfWeek, config: DayScheduleConfig) => void;

  addFavoriteFood: (food: Omit<FavoriteFood, 'id'>) => void;
  updateFavoriteFood: (id: string, updated: Partial<FavoriteFood>) => void;
  deleteFavoriteFood: (id: string) => void;
  clearAllFavoriteFoods: () => void;
  toggleFavoriteFood: (food: FoodItem) => boolean;

  // Habit Actions
  logWater: (amountMl: number, date?: string) => void;
  resetWater: (date?: string) => void;
  setHydrationConfig: (config: Partial<HydrationConfig>) => void;
  toggleCreatine: (date?: string, amountG?: number) => void;
  setCreatineConfig: (config: Partial<CreatineConfig>) => void;
  updateCreatineSupply: (supply: Partial<CreatineSupply>) => void;
  refillCreatineSupply: (containerG?: number) => void;
  setDayType: (date: string, type: DayType) => void;
  logQuickProtein: (proteinG: number, date?: string) => void;

  // AI Coach Actions
  setTrainingProfile: (profile: Partial<AITrainingProfile>) => void;

  // Lifter Twin & Decisions Ledger
  trainingDecisions: Record<string, TrainingDecision>;
  decisionsLedgerHistory: TrainingDecision[];
  lifterProfile: LifterTwinProfile | null;
  athleteModel: AthleteModel | null;
  acceptTrainingDecision: (exerciseName: string, decision?: TrainingDecision) => void;
  overrideTrainingDecision: (exerciseName: string, customWeight?: number, decision?: TrainingDecision) => void;
  /** §20: the missing 'no' — dismissal under the one convention. */
  dismissTrainingDecision: (exerciseName: string, decision?: TrainingDecision) => void;
  recordTrainingDecision: (decision: TrainingDecision) => void;
  refreshLifterProfile: () => void;
  refreshAthleteModel: () => void;

  // Coach blocks (PR-B): proposals, the active block, adopted plans,
  // plateau proposals. User-decision state (persisted + backed up),
  // unlike the derived athleteModel.
  coachBlocks: CoachBlocksState;
  /** Generate a block proposal from an intake. Returns it (also stored as pending). */
  proposeCoachBlock: (intake: BlockIntake) => BlockProposal;
  /** Discard the pending proposal without touching any plan (D3). */
  dismissBlockProposal: () => void;
  /** Persist review-step edits onto the pending proposal itself
   *  (F-05): closing the modal must not silently discard them. Only
   *  an edit OF the pending proposal (same id) is honoured — the same
   *  trust rule approveBlockProposal applies. */
  updatePendingProposal: (edited: BlockProposal) => boolean;
  /** Approve the pending proposal (or an edited copy of it from the
   *  review step): materialize plans + schedule + block state atomically. */
  approveBlockProposal: (editedProposal?: BlockProposal) => boolean;
  /** Coach adopts an existing user plan (schemes derived; plan untouched). */
  adoptPlanForCoaching: (planId: string) => void;
  unadoptPlanForCoaching: (planId: string) => void;
  /** Build pending plateau proposals for managed lifts from stall flags. */
  refreshPlateauProposals: () => void;
  applyPlateauProposal: (proposalId: string) => void;
  dismissPlateauProposal: (proposalId: string) => void;

  // Weekly reviews (PR-C): one per completed Mon–Sun week, generated
  // lazily and kept (≤12). Seen/applied state makes them user data.
  weeklyReviews: WeeklyReview[];
  /** Build the review for the most recent completed week, if missing. */
  refreshWeeklyReview: () => void;
  markWeeklyReviewSeen: (weekMonday: string) => void;
  /** Apply a review's schedule-move revision (user-confirmed; D3). */
  applyScheduleRevision: (weekMonday: string) => void;
  /** Close out the active block (debrief acknowledged / next block starts). */
  completeActiveBlock: () => void;
  /** §19: persist 'completed' for an active block whose weeks ran
   *  out. Runs on rehydration; safe to call any time. */
  settleCoachBlocks: () => void;

  // Policy v0 Decisions Ledger
  policyDecisionRecords: Record<string, TrainingDecisionRecord>;
  policyDecisionsLedgerHistory: TrainingDecisionRecord[];
  policyDecisionApplications: PolicyDecisionApplicationAudit[];
  acceptPolicyDecision: (id: string) => void;
  overridePolicyDecision: (
    id: string,
    override?: { customWeight?: number; customReps?: number; reason?: string }
  ) => void;
  dismissPolicyDecision: (id: string) => void;
  clearPolicyDecisions: () => void;
  applyPolicyDecisionToFuturePrescription: (
    options: ApplyPolicyDecisionOptions
  ) => ApplyPolicyDecisionResult;

  clearAllData: (options?: { convergeOnly?: boolean }) => void;
  logout: (options?: { clearLocalData?: boolean }) => void;
  // FND-06: Start fresh archives instead of deleting, and the archive
  // is restorable from Settings → Data & Account. Local-state only;
  // no sync/serialization shape changes, no profile partitioning.
  startFreshFromRetainedHistory: () => boolean;
  restoreArchivedHistory: () => boolean;
  // Logout-to-onboarding: write the current history to the same
  // single-slot archive Start fresh uses. False on failure or SSR —
  // callers must NOT clear live state when this fails, or history
  // would be lost silently instead of staying fork-protected.
  archiveRetainedHistory: () => boolean;

  importAllData: (
    data: any,
    opts?: {
      archiveFirst?: boolean;
      /**
       * FUNC-44: disaster-recovery imports keep the snapshot's own
       * row stamps instead of re-stamping everything "now" — a
       * stale snapshot must not win newest-wins against the server
       * on the next push. User-initiated restore keeps the
       * re-stamp (a restore IS the user's newest intent).
       */
      preserveStamps?: boolean;
    },
  ) => boolean;
}

function getLocalTodayStr(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** FUNC-96: pinned/favorite foods sanitize at every write boundary
 *  — negative or non-finite quantity/macros never persist.
 *  P4-C2P (Batch 17): caps mirror persist-sanitize/update-sanitize
 *  food caps (10,000 kcal, 2,000 g per macro, quantity 100,000) so
 *  a custom food cannot store what reload would rewrite. Shared by
 *  favorite AND custom foods — same numerics, same boundary. */
function sanitizeFavoriteFood<
  T extends Partial<FavoriteFood> & Partial<CustomFood>,
>(food: T): T {
  const capped = (v: unknown, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0
      ? Math.min(max, v)
      : 0;
  const out: T = { ...food };
  if ('defaultQuantity' in out) {
    out.defaultQuantity =
      typeof out.defaultQuantity === 'number' &&
      Number.isFinite(out.defaultQuantity) &&
      out.defaultQuantity > 0
        ? Math.min(100000, out.defaultQuantity)
        : undefined;
  }
  if ('calories' in out) out.calories = capped(out.calories, 10000);
  if ('proteinG' in out) out.proteinG = capped(out.proteinG, 2000);
  if ('carbsG' in out) out.carbsG = capped(out.carbsG, 2000);
  if ('fatG' in out) out.fatG = capped(out.fatG, 2000);
  return out;
}

const DEFAULT_HYDRATION_CONFIG: HydrationConfig = {
  // Gauntlet DI-11: was a hardcoded 2700 that disagreed with the
  // canonical formula every screen uses (bw x 35, round-50, floor
  // 1500 — 2650 at the formula's own fallback bodyweight). Computed
  // from the formula so the default can never drift from it again.
  dailyTargetMl: calculateHydrationTarget({}),
  activityBonusMl: 500,
  climateAdjustmentMl: 0,
  isCustomTarget: false,
};

const DEFAULT_CREATINE_CONFIG: CreatineConfig = {
  dailyTargetG: 5,
  reminderTime: '08:00',
  enabled: true,
};

const DEFAULT_CREATINE_SUPPLY: CreatineSupply = {
  containerG: 500,
  currentAmountG: 450,
  // Certification DB-02: was new Date().toISOString().split('T')[0] —
  // a UTC day key, the exact pattern formatters.ts bans (it records
  // the previous day in early-morning hours for UTC+ users). Use the
  // local-day helper like every other day key in this file.
  lastUpdated: getLocalTodayStr(),
};


const DEFAULT_FAVORITE_FOODS: FavoriteFood[] = [
  { id: 'fav_roti', name: 'Roti', defaultQuantity: 2, unit: 'piece', calories: 240, proteinG: 6.4, carbsG: 44, fatG: 3 },
  { id: 'fav_dal', name: 'Dal', defaultQuantity: 1, unit: 'bowl', calories: 230, proteinG: 14, carbsG: 36, fatG: 1.6 },
  { id: 'fav_paneer', name: 'Paneer', defaultQuantity: 100, unit: 'g', calories: 265, proteinG: 18.3, carbsG: 4.5, fatG: 20.8 },
  { id: 'fav_curd', name: 'Curd / Dahi', defaultQuantity: 1, unit: 'bowl', calories: 92, proteinG: 5.3, carbsG: 7, fatG: 5 },
  { id: 'fav_soya', name: 'Soya Chunks', defaultQuantity: 50, unit: 'g', calories: 172, proteinG: 26, carbsG: 16.5, fatG: 0.3 },
  { id: 'fav_chana', name: 'Chana (Boiled)', defaultQuantity: 100, unit: 'g', calories: 164, proteinG: 8.9, carbsG: 27.4, fatG: 2.6 },
  { id: 'fav_sattu', name: 'Sattu', defaultQuantity: 50, unit: 'g', calories: 206, proteinG: 13, carbsG: 32, fatG: 2.5 },
  { id: 'fav_rice', name: 'White Rice', defaultQuantity: 150, unit: 'g', calories: 195, proteinG: 4.1, carbsG: 42, fatG: 0.5 },
  { id: 'fav_whey', name: 'Whey Protein', defaultQuantity: 1, unit: 'scoop', calories: 120, proteinG: 24, carbsG: 2.2, fatG: 1 },
  { id: 'fav_eggs', name: 'Eggs', defaultQuantity: 2, unit: 'piece', calories: 155, proteinG: 13, carbsG: 1.1, fatG: 11 },
];

/**
 * Progress photos (base64 dataURLs, up to 24 × ~150KB) live OUTSIDE the
 * zustand persist blob in their own localStorage key. The main `ascend_store`
 * blob is parsed synchronously before first paint — keeping megabytes of
 * photo data out of it is what keeps app startup fast. Photos load lazily
 * after rehydration; components keep reading `useStore(s => s.progressPhotos)`
 * unchanged. The key is under the `ascend_` prefix so "Delete WebApp Data &
 * Reset" purges it like everything else.
 */
export const PROGRESS_PHOTOS_KEY = 'ascend_progress_photos_v1';
const MAX_PROGRESS_PHOTOS = 24;

/**
 * The profile avatar is a device-local asset (the cloud profiles table has
 * no avatar column). It used to live ONLY inside the big persisted store
 * blob: one sync profile-rebuild (pre-PR#8) or a single failed/quota-busted
 * blob write destroyed it permanently. Mirror it under its own key — the
 * same trick as progress photos — so the picture survives blob issues and
 * any future profile rebuild that forgets to carry it.
 */
export const AVATAR_MIRROR_KEY = 'ascend_avatar_v1';

export function persistAvatarMirror(avatar: string | undefined): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (avatar) localStorage.setItem(AVATAR_MIRROR_KEY, avatar);
    else localStorage.removeItem(AVATAR_MIRROR_KEY);
  } catch {
    // Quota etc. — the store blob still carries the avatar as primary copy.
  }
}

export function loadAvatarMirror(): string | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    return localStorage.getItem(AVATAR_MIRROR_KEY) || undefined;
  } catch {
    return undefined;
  }
}

/** Resolve the effective avatar: an explicit profile value wins; the
 * mirror restores it when a profile rebuild dropped it. */
export function resolveAvatar(
  profileAvatar: string | undefined,
  mirror: string | undefined = loadAvatarMirror(),
): string | undefined {
  return profileAvatar || mirror;
}

/**
 * Persists progress photos to their dedicated storage key. Returns false
 * when the write failed (quota) — callers must NOT tell the user the
 * photo was "saved" in that case; it lives only for this session.
 */
function persistProgressPhotos(photos: ProgressPhoto[]): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(PROGRESS_PHOTOS_KEY, JSON.stringify(photos.slice(0, MAX_PROGRESS_PHOTOS)));
    return true;
  } catch {
    return false;
  }
}

function loadProgressPhotosFromDisk(): ProgressPhoto[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PROGRESS_PHOTOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_PROGRESS_PHOTOS) : [];
  } catch {
    return [];
  }
}

/**
 * Fields written to the synchronous zustand persist blob.
 * Progress photos are deliberately EXCLUDED (see PROGRESS_PHOTOS_KEY):
 * their base64 dataURLs would make every startup JSON.parse megabytes.
 */

/**
 * Workout-reminder days follow the training schedule until the user
 * hand-picks them in the Reminder Center (daysCustomized). Before this,
 * reminder days were a frozen install-time default ([Mon, Tue, Thu,
 * Fri]) that silently disagreed with the user's actual schedule — a
 * Mon/Wed/Fri trainer got pinged on rest days and never on Wed.
 */
export function syncWorkoutReminderDays(
  schedule: WeeklySchedule,
  prefs: NotificationPreferences,
  plannedWorkouts?: PlannedWorkout[] | null
): NotificationPreferences {
  if (!prefs || !prefs.workoutReminders || prefs.workoutReminders.daysCustomized) {
    return prefs;
  }
  // QA-hardening R3: training days come from the one planned-day
  // resolver over this week's dates — a day counts only when
  // resolvePlannedDay calls it 'planned' (its plan still exists).
  // Before, a schedule pointing at a deleted plan kept the reminder.
  const monday = getMondayOfWeek(new Date());
  const days: number[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const res = resolvePlannedDay(getLocalTodayStr(d), {
      weeklySchedule: schedule,
      plannedWorkouts: plannedWorkouts ?? null,
      workouts: [],
    });
    if (res.kind === 'planned') days.push(d.getDay());
  }
  days.sort((a, b) => a - b);
  if (days.length === 0) return prefs;
  const current = [...(prefs.workoutReminders.daysOfWeek || [])].sort((a, b) => a - b);
  if (JSON.stringify(days) === JSON.stringify(current)) return prefs;
  const next: NotificationPreferences = {
    ...prefs,
    workoutReminders: { ...prefs.workoutReminders, daysOfWeek: days },
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('ascend_notification_prefs', JSON.stringify(next));
    }
  } catch {}
  // Best-effort server sync (the push dispatcher reads server prefs) —
  // same pattern as ReminderCenterModal.persist.
  if (typeof window !== 'undefined' && next.enabled) {
    void (async () => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        try {
          const { getSupabase } = await import('./supabase/client');
          const supabase = getSupabase();
          const {
            data: { session },
          } = await supabase!.auth.getSession();
          if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
        } catch {}
        await apiFetch('/api/notifications/preferences', {
          method: 'POST',
          headers,
          body: JSON.stringify(next),
        });
      } catch {}
    })();
  }
  return next;
}

/**
 * QA4-012 — persist migration (persist `version: 1`).
 *
 * zustand-persist's default rehydration merge is SHALLOW at the top
 * level: a persisted nested slice REPLACES the in-code default slice
 * wholesale. So a legacy blob whose `uiPreferences` predates a newer
 * field (e.g. `showMuscleVolume`, added after the blob was written)
 * rehydrates with that field `undefined` — and surfaces that treat
 * missing as OFF silently lost coach / gamification / habit-matrix
 * after app updates, even though the product defaults are ON.
 *
 * This migrate deep-merges the nested slices that carry default-ON
 * boolean semantics over the CURRENT defaults, so missing fields fall
 * back to the product default while every value the user actually
 * chose is preserved:
 * - uiPreferences (gamificationEnabled / coachEnabled / showHabitMatrix
 *   / showMuscleVolume default ON)
 * - notificationPreferences (nested groups; quietHours.enabled and
 *   lockScreenPrivacy default ON) — merged one group level deep
 * - streak / xp (filled from their initial states when fields are
 *   missing, so a legacy blob can't rehydrate a half-shaped slice)
 *
 * Flat slices and collections are user data with no defaults to merge
 * and pass through untouched.
 */
export const PERSIST_VERSION = 4;



/**
 * UX redesign — value validation for uiPreferences
 * (personalization-spec §5.4). Silent by design: invalid values fall
 * back to defaults, never a crash or blank screen; corrected values
 * are written back on the next persist so the blob heals itself.
 * Non-object uiPreferences is returned as a fresh default set here —
 * the merge path uses this; migratePersistedState deliberately leaves
 * non-object uiPreferences untouched (QA4-012 pins that behavior).
 */
export function sanitizeUiPreferences(
  prefs: unknown,
  hasUserData: boolean,
): Record<string, unknown> {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return { ...DEFAULT_UI_PREFERENCES };
  }
  const out: Record<string, unknown> = {
    ...DEFAULT_UI_PREFERENCES,
    ...(prefs as Record<string, unknown>),
  };
  // §35: the accent write rule lives in accent-themes
  // (resolveAccentWrite) and is shared with setUiPreferences.
  const accent = resolveAccentWrite(out.accentTheme, out.customAccentHex);
  out.accentTheme = accent.accentTheme;
  out.customAccentHex = accent.customAccentHex;
  // Invalid/missing density → the §5.2 account default (existing users
  // keep Detailed; fresh accounts get Simple). A stored valid value is
  // always honored.
  if (out.density !== 'simple' && out.density !== 'detailed') {
    out.density = hasUserData ? 'detailed' : 'simple';
  }
  out.todayLayout = sanitizeTodayLayout(out.todayLayout);
  // Open-items J5.1: decoupled workout view. Anything that is not an
  // explicit Beginner/Advanced choice (legacy null "Auto", missing,
  // invalid) materializes ONCE to the mode the density rule resolves
  // right now — the upgrade changes nobody's current view — and is
  // stored explicitly from then on; later density changes no longer
  // move the workout view. The check reads the RAW input, not `out`:
  // `out` is pre-spread with the defaults, whose concrete 'beginner'
  // would masquerade as an explicit choice for key-less legacy blobs.
  const rawOverride = (prefs as Record<string, unknown>).workoutModeOverride;
  out.workoutModeOverride =
    rawOverride === 'beginner' || rawOverride === 'advanced'
      ? rawOverride
      : out.density === 'detailed'
        ? 'advanced'
        : 'beginner';
  // Legacy Health Connect consent (removed in v1) never survives sanitize.
  if ('healthConnectEnabled' in out) delete out.healthConnectEnabled;
  if (typeof out.pinnedProgressChart !== 'string') out.pinnedProgressChart = null;
  if (out.defaultMatrixView !== 'weekly' && out.defaultMatrixView !== 'monthly') {
    out.defaultMatrixView = 'weekly';
  }
  return out;
}

function blobHasUserData(state: Record<string, any>): boolean {
  return Boolean(
    state.profile ||
      (Array.isArray(state.workouts) && state.workouts.length > 0) ||
      (Array.isArray(state.meals) && state.meals.length > 0),
  );
}

export function migratePersistedState(
  persisted: unknown,
  version: number,
): Record<string, unknown> {
  const state = (persisted ?? {}) as Record<string, any>;
  // FUNC-38: a missing/non-numeric version is version 0 (the
  // storage guard normalizes the envelope, this is the belt);
  // a FUTURE version passes through untouched — this build must
  // not strip fields it does not know (the storage guard also
  // refuses the rewrite, so the blob survives for the newer build).
  if (typeof version !== 'number' || !Number.isFinite(version)) version = 0;
  if (version > PERSIST_VERSION) return { ...state };
  const next: Record<string, any> = { ...state };

  if (state.uiPreferences && typeof state.uiPreferences === 'object') {
    const merged: Record<string, unknown> = {
      ...DEFAULT_UI_PREFERENCES,
      ...(state.uiPreferences as Record<string, unknown>),
    };
    // UX redesign migration (persist v1 → v2): pre-redesign blobs never
    // carried a density key. Existing accounts keep the experience they
    // already have (Detailed). A stored valid density is always honored
    // — the check reads the STORED value, not the merged one, because
    // merging defaults first would mask the key's absence.
    const storedDensity = (state.uiPreferences as Record<string, unknown>).density;
    if (version < 2 && storedDensity !== 'simple' && storedDensity !== 'detailed') {
      merged.density = 'detailed';
    }
    // Simple-for-everyone migration (persist v2 → v3, owner's decision):
    // every existing account moves to Simple; Detailed stays one tap away
    // in Settings. LIMITATION, disclosed: the v2 migration assigned
    // Detailed unconditionally, so no flag distinguishes "user explicitly
    // chose Detailed" from "migration assigned Detailed" — this flips both.
    // No such flag is invented here; explicit per-section choices in
    // todayLayout are untouched by this migration.
    if (version < 3) {
      merged.density = 'simple';
    }
    next.uiPreferences = sanitizeUiPreferences(merged, blobHasUserData(state));
  }

  if (state.notificationPreferences && typeof state.notificationPreferences === 'object') {
    const defaults = DEFAULT_NOTIFICATION_PREFERENCES as unknown as Record<string, any>;
    const saved = state.notificationPreferences as Record<string, any>;
    const merged: Record<string, any> = { ...defaults, ...saved };
    for (const key of Object.keys(defaults)) {
      const d = defaults[key];
      const s = saved[key];
      if (d && typeof d === 'object' && !Array.isArray(d) && s && typeof s === 'object' && !Array.isArray(s)) {
        merged[key] = { ...d, ...s };
      }
    }
    next.notificationPreferences = merged;
  }

  if (state.streak && typeof state.streak === 'object') {
    next.streak = { ...getInitialStreakState(), ...state.streak };
  }

  if (state.xp && typeof state.xp === 'object') {
    next.xp = { ...getInitialXpState(), ...state.xp };
  }

  // §35 (Phase 4.6): the stored theme preference becomes one
  // themeMode. Legacy blobs carry (theme, hasCustomTheme): an
  // explicit choice migrates to that mode; anything else was
  // system-following and migrates to 'system' (its stored theme
  // was only a snapshot of the OS value). A valid stored
  // themeMode always wins. The legacy boolean is dropped.
  if (
    state.themeMode !== 'light' &&
    state.themeMode !== 'dark' &&
    state.themeMode !== 'system'
  ) {
    next.themeMode = themeModeFromLegacy(state.theme, state.hasCustomTheme);
  }
  if ('hasCustomTheme' in next) delete next.hasCustomTheme;
  // v1 scope (persist v3 → v4): Health Connect was removed before
  // Play launch. Strip its slices from old blobs so no stale device
  // summary or consent flag lingers; body-metric rows it synced are
  // user data and stay.
  if ('healthSummary' in next) delete next.healthSummary;
  if ('healthConnectLastSyncedAt' in next) delete next.healthConnectLastSyncedAt;
  // §26: the stored completion boolean is gone — completion is
  // derived from profile presence (selectHasCompletedOnboarding).
  if ('hasCompletedOnboarding' in next) delete next.hasCompletedOnboarding;

  // §23 (Phase 3.1): baselines become ONE field. Every pre-3.1
  // record encoded baseline only in its notes text (the flag was
  // never written); backfill the flag from that legacy encoding —
  // the same test the old dual readers used (flag OR notes) — so
  // the flag-only readers see exactly what the dual readers saw.
  if (Array.isArray(state.prs)) {
    let prsChanged = false;
    const mappedPrs = state.prs.map((pr: any) => {
      if (
        pr && typeof pr === 'object' && pr.isBaseline !== true &&
        typeof pr.notes === 'string' && pr.notes.includes('Baseline')
      ) {
        prsChanged = true;
        return { ...pr, isBaseline: true };
      }
      return pr;
    });
    // Reference-preserving: untouched collections pass through as
    // the SAME array (QA4-012 pins that contract for migrate).
    if (prsChanged) next.prs = mappedPrs;
  }

  // §17 (Phase 3.4): canonicalize persisted workout sets to the one
  // stored encoding (status only, legacy `completed` boolean
  // stripped, 'pending' never persists). Runs at EVERY version —
  // the normalizer is idempotent and resolution-preserving, so
  // already-canonical blobs pass through unchanged in meaning.
  // Reference-preserving at every level: a workout/exercise/set
  // that needs no change keeps its object identity.
  if (Array.isArray(state.workouts)) {
    let workoutsChanged = false;
    const mappedWorkouts = state.workouts.map((w: any) => {
      if (!w || !Array.isArray(w.exercises)) return w;
      let wChanged = false;
      const exercises = w.exercises.map((ex: any) => {
        if (!ex || !Array.isArray(ex.sets)) return ex;
        let exChanged = false;
        const sets = ex.sets.map((s: any) => {
          const n = normalizePersistedWorkoutSet(s);
          if (n !== s) exChanged = true;
          return n;
        });
        if (!exChanged) return ex;
        wChanged = true;
        return { ...ex, sets };
      });
      if (!wChanged) return w;
      workoutsChanged = true;
      return { ...w, exercises };
    });
    if (workoutsChanged) next.workouts = mappedWorkouts;
  }

  // §18 (Phase 3.3): schedule days become the kind union. Legacy
  // rows stored rest as kind: 'rest' and plans as a bare
  // id (or, older still, a plan NAME — the resolver's match rule);
  // convert both to `kind`, and REPAIR dangling plan references on
  // load: a plan ref that matches no planned workout (by id or by
  // name) is cleared to unassigned instead of being tolerated
  // forever. Reference-preserving when nothing changes.
  if (state.weeklySchedule && typeof state.weeklySchedule === 'object') {
    const planIds = new Set<string>();
    const planNames = new Set<string>();
    for (const p of Array.isArray(state.plannedWorkouts) ? state.plannedWorkouts : []) {
      if (p?.id) planIds.add(p.id);
      if (p?.name) planNames.add(String(p.name).toLowerCase());
    }
    let scheduleChanged = false;
    const mappedSchedule: Record<string, unknown> = {};
    for (const [day, cfg] of Object.entries(state.weeklySchedule as Record<string, any>)) {
      if (!cfg || typeof cfg !== 'object') {
        mappedSchedule[day] = cfg;
        continue;
      }
      const legacyId = cfg.workoutPlanId;
      if (cfg.kind === 'rest' || legacyId === 'rest') {
        if (cfg.kind === 'rest' && legacyId === undefined) {
          mappedSchedule[day] = cfg;
        } else {
          scheduleChanged = true;
          const { workoutPlanId: _dropped, ...restCfg } = cfg;
          mappedSchedule[day] = { ...restCfg, kind: 'rest' };
        }
      } else if (cfg.kind === 'plan' || (cfg.kind === undefined && typeof legacyId === 'string' && legacyId)) {
        const resolves =
          typeof legacyId === 'string' &&
          (planIds.has(legacyId) || planNames.has(legacyId.toLowerCase()));
        if (!resolves) {
          // Dangling: repair to unassigned (keep title/bodyParts).
          scheduleChanged = true;
          const { workoutPlanId: _dropped, kind: _droppedKind, ...restCfg } = cfg;
          mappedSchedule[day] = restCfg;
        } else if (cfg.kind === 'plan') {
          mappedSchedule[day] = cfg;
        } else {
          scheduleChanged = true;
          mappedSchedule[day] = { ...cfg, kind: 'plan' };
        }
      } else {
        mappedSchedule[day] = cfg;
      }
    }
    if (scheduleChanged) next.weeklySchedule = mappedSchedule;
  }

  return next;
}

/**
 * R1/DI-08 edit stamping. `stampNewRow` preserves an incoming stamp
 * (callers passing an already-stamped row) and stamps `now`
 * otherwise — for creates and full-list sets. `stampEditedRow`
 * always refreshes to `now` — a genuine edit IS the newest version
 * of the row. Undo/insert paths deliberately use NEITHER: they
 * restore old content, so the old stamp (or its absence) stays
 * honest, and the push gate + pull newest-wins decide against remote.
 */
export function stampNewRow<T extends { updatedAt?: string }>(row: T): T {
  return { ...row, updatedAt: row.updatedAt ?? new Date().toISOString() };
}

/**
 * §15 (Phase 3.3): the draft slot's autosave ownership rule. Two
 * autosave effects write the one slot (live session screen, logger
 * modal); an autosave may write only when the slot is empty, holds
 * the SAME session (sessionStartTime identity), or holds a session
 * that was last saved BEFORE this session began (an explicit newer
 * start supersedes). A stale editor holding an older session must
 * never silently overwrite a newer draft. Explicit user actions
 * (Start, Resume, Discard/Undo) bypass this — they call
 * saveWorkoutDraft directly, on purpose.
 */
export function shouldAutosaveDraft(
  current: ActiveWorkoutDraft | null | undefined,
  sessionStartTime: number | undefined,
): boolean {
  if (!current) return true;
  if (sessionStartTime === undefined) return false;
  if (current.sessionStartTime === sessionStartTime) return true;
  const slotSavedAt = Date.parse(current.savedAt || '');
  return Number.isFinite(slotSavedAt) && sessionStartTime > slotSavedAt;
}

/** §15: a draft older than 12h is stale — resuming it is a decision
 *  the user makes at a prompt, not a silent restore. */
export const DRAFT_STALE_AGE_MS = 12 * 60 * 60 * 1000;

/** FUNC-14: a draft holds logged work the user would lose if a new
 *  session silently overwrote the slot. Draft semantics: typed reps
 *  alone are not logged work. */
export function draftHasLoggedWork(
  draft: ActiveWorkoutDraft | null | undefined,
): boolean {
  if (!draft) return false;
  return (draft.exercises || []).some((e) =>
    (e.sets || []).some((s) => isActiveSetCompleted(s) || s.status === 'skipped'),
  );
}

/** FUNC-14: starting `incomingPlanId` must ask before replacing the
 *  draft slot when the existing draft has logged work from a
 *  DIFFERENT session. Same-plan start is a resume, never a discard. */
export function draftNeedsReplaceConfirm(
  draft: ActiveWorkoutDraft | null | undefined,
  incomingPlanId: string | null | undefined,
): boolean {
  if (!draftHasLoggedWork(draft)) return false;
  const existingPlanId = draft!.startedFromPlanId || draft!.planId || null;
  return !(incomingPlanId && existingPlanId && incomingPlanId === existingPlanId);
}

/** FUNC-13: autosave-worthy content — logged work, or a pre-first-set
 *  edit that deviates from the prescription (entered/changed load,
 *  reps, or RPE). A pristine template (prefilled prescriptions,
 *  nothing attempted) is NOT meaningful: autosaving it created
 *  phantom in-progress banners, and un-completing all work must
 *  clear the draft instead of resurrecting it. */
export function draftExercisesHaveMeaningfulContent(
  exercises: WorkoutExercise[] | null | undefined,
): boolean {
  if (!exercises) return false;
  return exercises.some((e) =>
    (e.sets || []).some((s) => {
      if (isActiveSetCompleted(s) || s.status === 'skipped') return true;
      const hasPrescription =
        s.prescribedWeight !== undefined ||
        s.prescribedReps !== undefined ||
        s.prescribedRpe !== undefined;
      if (!hasPrescription) {
        return typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight > 0;
      }
      return (
        (s.prescribedWeight !== undefined && s.weight !== s.prescribedWeight) ||
        (s.prescribedReps !== undefined && s.reps !== s.prescribedReps) ||
        (s.prescribedRpe !== undefined && s.rpe !== s.prescribedRpe)
      );
    }),
  );
}

export function isStaleDraft(
  draft: ActiveWorkoutDraft | null | undefined,
  nowMs: number,
): boolean {
  if (!draft) return false;
  const savedAt = Date.parse(draft.savedAt || '');
  return Number.isFinite(savedAt) && nowMs - savedAt > DRAFT_STALE_AGE_MS;
}

/**
 * P2-F5: what a Home "Start" tap may do with an existing draft.
 * Plan IDs recur weekly, so same-plan is NOT automatically a
 * resume: Monday's half-logged Push must not silently resume (and
 * backdate) when today's Push is started, and tapping Start must
 * never refresh savedAt — that defeated the 12h stale prompt
 * forever. Silent resume is only for a same-plan draft from TODAY
 * that is not stale; a same-plan draft that is stale, from another
 * day, or undated routes through the stale-resume confirm; a
 * different plan with logged work keeps the FUNC-14 replace
 * confirm; anything without logged work starts fresh.
 */
export type HomeStartDraftAction =
  | 'resume'
  | 'stale-confirm'
  | 'replace-confirm'
  | 'start-fresh';

export function homeStartDraftAction(
  draft: ActiveWorkoutDraft | null | undefined,
  incomingPlanId: string | null | undefined,
  nowMs: number,
  todayStr: string,
): HomeStartDraftAction {
  if (!incomingPlanId || !draftHasLoggedWork(draft)) return 'start-fresh';
  const existingPlanId = draft!.startedFromPlanId || draft!.planId || null;
  if (existingPlanId !== incomingPlanId) return 'replace-confirm';
  if (isStaleDraft(draft, nowMs)) return 'stale-confirm';
  // Same plan, young, but not today's session (or undated): the
  // session date would backdate the finished workout — ask.
  if (draft!.date !== todayStr) return 'stale-confirm';
  return 'resume';
}

export function stampEditedRow<T>(row: T): T & { updatedAt: string } {
  return { ...row, updatedAt: new Date().toISOString() };
}

/**
 * Sync convergence S1/S2: record WHEN tombstones were created, so
 * sync can order a deletion against another device's edit of the
 * same record (newer wins — see resolveDeleteVsEdit in
 * supabase/reconcile.ts). Stamps live in the persisted
 * `tombstoneStamps` map keyed `${collection}:${id}` (collection =
 * the sync table name). Only delete actions stamp; consumers look
 * stamps up ONLY for ids currently in a tombstone array, so a stale
 * stamp left behind by an undo/re-add can never resurrect a delete.
 */
export function stampTombstoneDeletes(
  stamps: Record<string, string> | undefined,
  collection: TombstoneCollection,
  ids: string[],
): Record<string, string> {
  if (ids.length === 0) return stamps || {};
  const at = new Date().toISOString();
  const next = { ...(stamps || {}) };
  for (const id of ids) next[tombstoneStampKey(collection, id)] = at;
  return next;
}

/**
 * FUNC-57: undo/insert index clamp. A NaN index used to splice at
 * 0 (Math.min(NaN, len) is NaN, splice(NaN) inserts at the head) —
 * a restored row silently jumped to the front of history. A
 * non-finite index now appends; finite indexes clamp as before.
 */
export function clampInsertIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) return length;
  return Math.max(0, Math.min(Math.floor(index), length));
}

/**
 * FUNC-57: derived decisions/policy after a history change
 * (delete / update / insert of a workout). Decisions were only
 * ever generated by addWorkout, so deleting or editing the session
 * a decision was derived from left the stale prescription — and
 * its policy record — standing. For each affected exercise the
 * decision is regenerated from the REMAINING history (or dropped
 * when no history remains); policy records anchored to a removed/
 * edited workout id (the id embeds `_w_<workoutId>_`) are pruned
 * with their applications, since their evidence no longer exists
 * as evaluated. Pure over the slices it reads.
 */
export function recomputeDerivedDecisions(
  state: {
    workouts: WorkoutEntry[];
    trainingDecisions: Record<string, TrainingDecision>;
    decisionsLedgerHistory: TrainingDecision[];
    policyDecisionRecords: Record<string, any>;
    policyDecisionsLedgerHistory: any[];
    policyDecisionApplications: any[];
    profile?: { unit?: string } | null;
    goals?: AthleteGoal[];
  },
  exerciseNames: string[],
  staleWorkoutId?: string,
): {
  trainingDecisions: Record<string, TrainingDecision>;
  decisionsLedgerHistory: TrainingDecision[];
  policyDecisionRecords: Record<string, any>;
  policyDecisionsLedgerHistory: any[];
  policyDecisionApplications: any[];
} {
  const trainingDecisions = { ...state.trainingDecisions };
  let decisionsLedgerHistory = [...state.decisionsLedgerHistory];
  const unit = state.profile?.unit === 'lbs' ? 'lbs' : 'kg';
  for (const name of exerciseNames) {
    if (!name) continue;
    const existingKey = Object.keys(trainingDecisions).find(
      (k) => k.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    const regenerated = generateTrainingDecision(
      name,
      state.workouts,
      unit,
      8.0,
      state.goals,
    );
    if (existingKey && existingKey !== regenerated?.exerciseName) {
      delete trainingDecisions[existingKey];
    }
    if (regenerated) {
      trainingDecisions[regenerated.exerciseName] = regenerated;
      decisionsLedgerHistory = [
        regenerated,
        ...decisionsLedgerHistory.filter((d) => d.id !== regenerated.id),
      ].slice(0, 50);
    }
  }
  let policyDecisionRecords = state.policyDecisionRecords;
  let policyDecisionsLedgerHistory = state.policyDecisionsLedgerHistory;
  let policyDecisionApplications = state.policyDecisionApplications;
  if (staleWorkoutId) {
    const anchor = `_w_${staleWorkoutId}_`;
    const prunedIds = new Set(
      Object.values(policyDecisionRecords)
        .filter((r: any) => typeof r?.id === 'string' && r.id.includes(anchor))
        .map((r: any) => r.id as string),
    );
    for (const r of policyDecisionsLedgerHistory) {
      if (typeof r?.id === 'string' && r.id.includes(anchor)) prunedIds.add(r.id);
    }
    if (prunedIds.size > 0) {
      policyDecisionRecords = Object.fromEntries(
        Object.entries(policyDecisionRecords).filter(([id]) => !prunedIds.has(id)),
      );
      policyDecisionsLedgerHistory = policyDecisionsLedgerHistory.filter(
        (r: any) => !prunedIds.has(r?.id),
      );
      policyDecisionApplications = policyDecisionApplications.filter(
        (a: any) => !prunedIds.has(a?.decisionId),
      );
    }
  }
  return {
    trainingDecisions,
    decisionsLedgerHistory,
    policyDecisionRecords,
    policyDecisionsLedgerHistory,
    policyDecisionApplications,
  };
}

/** Drop stamps for tombstones sync has confirmed (or an edit has beaten). */
export function clearTombstoneStamps(
  stamps: Record<string, string> | undefined,
  collection: TombstoneCollection,
  ids: string[],
): Record<string, string> {
  if (!stamps || ids.length === 0) return stamps || {};
  const next = { ...stamps };
  for (const id of ids) delete next[tombstoneStampKey(collection, id)];
  return next;
}

// ─────────────────────────────────────────────────────────────────────────────
// The ONE deletion API (Phase 1.6, §10).
//
// Before: five deletedX arrays (+ legacy lists), each mutated inline
// at every delete/restore site with the same dedupe-append / filter
// pattern re-typed per action — free to drift, and free to leave a
// live row and its tombstone coexisting (an illegal state the sync
// engine then has to guess about). The persisted SHAPE is unchanged
// (the same five arrays + the stamp map); what changed is that the
// mutations route through the two transitions below, and the
// invariant is a pure function anyone can assert:
//
//   INVARIANT: no id is ever in a live list and its tombstone list
//   at the same time. findLiveTombstoneOverlaps must return [] for
//   every reachable store state.
// ─────────────────────────────────────────────────────────────────────────────

export const DELETED_LIST_KEY_BY_COLLECTION = {
  workouts: 'deletedWorkoutIds',
  meals: 'deletedMealIds',
  body_metrics: 'deletedBodyMetricIds',
  planned_workouts: 'deletedPlanIds',
  personal_records: 'deletedPrIds',
} as const satisfies Record<TombstoneCollection, string>;

export const LIVE_LIST_KEY_BY_COLLECTION = {
  workouts: 'workouts',
  meals: 'meals',
  body_metrics: 'bodyMetrics',
  planned_workouts: 'plannedWorkouts',
  personal_records: 'prs',
} as const satisfies Record<TombstoneCollection, string>;

export type TombstoneListKey =
  (typeof DELETED_LIST_KEY_BY_COLLECTION)[TombstoneCollection];

/** The slice of state the deletion transitions read and produce. */
export interface TombstoneListsState {
  deletedWorkoutIds?: string[];
  deletedMealIds?: string[];
  deletedBodyMetricIds?: string[];
  deletedPlanIds?: string[];
  deletedPrIds?: string[];
  tombstoneStamps?: Record<string, string>;
}

/** Record deletions: add the ids (deduped) + stamp them. Returns the partial to spread into set(). */
export function applyDeletionToState(
  state: TombstoneListsState,
  collection: TombstoneCollection,
  ids: string[],
): Partial<Record<TombstoneListKey, string[]>> & { tombstoneStamps: Record<string, string> } {
  const key = DELETED_LIST_KEY_BY_COLLECTION[collection];
  const next = [...(state[key] || [])];
  for (const id of ids) {
    if (!next.includes(id)) next.push(id);
  }
  return {
    [key]: next,
    tombstoneStamps: stampTombstoneDeletes(state.tombstoneStamps, collection, ids),
  } as Partial<Record<TombstoneListKey, string[]>> & { tombstoneStamps: Record<string, string> };
}

/** Undo deletions: remove the ids AND their stamps. Returns the partial to spread into set(). */
export function applyRestoreToState(
  state: TombstoneListsState,
  collection: TombstoneCollection,
  ids: string[],
): Partial<Record<TombstoneListKey, string[]>> & { tombstoneStamps: Record<string, string> } {
  const key = DELETED_LIST_KEY_BY_COLLECTION[collection];
  const idSet = new Set(ids);
  return {
    [key]: (state[key] || []).filter((d) => !idSet.has(d)),
    tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, collection, ids),
  } as Partial<Record<TombstoneListKey, string[]>> & { tombstoneStamps: Record<string, string> };
}

/** The §10 invariant, pure: ids that are live AND tombstoned at once. Must always be []. */
export function findLiveTombstoneOverlaps(state: {
  workouts?: { id: string }[];
  meals?: { id: string }[];
  bodyMetrics?: { id: string }[];
  plannedWorkouts?: { id: string }[];
  prs?: { id: string }[];
} & TombstoneListsState): { collection: TombstoneCollection; id: string }[] {
  const overlaps: { collection: TombstoneCollection; id: string }[] = [];
  for (const collection of Object.keys(DELETED_LIST_KEY_BY_COLLECTION) as TombstoneCollection[]) {
    const live = new Set(
      (state[LIVE_LIST_KEY_BY_COLLECTION[collection]] || []).map((r) => r.id),
    );
    for (const id of state[DELETED_LIST_KEY_BY_COLLECTION[collection]] || []) {
      if (live.has(id)) overlaps.push({ collection, id });
    }
  }
  return overlaps;
}

/** §35 helpers: the OS theme right now ('dark' when unknown). */
function systemThemeNow(): Theme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'dark';
}

/** §35: paint the resolved theme onto the document. */
function applyThemeToDocument(theme: Theme): void {
  if (typeof document === 'undefined') return;
  if (theme === 'dark') {
    document.documentElement.classList.add('dark');
    document.documentElement.classList.remove('light');
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
    document.documentElement.setAttribute('data-theme', 'light');
  }
}

/**
 * §35: the pre-paint boot keys theme-init.js reads. ascend_theme
 * holds the RESOLVED theme (a paint cache), ascend_theme_mode the
 * stored preference; the legacy custom flag is still written so
 * a cached older boot script keeps working for one release.
 */
function writeThemeBootKeys(mode: ThemeMode, resolved: Theme): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem('ascend_theme', resolved);
    localStorage.setItem('ascend_theme_mode', mode);
    localStorage.setItem('ascend_has_custom_theme', mode === 'system' ? 'false' : 'true');
  } catch {}
}

/**
 * §26: onboarding completion is DERIVED, never stored. The entry
 * gate has always keyed on profile presence (the profile is
 * staged locally through onboarding and committed only at
 * completion — see Onboarding.tsx), so profile presence IS the
 * completion fact. The old parallel boolean was written at ~10
 * sites and could disagree with the profile it described; every
 * writer set it in the same action that set or nulled the
 * profile, so the derivation is exactly equivalent.
 */
export function selectHasCompletedOnboarding(state: {
  profile: UserProfile | null;
}): boolean {
  return state.profile != null;
}

export function partializeAppState(state: AppState): Record<string, unknown> {
  return {
  profile: state.profile,
  prs: state.prs,
  workouts: state.workouts,
  meals: state.meals,
  bodyMetrics: state.bodyMetrics,
  // §35: only the MODE persists. The resolved theme is runtime
  // state, re-derived on load (theme-init.js paints pre-hydration;
  // the page effect + onRehydrate reconcile the store).
  themeMode: state.themeMode,
  prTargets: state.prTargets,
  macroGoals: state.macroGoals,
  // N1/N3 (bug program Phase 2): goal provenance preferences + the
  // local recompute diagnostics log persist with the rest of the
  // state (they are not part of the sync payload — device-local).
  autoRecalculateGoals: state.autoRecalculateGoals,
  goalRecalcPromptSeen: state.goalRecalcPromptSeen,
  goalDiagnostics: state.goalDiagnostics,
  plannedWorkouts: state.plannedWorkouts,
  customExerciseMuscles: state.customExerciseMuscles,
  deletedPlanIds: state.deletedPlanIds,
  deletedPrIds: state.deletedPrIds,
  deletedWorkoutIds: state.deletedWorkoutIds,
  deletedMealIds: state.deletedMealIds,
  deletedBodyMetricIds: state.deletedBodyMetricIds,
  tombstoneStamps: state.tombstoneStamps,
  userPortionPreferences: state.userPortionPreferences,
  favoriteFoods: state.favoriteFoods,
  customFoods: state.customFoods,
  mealDayKinds: state.mealDayKinds,
  waterLogs: state.waterLogs,
  waterBatches: state.waterBatches,
  hydrationConfig: state.hydrationConfig,
  creatineLogs: state.creatineLogs,
  creatineConfig: state.creatineConfig,
  creatineSupply: state.creatineSupply,
  dayTypeOverrides: state.dayTypeOverrides,
  gymLogs: state.gymLogs,
  trainingProfile: state.trainingProfile,
  trainingDecisions: state.trainingDecisions,
  decisionsLedgerHistory: state.decisionsLedgerHistory,
  lifterProfile: state.lifterProfile,
  athleteModel: state.athleteModel,
  coachBlocks: state.coachBlocks,
  weeklyReviews: state.weeklyReviews,
  notificationPreferences: state.notificationPreferences,
  uiPreferences: state.uiPreferences,
  xp: state.xp,
  streak: state.streak,
  challenges: state.challenges,
  friendChallenges: state.friendChallenges,
  runProgram: state.runProgram,
  coach: state.coach,
  dailyCheckins: state.dailyCheckins,
  policyDecisionRecords: state.policyDecisionRecords,
  policyDecisionsLedgerHistory: state.policyDecisionsLedgerHistory,
  policyDecisionApplications: state.policyDecisionApplications,
  goals: state.goals,
  userMode: state.userMode,
  weeklySchedule: state.weeklySchedule,
  activeWorkoutDraft: state.activeWorkoutDraft,
  lastActiveTab: state.lastActiveTab,
  lastProgressSubTab: state.lastProgressSubTab,
  lastTrainSubTab: state.lastTrainSubTab,
  };
}

/**
 * QA4A-004: the main persist blob's writes used to fail SILENTLY. The
 * blob grows ~1.2–1.5 MB/yr for a heavy user against a shared ~5–10 MB
 * origin quota; once setItem starts throwing QuotaExceededError, every
 * change keeps working in memory but nothing survives a reload — and
 * the user was never told. This adapter mirrors the emergency-snapshot
 * pattern (see getSnapshotWriteFailed below): a failed write flips a
 * health flag instead of escaping or vanishing, a later successful
 * write clears it, and the Data Vault surfaces the flag with the remedy
 * (export a backup / free up space). No data is ever pruned here —
 * in-memory state stays fully usable for the session.
 */
let mainStoreWriteFailed = false;
export function getMainStoreWriteFailed(): boolean {
  return mainStoreWriteFailed;
}

// FUNC-3: reads validate the persist envelope; a corrupt blob is
// quarantined verbatim and boot proceeds from defaults + disaster
// recovery instead of hasHydrated stuck false and the first set()
// overwriting the only copy of the user's data.
// FUNC-38: version guard outside the quarantine adapter — a
// missing version normalizes to 0 so migrate runs; a future
// version backs up verbatim and blocks writes (see
// persist-sanitize) instead of being silently downgraded.
const guardedMainStoreStorage = withPersistVersionGuard(
  withCorruptBlobQuarantine({
  getItem: (name) => {
    // SSR/prerender: no storage exists — that is not a failure.
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(name);
    } catch {
      // Storage blocked/unavailable — behave as "nothing stored" so
      // rehydration falls back to defaults instead of crashing boot.
      return null;
    }
  },
  setItem: (name, value) => {
    // SSR/prerender: nothing to write to, and NOT a quota failure —
    // the health flag must only flip on a real failed write.
    if (typeof localStorage === 'undefined') return;
    // QA4-010: cross-tab guard — a follower tab (ASCEND open in another
    // tab) must not overwrite the leader's blob. Suppression here is
    // deliberate, not a write failure, so the health flag stays untouched.
    try {
      if (getTabLeaderGuard()?.shouldSuppressWrites()) return;
    } catch {
      // The guard must never break persistence.
    }
    // Preview-fix B1b: the in-memory flag lags a takeover until the
    // next heartbeat tick or BroadcastChannel message, but takeOver()
    // writes the leader record synchronously — a fresh other-owned
    // record is already proof this tab must not overwrite the new
    // leader's blob, even before its own flag catches up.
    try {
      if (getTabLeaderGuard()?.isOtherLeaderActive()) return;
    } catch {
      // The guard must never break persistence.
    }
    try {
      localStorage.setItem(name, value);
      mainStoreWriteFailed = false;
    } catch (err) {
      mainStoreWriteFailed = true;
      if (typeof console !== 'undefined') {
        console.warn(
          '[ascend] Main store persist write failed (storage quota?). Changes will not survive a restart until space frees up.',
          err
        );
      }
      // Deliberately swallowed: the write failure must never break the
      // state update that triggered it. It is surfaced via
      // getMainStoreWriteFailed()/getStorageWriteFailed().
    }
  },
  removeItem: (name) => {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.removeItem(name);
    } catch {
      // Nothing to surface: a failed remove leaves stale data behind,
      // it does not lose new data.
    }
  },
  }),
  PERSIST_VERSION,
);
export const mainStoreStorage: StateStorage = guardedMainStoreStorage;

/**
 * P3-C1: true while the on-disk blob is from a NEWER build and
 * writes to it are refused (future-version guard). Save paths and
 * the banner read this so a blocked save is never toasted as saved.
 */
export function isMainStoreWriteBlocked(): boolean {
  try {
    return guardedMainStoreStorage.isWriteBlocked('ascend_store');
  } catch {
    return false;
  }
}

// PERF-3: debounced persist — zustand hands the value OBJECT to
// this storage (no createJSONStorage), so both JSON.stringify and
// the localStorage write move off the interaction path. Trailing
// 400 ms / max-wait 2 s; flush on pagehide/visibility-hidden and on
// critical actions (addWorkout, importAllData); cancel on purge /
// direct-blob import so a pending write can never resurrect data.
export const mainStorePersist = createDebouncedPersistStorage<{
  state: Record<string, unknown>;
  version?: number;
}>(
  // mainStoreStorage is synchronous by construction (localStorage);
  // StateStorage's type also allows async implementations.
  mainStoreStorage as {
    getItem: (name: string) => string | null;
    setItem: (name: string, value: string) => void;
    removeItem: (name: string) => void;
  },
  {
    // B1b class: a pending write whose chain began before a purge
    // (marker key PURGE_MARKER_KEY, defined below) must abort at
    // flush — this tab may have reclaimed leadership since, and
    // the pending value predates the reset. P2-F9: judged from
    // firstPendingAt, not the last edit, so continued editing in a
    // tab that missed purge convergence cannot refresh pre-purge
    // state past the marker. Chains begun after the marker carry
    // post-purge state and proceed.
    shouldAbortWrite: (firstPendingAt) => {
      try {
        if (typeof localStorage === 'undefined') return false;
        const marker = Number(localStorage.getItem('ascend_purge_at'));
        return !!marker && marker >= firstPendingAt;
      } catch {
        return true;
      }
    },
    // P2-F9: mirror mainStoreStorage's leader suppression so a
    // flush that would be suppressed keeps its pending value for
    // the takeover decision instead of dropping the edit. The
    // underlying adapter still re-checks before writing.
    isWriteSuppressed: () => {
      try {
        const guard = getTabLeaderGuard();
        return !!guard && (guard.shouldSuppressWrites() || guard.isOtherLeaderActive());
      } catch {
        return false;
      }
    },
  },
);
registerMainStorePersist(mainStorePersist);
export { flushMainStorePersist };
installPersistFlushTriggers();

/**
 * Fresh-history slate shared by Start fresh and logout-to-onboarding:
 * every live slice a new profile must NOT silently inherit (FND-06).
 * Profile / onboarding / tab fields are NOT in here — callers set
 * those themselves (Start fresh builds a default profile and lands on
 * Today; logout leaves profile null so onboarding renders).
 */
export function buildFreshHistoryState(): Partial<AppState> {
  return {
    prs: [],
    workouts: [],
    meals: [],
    bodyMetrics: [],
    prTargets: {},
    macroGoals: null,
    autoRecalculateGoals: true,
    goalRecalcPromptSeen: false,
    goalDiagnostics: [],
    plannedWorkouts: [],
    favoriteFoods: DEFAULT_FAVORITE_FOODS,
    customFoods: [],
    mealDayKinds: {},
    waterLogs: {},
    waterBatches: {},
    hydrationConfig: DEFAULT_HYDRATION_CONFIG,
    creatineLogs: {},
    creatineConfig: DEFAULT_CREATINE_CONFIG,
    creatineSupply: DEFAULT_CREATINE_SUPPLY,
    dayTypeOverrides: {},
    trainingProfile: DEFAULT_AI_TRAINING_PROFILE,
    trainingDecisions: {},
    decisionsLedgerHistory: [],
    lifterProfile: null,
    athleteModel: null,
    coachBlocks: getInitialCoachBlocksState(),
    weeklyReviews: [],
    policyDecisionRecords: {},
    policyDecisionsLedgerHistory: [],
    policyDecisionApplications: [],
    weeklySchedule: {
      monday: { kind: 'rest' },
      tuesday: { kind: 'rest' },
      wednesday: { kind: 'rest' },
      thursday: { kind: 'rest' },
      friday: { kind: 'rest' },
      saturday: { kind: 'rest' },
      sunday: { kind: 'rest' },
    },
    deletedPlanIds: [],
    deletedPrIds: [],
    deletedWorkoutIds: [],
    deletedMealIds: [],
    deletedBodyMetricIds: [],
    tombstoneStamps: {},
    dailyCheckins: {},
    coach: getInitialCoachState(),
    goals: [],
    activeWorkoutDraft: null,
    // Gauntlet DI-06: these account-attributable slices were missing from
    // the fresh slate, so Start-fresh / logout-to-onboarding / account
    // switch left the previous user's XP, streak, challenges, run
    // program, gym logs, portion preferences and custom muscles behind.
    // Device-level preferences (theme, language, density, today layout,
    // notification prefs, ui prefs) are deliberately NOT reset here.
    xp: getInitialXpState(),
    streak: getInitialStreakXState(),
    challenges: getInitialChallengesXState(),
    friendChallenges: getInitialFriendChallengesState(),
    runProgram: null,
    gymLogs: {},
    userPortionPreferences: {},
    customExerciseMuscles: {},
  };
}

export const useAppStore = create<AppState>()(
  persist<AppState, [], [], Record<string, unknown>>(
    (set, get) => ({
      profile: null,
      prs: [],
      workouts: [],
      meals: [],
      bodyMetrics: [],
      // Progress photos stay in memory only — they are persisted separately
      // (see PROGRESS_PHOTOS_KEY) so startup never parses base64 dataURLs.
      // Initialized from disk synchronously on the client; the rehydration
      // callback below must NOT clear this (partialize excludes photos, so
      // the persisted state never overwrites them).
      progressPhotos: typeof localStorage !== 'undefined' ? loadProgressPhotosFromDisk() : [],
      theme: 'dark',
      themeMode: 'system',
      prTargets: {},
      macroGoals: null,
      autoRecalculateGoals: true,
      goalRecalcPromptSeen: false,
      goalDiagnostics: [],
      plannedWorkouts: [],
      customExerciseMuscles: {},
      setCustomExerciseMuscle: (name, muscle) => {
        registerCustomExerciseMuscle(name, muscle);
        set((state) => ({
          customExerciseMuscles: {
            ...state.customExerciseMuscles,
            [name.trim().toLowerCase()]: muscle,
          },
        }));
      },
      deletedPlanIds: [],
      deletedPrIds: [],
      deletedWorkoutIds: [],
      deletedMealIds: [],
      deletedBodyMetricIds: [],
      tombstoneStamps: {},
      clearDeletedPrIds: (ids) => set((state) => ({
        deletedPrIds: (state.deletedPrIds || []).filter((d) => !ids.includes(d)),
        tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, 'personal_records', ids),
      })),
      clearDeletedWorkoutIds: (ids) => set((state) => ({
        deletedWorkoutIds: (state.deletedWorkoutIds || []).filter((d) => !ids.includes(d)),
        tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, 'workouts', ids),
      })),
      clearDeletedMealIds: (ids) => set((state) => ({
        deletedMealIds: (state.deletedMealIds || []).filter((d) => !ids.includes(d)),
        tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, 'meals', ids),
      })),
      clearDeletedBodyMetricIds: (ids) => set((state) => ({
        deletedBodyMetricIds: (state.deletedBodyMetricIds || []).filter((d) => !ids.includes(d)),
        tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, 'body_metrics', ids),
      })),
      favoriteFoods: DEFAULT_FAVORITE_FOODS,
      customFoods: [],
      mealDayKinds: {},
      _hasHydrated: false,

      // Athlete Multi-Goal Selection
      goals: [],
      setGoals: (goals) => set((state) => {
        const nextGoals = goals && goals.length > 0 ? [...goals] : [...DEFAULT_GOALS];
        return {
          goals: nextGoals,
          profile: state.profile
            ? { ...state.profile, goals: nextGoals, updatedAt: new Date().toISOString() }
            : null,
        };
      }),
      toggleGoal: (goal) => set((state) => {
        const current: AthleteGoal[] = state.goals && state.goals.length > 0 ? state.goals : [...DEFAULT_GOALS];
        const exists = current.includes(goal);
        let next: AthleteGoal[];
        if (exists) {
          next = current.length > 1 ? current.filter((g) => g !== goal) : current;
        } else {
          next = [...current, goal];
        }
        return {
          goals: next,
          profile: state.profile
            ? { ...state.profile, goals: next, updatedAt: new Date().toISOString() }
            : null,
        };
      }),

      // Athlete Experience Mode (Beginner vs Advanced)
      userMode: 'beginner',
      setUserMode: (userMode) => set({ userMode }),
      toggleUserMode: () => set((state) => ({ userMode: state.userMode === 'beginner' ? 'advanced' : 'beginner' })),

      // Weekly Workout Schedule & Body Parts
      weeklySchedule: {
        monday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        tuesday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        wednesday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        thursday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        friday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        saturday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
        sunday: { kind: 'rest', customTitle: 'Rest Day', bodyParts: [] },
      },
      setWeeklySchedule: (weeklySchedule) => set((state) => ({
        weeklySchedule,
        notificationPreferences: syncWorkoutReminderDays(weeklySchedule, state.notificationPreferences, state.plannedWorkouts),
      })),
      setDaySchedule: (day, config) => set((state) => {
        const weeklySchedule = {
          ...state.weeklySchedule,
          [day]: config,
        };
        return {
          weeklySchedule,
          notificationPreferences: syncWorkoutReminderDays(weeklySchedule, state.notificationPreferences, state.plannedWorkouts),
        };
      }),

      // Active workout persistence
      activeWorkoutDraft: null,

      // Portion Preferences
      userPortionPreferences: {},

      // Notification Preferences — loaded from localStorage if present
      notificationPreferences: (() => {
        try {
          if (typeof localStorage !== 'undefined') {
            const saved = localStorage.getItem('ascend_notification_prefs');
            if (saved) return JSON.parse(saved);
          }
        } catch {}
        return DEFAULT_NOTIFICATION_PREFERENCES;
      })(),
      setNotificationPreferences: (prefs) => set(() => ({
        notificationPreferences: prefs,
      })),

      // XP System
      xp: getInitialXpState(),
      awardXpEvents: (events) => {
        const state = get();
        // Gamification OFF means OFF: no silent XP accrual in the
        // background while every XP surface is hidden.
        if (state.uiPreferences && state.uiPreferences.gamificationEnabled === false) {
          return { leveledUp: false, newLevel: 1, awarded: 0 };
        }
        const result = awardXp(
          events,
          state.xp.totalXp,
          state.xp.awardedIds,
          state.xp.compactedAwardedHashes ?? [],
        );
        set(() => ({
          xp: {
            totalXp: result.newTotal,
            awardedIds: result.awardedIds,
            compactedAwardedHashes: result.compactedAwardedHashes,
          },
        }));
        return { leveledUp: result.leveledUp, newLevel: result.newLevel, awarded: result.awarded };
      },

      // Streak System
      streak: getInitialStreakXState(),
      refreshStreak: () => {
        const state = get();
        const refreshed = refreshFreezeWeek(state.streak);
        const activeDays = buildActiveDays(state.workouts, state.meals);
        const result = calculateStreak({ dailyActivity: activeDays, freezesAvailable: refreshed.freezesAvailable });
        // QA4-011 guard: calculateStreak is a pure function of history,
        // so after a Monday refill it would happily consume the FRESH
        // freeze for the SAME missed day a previous freeze already
        // bridged. A freeze covers a given calendar day at most once —
        // if this miss is already the persisted freezeAppliedTo, the
        // bridge stands and no new freeze is consumed.
        const effective =
          result.freezeConsumed &&
          result.freezeAppliedTo &&
          refreshed.freezeAppliedTo === result.freezeAppliedTo
            ? { ...result, freezeConsumed: false, freezesAvailable: refreshed.freezesAvailable }
            : result;
        const next = applyStreakResult(refreshed, effective);
        // Skip the write entirely when nothing changed — refreshStreak
        // runs on app start, day rollover and every workout log, and a
        // no-op set would still churn persist + subscribers.
        const prev = state.streak;
        if (
          prev.freezesAvailable === next.freezesAvailable &&
          prev.freezesUsedThisWeek === next.freezesUsedThisWeek &&
          prev.weekStart === next.weekStart &&
          prev.longestStreak === next.longestStreak &&
          prev.freezeAppliedTo === next.freezeAppliedTo
        ) {
          return;
        }
        set(() => ({ streak: next }));
      },

      // UI Customization
      uiPreferences: { ...DEFAULT_UI_PREFERENCES },
      setUiPreferences: (patch) => set((state) => {
        const merged = { ...state.uiPreferences, ...patch };
        // §35: accent writes are validated at this boundary with
        // the same rule the blob sanitizer uses — an invalid
        // custom hex is never stored as 'custom' (it falls back
        // to vermilion, visibly, instead of resolveAccentVariant
        // silently rendering vermilion under a 'custom' label).
        if ('accentTheme' in patch || 'customAccentHex' in patch) {
          const accent = resolveAccentWrite(merged.accentTheme, merged.customAccentHex);
          merged.accentTheme = accent.accentTheme as typeof merged.accentTheme;
          merged.customAccentHex = accent.customAccentHex;
        }
        return { uiPreferences: merged };
      }),

      // Navigation persistence (refresh/relaunch restores the last tab)
      lastActiveTab: 'home',
      lastProgressSubTab: 'overview',
      lastTrainSubTab: 'plans',
      setLastActiveTab: (tab, progressSubTab) => set((state) => ({
        lastActiveTab: tab,
        lastProgressSubTab: progressSubTab !== undefined ? progressSubTab : state.lastProgressSubTab,
      })),
      setLastTrainSubTab: (lastTrainSubTab) => set({ lastTrainSubTab }),

      // Challenges
      challenges: getInitialChallengesXState(),
      optInChallenge: (key) => set((state) => ({
        challenges: {
          instances: {
            ...state.challenges.instances,
            [key]: { ...(state.challenges.instances[key] || { optedIn: false, dismissed: false, rewardGranted: false }), optedIn: true },
          },
        },
      })),
      optOutChallenge: (key) => set((state) => ({
        challenges: {
          instances: {
            ...state.challenges.instances,
            [key]: { ...(state.challenges.instances[key] || { optedIn: false, dismissed: false, rewardGranted: false }), optedIn: false },
          },
        },
      })),
      dismissChallenge: (key) => set((state) => ({
        challenges: {
          instances: {
            ...state.challenges.instances,
            [key]: { ...(state.challenges.instances[key] || { optedIn: false, dismissed: false, rewardGranted: false }), dismissed: true },
          },
        },
      })),
      grantChallengeReward: (key) => set((state) => ({
        challenges: {
          instances: {
            ...state.challenges.instances,
            [key]: { ...(state.challenges.instances[key] || { optedIn: false, dismissed: false, rewardGranted: false }), rewardGranted: true },
          },
        },
      })),

      // Friend Challenges — local-first code exchange (see lib/friend-challenges)
      friendChallenges: getInitialFriendChallengesState(),
      addFriendChallenge: (def) => set((state) => ({
        friendChallenges: addFriendChallengeState(state.friendChallenges, def),
      })),
      removeFriendChallenge: (id) => set((state) => ({
        friendChallenges: removeFriendChallengeState(state.friendChallenges, id),
      })),
      applyFriendScore: (challengeId, entry) => set((state) => ({
        friendChallenges: mergeFriendScoreState(state.friendChallenges, challengeId, entry),
      })),
      grantFriendChallengeReward: (id) => set((state) => ({
        friendChallenges: markFriendRewardGrantedState(state.friendChallenges, id),
      })),

      // Run Program enrollment (opt-in; progress derives from logged runs)
      runProgram: null,
      enrollRunProgram: (dateStr) =>
        // §22: every (re-)enrollment mints a fresh enrollmentId —
        // runs from a previous attempt keep their old stamp and
        // stop counting; nothing is erased.
        set({ runProgram: { enrolledDate: dateStr, enrollmentId: safeRandomId('enr') } }),
      leaveRunProgram: () => set({ runProgram: null }),

      // Coach Engine
      coach: getInitialCoachState(),
      dailyCheckins: {},
      setDailyCheckin: (dateStr, checkin) => set((state) => ({
        dailyCheckins: { ...state.dailyCheckins, [dateStr]: checkin },
      })),

      dismissCheckIn: (id) => set((state) => ({
        coach: { ...state.coach, dismissedCheckIns: [...state.coach.dismissedCheckIns, id] },
      })),
      recordCalorieAdjustment: (record) => set((state) => ({
        coach: { ...state.coach, lastCalorieAdjustment: record },
      })),
      acknowledgeStall: (exercise) => set((state) => ({
        coach: {
          ...state.coach,
          stallFlags: {
            ...state.coach.stallFlags,
            [exercise]: { ...(state.coach.stallFlags[exercise] || {}), acknowledged: true },
          },
        },
      })),
      recordReadiness: (date, score, band) => set((state) => ({
        coach: {
          ...state.coach,
          readinessHistory: [...state.coach.readinessHistory, { date, score, band }].slice(-90),
        },
      })),
      processCoachingAfterWorkout: (opts) => {
        const state = get();
        // Stall detection: flag exercises that haven't progressed
        try {
          const stalls = detectStalls(state.workouts);
          // QA4-024: local calendar day — a UTC key dates readiness
          // history to the wrong day around local midnight.
          const today = getLocalTodayStr();
          // FUNC-57: REBUILD the flag set from current history —
          // the old merge-only version never cleared a flag whose
          // stall a delete/edit had resolved. Acknowledgement and
          // first-flagged date survive for exercises still stalled.
          const newFlags: Record<string, any> = {};
          for (const stall of stalls) {
            const key = stall.exercise.toLowerCase();
            const prior = state.coach.stallFlags[key];
            newFlags[key] = prior
              ? { ...prior, suggestion: stall.suggestion }
              : {
                  suggestion: stall.suggestion,
                  flaggedDate: today,
                  acknowledged: false,
                };
          }
          // Readiness: calculate and record today's score.
          // FUNC-57: history-change refreshes (delete/update/
          // insert) pass recordReadiness:false — they recompute
          // coach state, they are not a new training day and must
          // not append a readiness entry per edit.
          const recordReadiness = opts?.recordReadiness !== false;
          const readiness = recordReadiness
            ? calculateReadiness(state.workouts, state.bodyMetrics, undefined)
            : null;
          set((s) => ({
            coach: {
              ...s.coach,
              stallFlags: newFlags,
              readinessHistory: readiness
                ? [...s.coach.readinessHistory, {
                    date: today,
                    score: readiness.score,
                    band: readiness.band,
                  }].slice(-90)
                : s.coach.readinessHistory,
            },
          }));
        } catch { /* coaching is best-effort, never blocks */ }
      },

      // Habit State
      waterLogs: {},
      waterBatches: {},
      hydrationConfig: DEFAULT_HYDRATION_CONFIG,
      creatineLogs: {},
      creatineConfig: DEFAULT_CREATINE_CONFIG,
      creatineSupply: DEFAULT_CREATINE_SUPPLY,
      dayTypeOverrides: {},
      gymLogs: {},

      // AI State
      trainingProfile: DEFAULT_AI_TRAINING_PROFILE,

      // Lifter Twin & Decisions Ledger State
      trainingDecisions: {},
      decisionsLedgerHistory: [],
      lifterProfile: null,
      athleteModel: null,
      coachBlocks: getInitialCoachBlocksState(),
      weeklyReviews: [],

      // Policy v0 Decisions Ledger State
      policyDecisionRecords: {},
      policyDecisionsLedgerHistory: [],
      policyDecisionApplications: [],
      
      setHasHydrated: (state) => set({ _hasHydrated: state }),
      
      setProfile: (profile) => set((state) => {
        // Idempotent baseline: exactly one entry with the stable id
        // `initial_bw_<profileId>`. Never fabricate additional entries.
        let nextMetrics = state.bodyMetrics;
        const baselineId = 'initial_bw_' + (profile.id || 'user');
        const hasBaseline = (nextMetrics || []).some((m) => m.id === baselineId);
        if (!hasBaseline && profile.bodyweightKg) {
          const entry: BodyMetricEntry = {
            id: baselineId,
            date: profile.createdAt ? getLocalTodayStr(new Date(profile.createdAt)) : getLocalTodayStr(),
            weightKg: profile.bodyweightKg,
            heightCm: profile.heightCm,
            notes: 'Baseline calibration',
            // R1/DI-08: new row, stamped at creation.
            updatedAt: new Date().toISOString(),
          };
          // D-Q2-1: never stack the baseline onto a date the user
          // already logged. The boot-recovery twin of this code has
          // the same guard (DI-R2); this path lacked it, so a profile
          // save on a weigh-in day appended a second same-date row
          // under a different id — a row the sync push can never
          // land (body_metrics_user_date_unique), poisoning every
          // cycle until a pull dedupes it.
          const hasRowOnBaselineDate = (nextMetrics || []).some((m) => m.date === entry.date);
          if (!hasRowOnBaselineDate) {
            nextMetrics = [...(nextMetrics || []), entry];
          }
        }
        let nextFavorites = state.favoriteFoods;
        // Preview-fix B1a: seed defaults only when the field is
        // ABSENT (a legacy blob predating pinned foods). An explicit
        // empty list is a user clear-all and must survive a profile
        // save — the old `length === 0` arm reseeded it to defaults.
        if (!nextFavorites) {
          nextFavorites = DEFAULT_FAVORITE_FOODS;
        }
        if (typeof window !== 'undefined') {
          try {
            clearLoggedOutLatch();
          } catch {}
        }
        // Keep the avatar mirror in step with the profile (see AVATAR_MIRROR_KEY).
        persistAvatarMirror(profile.avatar);
        const nextGoals = (profile.goals && profile.goals.length > 0)
          ? profile.goals
          : (state.goals && state.goals.length > 0 ? state.goals : ['build_muscle' as AthleteGoal]);
        // Phase 3 (Task 3.1): DOB/age re-evaluation. Every age change
        // travels through here — Edit Profile saves, onboarding, and
        // the page.tsx birthday refresh — so minor status is
        // re-applied to stored targets in the same write:
        //  - profile is a minor (13–17) now: clamp stored targets to
        //    maintenance recomputed from the NEW profile (covers
        //    entering the band and weight/height edits inside it);
        //  - profile just LEFT the band (was minor, now 18+):
        //    recompute targets under adult rules from the new
        //    profile, so an 18th birthday unlocks the goal's real
        //    target instead of leaving the maintenance clamp behind;
        //  - no band change: stored targets pass through untouched.
        // P4-K1S (Batch 17): placeholder stats never derive (Task
        // 1.1) — but a deficit target set as a placeholder-stat
        // adult must not SURVIVE becoming a minor/unknown-age
        // profile either. Without real stats there is no honest
        // maintenance to clamp to, so stored goals enter the
        // blocked state (null; surfaces prompt for stats) instead
        // of displaying the deficit. Diagnostics-logged, never
        // silent.
        let nextMacroGoals = state.macroGoals;
        let nextGoalDiagnostics = state.goalDiagnostics;
        if (
          nextMacroGoals &&
          isMinorOrUnknownAge(profile) &&
          calorieTargetWriteBlocked(profile)
        ) {
          nextGoalDiagnostics = appendGoalDiagnostic(state.goalDiagnostics, {
            at: new Date().toISOString(),
            kind: 'safety-clamp',
            beforeKcal: nextMacroGoals.calories,
            afterKcal: undefined,
            reason: 'needs-body-stats',
          });
          nextMacroGoals = null;
        } else if (nextMacroGoals && hasRealBodyStats(profile) && profile.bodyweightKg && profile.bodyweightKg > 0) {
          const activityLevel = state.trainingProfile?.activityLevel;
          // N1 (bug program Phase 2): the safety envelope (minor /
          // unknown-age maintenance) applies to EVERY target,
          // whatever its source — but RECALCULATION is different: a
          // 'manual' target is never overwritten automatically, and
          // no target is recalculated while the user has turned
          // auto-recalculate off.
          const mayRecalculate =
            state.autoRecalculateGoals !== false && goalSource(nextMacroGoals) !== 'manual';
          let changeKind: 'safety-clamp' | 'profile-recalc' | null = null;
          let changeReason: string | undefined;
          if (isMinorAge(profile.age)) {
            // P4-K1S: gram sums reconciled too — no hidden deficit.
            nextMacroGoals = reconcileGramGoals(
              enforceMinorMacroGoals(nextMacroGoals, profile, activityLevel)!,
            );
            changeKind = 'safety-clamp';
            changeReason = 'minor-maintenance';
          } else if (!hasKnownAge(profile.age)) {
            // QA-hardening R5: age unknown (no DOB) — stored targets
            // may not sit off maintenance in either direction.
            nextMacroGoals = reconcileGramGoals(
              enforceUnknownAgeMacroGoals(nextMacroGoals, profile, activityLevel)!,
            );
            changeKind = 'safety-clamp';
            changeReason = 'unknown-age';
          } else if (mayRecalculate && (isMinorAge(state.profile?.age) || !hasKnownAge(state.profile?.age))) {
            // Left the minor band, or age just became known (DOB
            // added): recompute under adult rules so the unlock
            // actually happens instead of leaving a clamp behind.
            nextMacroGoals = calculateRecommendedMacroGoals(
              profile.bodyweightKg,
              resolvePrimaryGoal(nextGoals),
              profile.gender ?? 'male',
              profile.heightCm ?? undefined,
              profile.age ?? undefined,
              activityLevel,
              dietForProteinTarget(profile)
            );
            changeKind = 'profile-recalc';
            changeReason = 'age-became-known';
          }
          // N3: any change this block makes is restamped (provenance
          // kept, inputs refreshed) and written to the diagnostics
          // log — drift is never silent again.
          if (nextMacroGoals && state.macroGoals && nextMacroGoals.calories !== state.macroGoals.calories) {
            const nowIso = new Date().toISOString();
            const prevSource = goalSource(state.macroGoals);
            nextMacroGoals = {
              ...nextMacroGoals,
              // A recalculation is an engine write: stamp it
              // 'recommended'. A safety clamp keeps the target's
              // own provenance (it adjusted, not replaced, it).
              ...(changeKind === 'profile-recalc'
                ? { source: 'recommended' as MacroGoalSource }
                : prevSource
                  ? { source: prevSource }
                  : {}),
              updatedAt: nowIso,
              inputsSnapshot: snapshotGoalInputs({ ...profile, goals: nextGoals }, activityLevel),
            };
            nextGoalDiagnostics = appendGoalDiagnostic(state.goalDiagnostics, {
              at: nowIso,
              kind: changeKind ?? 'profile-recalc',
              beforeKcal: state.macroGoals.calories,
              afterKcal: nextMacroGoals.calories,
              reason: changeReason,
            });
          }
        }
        return {
          // Stamp every profile write with the edit time so sync's
          // last-write-wins can tell a fresh local edit from a stale
          // server row (QA4A-001). Callers spread the old profile (old
          // stamp included) when editing, so the stamp is always
          // refreshed here — sync itself writes via setState, not here.
          profile: { ...profile, goals: nextGoals, updatedAt: new Date().toISOString() },
          goals: nextGoals,
          macroGoals: nextMacroGoals,
          goalDiagnostics: nextGoalDiagnostics,
          bodyMetrics: nextMetrics,
          favoriteFoods: nextFavorites,
        };
      }),
      
      // §35: one stored preference (themeMode), one resolved
      // runtime theme. setThemeMode is the only preference write;
      // applySystemTheme is the system-following write and never
      // touches the stored mode.
      setThemeMode: (mode) => {
        const resolved = resolveTheme(mode, systemThemeNow());
        applyThemeToDocument(resolved);
        writeThemeBootKeys(mode, resolved);
        set({ theme: resolved, themeMode: mode });
      },

      applySystemTheme: (theme) => {
        applyThemeToDocument(theme);
        writeThemeBootKeys('system', theme);
        set({ theme });
      },

      toggleTheme: () => {
        const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
        get().setThemeMode(next);
      },

      resetThemeToSystem: () => {
        get().setThemeMode('system');
      },
      
      addPR: (pr) => {
        // FUNC-58: boundary validation. addPR(null) used to crash in
        // the dedup scan (or insert null into prs when it was empty);
        // invalid reps/date/weight minted records every downstream
        // analytic then trusted. Rejection is reported (false), never
        // a silent success.
        if (
          !pr ||
          typeof pr !== 'object' ||
          typeof pr.exercise !== 'string' ||
          !pr.exercise.trim() ||
          !Number.isInteger(pr.reps) ||
          pr.reps < 1 ||
          pr.reps > 100 ||
          typeof pr.weightKg !== 'number' ||
          !Number.isFinite(pr.weightKg) ||
          pr.weightKg < 0 ||
          !isValidEntryDate(normalizeDateToLocalDay(pr.date || ''))
        ) {
          return false;
        }
        // P4-C2P (Batch 17): create boundary applies the SAME caps
        // as update/persist (500 kg / 1102.3 lbs, oneRepMax capped
        // at 500 kg like sanitizePRUpdate) — before, a 99,999 kg PR
        // saved, synced, and survived reload while every workout
        // set beside it was clamped.
        const cappedWeightKg = clampWorkoutWeight(pr.weightKg, 'kg');
        const record: PersonalRecord = {
          ...pr,
          exercise: pr.exercise.trim(),
          date: normalizeDateToLocalDay(pr.date),
          weightKg: cappedWeightKg,
          // Derive a missing legacy weightLbs instead of storing 0.
          weightLbs:
            typeof pr.weightLbs === 'number' && Number.isFinite(pr.weightLbs) && pr.weightLbs > 0
              ? clampWorkoutWeight(pr.weightLbs, 'lbs')
              : Math.round(kgToLbs(cappedWeightKg) * 10) / 10,
          oneRepMax:
            typeof pr.oneRepMax === 'number' && Number.isFinite(pr.oneRepMax) && pr.oneRepMax >= 0
              ? Math.min(500, pr.oneRepMax)
              : 0,
        };
        // Dedup: re-importing the same history (or re-saving the same PR)
        // must not stack duplicate records — or duplicate XP. Identity is
        // the id when present, else exercise + date + e1RM content.
        const isDuplicate = get().prs.some(
          (existing) =>
            (record.id && existing.id === record.id) ||
            (existing.exercise.trim().toLowerCase() === record.exercise.toLowerCase() &&
              existing.date === record.date &&
              Math.abs((existing.oneRepMax || 0) - (record.oneRepMax || 0)) < 0.05)
        );
        if (isDuplicate) return false;
        set((state) => ({
          prs: [...state.prs, stampNewRow(record)],
          // Explicitly re-adding a PR clears its deletion tombstone.
          deletedPrIds: record.id
            ? (state.deletedPrIds || []).filter((d) => d !== record.id)
            : state.deletedPrIds,
        }));
        if (record.id) get().awardXpEvents([{ id: xpEventId('pr', record.id), type: 'pr' }]);
        return true;
      },
      updatePR: (id, updatedFields) => {
        // FUNC-57: missing target is a true no-op.
        if (!get().prs.some((pr) => pr.id === id)) return;
        set((state) => ({
          // Gauntlet DI-15: clamp/validate at the store boundary.
          prs: state.prs.map(pr => pr.id === id ? stampEditedRow(sanitizePRUpdate(pr, updatedFields)) : pr)
        }));
        get().refreshAthleteModel();
      },
      deletePR: (id) => {
        // FUNC-57: deleting a nonexistent id must not mint a
        // tombstone (it would delete a future/server row with
        // that id and pollute the deletion ledger).
        if (!get().prs.some((pr) => pr.id === id)) return;
        set((state) => ({
          prs: state.prs.filter(pr => pr.id !== id),
          // Tombstone so a stale server copy can't resurrect this PR (QA4-001);
          // the S1/S2 deletion stamp rides along via the §10 deletion API.
          ...applyDeletionToState(state, 'personal_records', [id]),
        }));
        get().refreshAthleteModel();
      },
      insertPRAt: (pr, index) => set((state) => {
        if (!pr?.id || state.prs.some((p) => p.id === pr.id)) return state;
        const nextPrs = [...state.prs];
        // P4-C2P: undo-restore is a create boundary too — same caps.
        const cappedPr: PersonalRecord = {
          ...pr,
          weightKg: clampWorkoutWeight(pr.weightKg, 'kg'),
          weightLbs:
            typeof pr.weightLbs === 'number' && Number.isFinite(pr.weightLbs)
              ? clampWorkoutWeight(pr.weightLbs, 'lbs')
              : pr.weightLbs,
          oneRepMax:
            typeof pr.oneRepMax === 'number' && Number.isFinite(pr.oneRepMax)
              ? Math.min(500, Math.max(0, pr.oneRepMax))
              : pr.oneRepMax,
          reps: clampWorkoutReps(pr.reps) || 1,
        };
        // §10 race fix: re-stamp the restore (see insertWorkoutAt).
        nextPrs.splice(clampInsertIndex(index, nextPrs.length), 0, stampEditedRow(cappedPr));
        // Undoing the deletion must also clear its tombstone
        // (QA4-001), or the next sync would delete the restored PR.
        return {
          prs: nextPrs,
          ...applyRestoreToState(state, 'personal_records', [pr.id]),
        };
      }),
      
      // P4-C2P: PR targets are kg loads — same 500 kg ceiling as
      // every other load boundary; non-finite/negative is a no-op
      // rather than a stored poison value.
      setPRTarget: (exercise, targetKg) => {
        if (!exercise?.trim()) return;
        if (typeof targetKg !== 'number' || !Number.isFinite(targetKg) || targetKg <= 0) return;
        set((state) => ({
          prTargets: {
            ...state.prTargets,
            [exercise]: clampWorkoutWeight(targetKg, 'kg'),
          },
        }));
      },
      deletePRTarget: (exercise) => set((state) => {
        const next = { ...state.prTargets };
        delete next[exercise];
        return { prTargets: next };
      }),

      addWorkout: (workout) => {
        // FUNC-25: duplicate/invalid input is a true no-op — checked
        // BEFORE set() so XP/coaching/streak side effects below can
        // never run for a workout that was not added.
        if (!workout?.id) return;
        if (get().workouts.some((w) => w.id === workout.id)) return;
        const normalizedDate = normalizeDateToLocalDay(workout.date);
        if (!isValidEntryDate(normalizedDate)) return;
        let sanitizedForXp: WorkoutEntry | null = null;
        set((state) => {
        const sanitizedWorkout: WorkoutEntry = {
          ...workout,
          // R1/DI-08: new row — preserve an incoming stamp (none in
          // practice for fresh logs), else stamp at creation.
          updatedAt: workout.updatedAt ?? new Date().toISOString(),
          // Gauntlet DI-01: the store boundary enforces the YYYY-MM-DD
          // contract (see WorkoutEntry.date). Log Past producers pass an
          // ISO timestamp; without this, the row silently drops out of
          // streak (===), athlete-model (<= todayStr) and weekly-review
          // day matching.
          date: normalizedDate,
          // FUNC-25: boundary sanitize — null/nameless exercises
          // dropped; weight finite >= 0 (unit carried on the set),
          // reps a non-negative integer, RPE clamped 1-10 or absent.
          // P3-C2: create boundary now applies the SAME caps as
          // update/persist (500 kg unit-aware, 100 reps) — before,
          // Log Past 99,999 kg x 99,999 reps saved and synced, then
          // silently became 500x100 on reload. Entry surfaces reject
          // over-cap input with a toast (LogPast); this clamp is the
          // backstop so no caller can store what reload would rewrite.
          exercises: (workout.exercises || [])
            .filter((ex) => ex && typeof ex.name === 'string' && ex.name.trim())
            .map((ex) => ({
              ...ex,
              sets: (ex.sets || []).filter(Boolean).map((s) => {
                const unit = s.unit === 'lbs' ? 'lbs' as const : 'kg' as const;
                let cleanWeight: number | undefined = undefined;
                if (typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight >= 0) {
                  cleanWeight = clampWorkoutWeight(s.weight, unit);
                } else if (typeof s.weight === 'string' && (s.weight as string).trim() !== '') {
                  const p = parseFloat(s.weight as string);
                  if (Number.isFinite(p) && p >= 0) cleanWeight = clampWorkoutWeight(p, unit);
                }
                const repsNum = Number(s.reps);
                return {
                  ...s,
                  weight: cleanWeight,
                  reps: Number.isFinite(repsNum) ? clampWorkoutReps(repsNum) : 0,
                  unit,
                  rpe:
                    typeof s.rpe === 'number' && Number.isFinite(s.rpe)
                      ? Math.min(10, Math.max(1, s.rpe))
                      : undefined,
                  prescribedWeight:
                    typeof s.prescribedWeight === 'number' &&
                    Number.isFinite(s.prescribedWeight) &&
                    s.prescribedWeight >= 0
                      ? clampWorkoutWeight(
                          s.prescribedWeight,
                          s.prescribedUnit === 'lbs' ? 'lbs' : unit,
                        )
                      : undefined,
                  prescribedReps:
                    typeof s.prescribedReps === 'number' &&
                    Number.isFinite(s.prescribedReps)
                      ? clampWorkoutReps(s.prescribedReps)
                      : undefined,
                  prescribedRpe:
                    typeof s.prescribedRpe === 'number' &&
                    Number.isFinite(s.prescribedRpe)
                      ? Math.min(10, Math.max(1, s.prescribedRpe))
                      : undefined,
                };
              }),
            })),
        };

        sanitizedForXp = sanitizedWorkout;
        const nextWorkouts = [...state.workouts, sanitizedWorkout];
        const nextProfile = generateLifterTwinProfile(nextWorkouts, state.profile?.unit || 'kg');

        // Correlate completed workout with active training decisions to track prediction error
        const updatedDecisions = { ...state.trainingDecisions };
        let updatedLedger = [...state.decisionsLedgerHistory];

        const decisionGeneratedFor = new Set<string>();
        for (const ex of sanitizedWorkout.exercises) {
          const cleanExName = ex.name.trim().toLowerCase();
          const decisionKey = Object.keys(updatedDecisions).find(
            (k) => k.trim().toLowerCase() === cleanExName
          );
          const decision = decisionKey ? updatedDecisions[decisionKey] : undefined;
          const validSets = ex.sets.filter((s) => s.reps > 0 && !s.isWarmup && isSetCompleted(s));

          // FUNC-25 merge semantics: a session older than the
          // current decision must not evaluate/overwrite it (a
          // retrospective log predating the decision is history,
          // not its outcome). A session on/after the decision date
          // is its outcome, whenever it was entered.
          const sessionPredatesDecision =
            !!decision &&
            sanitizedWorkout.date < normalizeDateToLocalDay(decision.date || sanitizedWorkout.date);
          if (decision && validSets.length > 0 && !sessionPredatesDecision) {
            const isBW = isBodyweightExercise(ex.name);
            const setsWithNumericWeight = validSets.filter(
              (s) => typeof s.weight === 'number' && Number.isFinite(s.weight)
            );
            // FUNC-17: compare top set in canonical kg — raw comparison
            // ranked 100 lbs above 60 kg. Recorded weight is expressed
            // in the decision's unit (legacy unitless decisions: the
            // current profile unit, matching old behavior).
            const inKg = (s: (typeof validSets)[number]) =>
              convertWeight(s.weight!, s.unit || 'kg', 'kg');
            const topSet = setsWithNumericWeight.length > 0
              ? setsWithNumericWeight.reduce((prev, curr) => (inKg(curr) >= inKg(prev) ? curr : prev), setsWithNumericWeight[0])
              : validSets.reduce((prev, curr) => (curr.reps >= prev.reps ? curr : prev), validSets[0]);

            const decisionUnit = decision.unit ?? state.profile?.unit ?? 'kg';
            const recordedWeight = typeof topSet.weight === 'number' && Number.isFinite(topSet.weight)
              ? Math.round(convertWeight(topSet.weight, topSet.unit || 'kg', decisionUnit) * 10) / 10
              : (isBW ? 0 : undefined);

            // Only sets with a LOGGED Rpe count toward actual effort —
            // defaulting unrated sets to 8 fabricated an average the user
            // never reported. With no logged RPE, actual = expected
            // (prediction error 0: no evidence either way).
            const loggedRpes = validSets
              .map((s) => s.rpe)
              .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
            const expectedRpe = decision.expectedRpe || decision.nextPrescription.targetRpe || 8.0;
            const actualRpe =
              loggedRpes.length > 0
                ? Math.round((loggedRpes.reduce((a, b) => a + b, 0) / loggedRpes.length) * 10) / 10
                : expectedRpe;
            const predictionError = Math.round((actualRpe - expectedRpe) * 10) / 10;

            const evaluatedDecision: TrainingDecision = {
              ...decision,
              actualExecution: {
                weight: recordedWeight,
                reps: topSet.reps,
                actualRpe,
                completedSets: validSets.length,
              },
              predictionError,
              timestamp: new Date().toISOString(),
            };

            updatedDecisions[decisionKey || ex.name] = evaluatedDecision;
            updatedLedger = [
              evaluatedDecision,
              ...updatedLedger.filter((d) => d.id !== evaluatedDecision.id),
            ].slice(0, 50);
          }

          // Generate next pending training decision with updated
          // history. FUNC-25: only from a session with valid sets
          // that does not predate the current decision, and once
          // per exercise even with duplicate blocks.
          const decisionNameKey = ex.name.trim().toLowerCase();
          const nextDecision =
            validSets.length > 0 &&
            !sessionPredatesDecision &&
            !decisionGeneratedFor.has(decisionNameKey)
              ? generateTrainingDecision(
            ex.name,
            nextWorkouts,
            state.profile?.unit || 'kg',
            8.0,
                  state.goals
                )
              : null;
          if (nextDecision) {
            decisionGeneratedFor.add(decisionNameKey);
            updatedDecisions[ex.name] = nextDecision;
            updatedLedger = [
              nextDecision,
              ...updatedLedger.filter((d) => d.id !== nextDecision.id),
            ].slice(0, 50);
          }
        }

        // ── Policy v0 Deterministic Evaluation & Ledger ──
        const updatedPolicyRecords = { ...state.policyDecisionRecords };
        let updatedPolicyHistory = [...state.policyDecisionsLedgerHistory];

        // Build multi-session evidence summary with the newly included workout
        const evidenceSummary = aggregateMultiSessionEvidence(nextWorkouts);

        // Look for matching planned workout (if any)
        const matchedPlan = state.plannedWorkouts.find(
          (p) =>
            (workout.planId && p.id === workout.planId) ||
            (workout.name && p.name.trim().toLowerCase() === workout.name.trim().toLowerCase()) ||
            p.id === workout.name
        );

        // Check for explicit, structured athlete safety flags only.
        // Never infer pain or hold requests from unstructured free-text notes (e.g. "no pain" vs positive pain reports).
        const workoutReportsPain =
          workout.reportsPain === true ||
          workout.athleteFlags?.reportsPain === true;
        const workoutRequestHold =
          workout.requestHold === true ||
          workout.athleteFlags?.requestHold === true;

        for (let exIndex = 0; exIndex < sanitizedWorkout.exercises.length; exIndex++) {
          const ex = sanitizedWorkout.exercises[exIndex];
          if (!ex || !ex.name) continue;

          // Target Planned Exercise Resolution:
          // Strictly resolve exact target identity: ID match first, single name match, or index fallback.
          // Fails closed if ambiguous.
          let plannedEx: PlannedExercise | undefined = undefined;
          if (matchedPlan) {
            if (ex.planExerciseId) {
              const matchesById = matchedPlan.exercises.filter((pe) => pe.id === ex.planExerciseId);
              if (matchesById.length === 1) {
                plannedEx = matchesById[0];
              }
            } else {
              const matchesByName = matchedPlan.exercises.filter(
                (pe) => canonicalizeExerciseName(pe.name) === canonicalizeExerciseName(ex.name)
              );
              if (matchesByName.length === 1) {
                plannedEx = matchesByName[0];
              } else if (matchesByName.length > 1) {
                if (
                  exIndex < matchedPlan.exercises.length &&
                  canonicalizeExerciseName(matchedPlan.exercises[exIndex].name) === canonicalizeExerciseName(ex.name)
                ) {
                  plannedEx = matchedPlan.exercises[exIndex];
                } else {
                  plannedEx = undefined;
                }
              }
            }
          }

          const prescribedSets = (ex.sets || []).filter((s) => isSetPrescribed(s));
          const hasPrescribedSets = prescribedSets.length > 0;
          const hasPlannedEx = Boolean(plannedEx);

          // If wholly manual (no prescribed sets and no planned workout exercise), skip evaluation!
          if (!hasPrescribedSets && !hasPlannedEx) {
            continue;
          }

          // Structured athlete safety flags: strictly check explicit boolean properties, never notes text
          //
          // Pain attribution: a pain-swap entry carries reportsPain for the
          // ORIGINAL exercise (ex.painfulExerciseName) — the entry itself was
          // renamed into the substitute. Attributing the flag to this entry
          // used to make SAFETY-01 lock progression on the innocent
          // substitute while the painful lift got no safety record at all.
          // The original gets its own policy evaluation below.
          const painSwapOriginal =
            ex.painfulExerciseName && ex.painfulExerciseName !== ex.name
              ? ex.painfulExerciseName
              : null;
          const entryReportsPain =
            ex.reportsPain === true || ex.athleteFlags?.reportsPain === true;
          const exReportsPain =
            workoutReportsPain || (!painSwapOriginal && entryReportsPain);

          const exRequestHold =
            workoutRequestHold ||
            ex.requestHold === true ||
            ex.athleteFlags?.requestHold === true;

          const athleteFlags: AthleteSafetyFlags | undefined =
            exReportsPain || exRequestHold
              ? {
                  reportsPain: exReportsPain ? true : undefined,
                  requestHold: exRequestHold ? true : undefined,
                  notes: ex.athleteFlags?.notes ?? workout.athleteFlags?.notes,
                }
              : undefined;

          const firstPrescribedSet = prescribedSets[0];
          const targetUnit: Unit =
            firstPrescribedSet?.prescribedUnit ??
            plannedEx?.targetUnit ??
            state.profile?.unit ??
            'kg';

          const currentTarget: CurrentPrescriptionTarget = {
            name: ex.name,
            targetWeight: firstPrescribedSet?.prescribedWeight ?? plannedEx?.targetWeight,
            targetReps: firstPrescribedSet?.prescribedReps ?? plannedEx?.targetReps,
            targetSets: plannedEx?.targetSets ?? (hasPrescribedSets ? prescribedSets.length : (ex.sets?.length || 1)),
            targetUnit,
            targetRpe: firstPrescribedSet?.prescribedRpe ?? plannedEx?.targetRpe,
            notes: ex.notes ?? plannedEx?.notes,
          };

          const targetRepsVal = currentTarget.targetReps ?? 8;
          const repRange = { min: targetRepsVal, max: targetRepsVal };

          // PR-B §4.5 (D2): coach-managed lifts ONLY. When this exercise
          // belongs to an approved coach block or an adopted plan, Policy
          // v0 arbitrates with the scheme's real rep range, the scheme's
          // coach-approved increment (converted to the lift's unit), and
          // the block's week type. For everything else `managedPolicy` is
          // null and the options below are byte-identical to before.
          const managedPolicy = matchedPlan
            ? resolveManagedPolicy(state.coachBlocks, matchedPlan.id, ex.name, workout.date)
            : null;
          const managedOptions = managedPolicy
            ? {
                repRange: {
                  min: managedPolicy.scheme.repMin,
                  max: managedPolicy.scheme.repMax,
                },
                ...(managedPolicy.scheme.incrementKg != null
                  ? {
                      incrementConfig: {
                        stepIncrement:
                          Math.round(
                            (targetUnit === 'lbs'
                              ? kgToLbs(managedPolicy.scheme.incrementKg)
                              : managedPolicy.scheme.incrementKg) * 2
                          ) / 2,
                        approvalSource: 'coach_approved' as const,
                      },
                    }
                  : {}),
                blockContext: { weekType: managedPolicy.weekType },
              }
            : null;

          const sameCanonicalCount = sanitizedWorkout.exercises.filter(
            (e) => e && canonicalizeExerciseName(e.name) === canonicalizeExerciseName(ex.name)
          ).length;
          const sessionIndex = sameCanonicalCount > 1 ? exIndex : undefined;

          const policyDecision = evaluateTrainingDecisionPolicyV0(
            ex.name,
            currentTarget,
            evidenceSummary,
            {
              workoutId: workout.id,
              referenceDate: workout.date,
              userUnit: targetUnit,
              repRange,
              athleteFlags,
              sessionIndex,
              targetExerciseId: ex.planExerciseId || plannedEx?.id,
              planExerciseId: ex.planExerciseId || plannedEx?.id,
              // Unmanaged lifts: never pass increment config — equipment
              // increments remain unconfigured until explicit user/coach
              // configuration. Managed lifts (PR-B) pass the scheme's
              // coach-approved increment via managedOptions above.
              ...(managedOptions ?? {}),
            }
          );

          // Enforce Stage 2 Ledger Persistence Contract
          const persistenceCheck = canPersistDecisionToLedger(policyDecision);
          if (persistenceCheck.canPersist) {
            updatedPolicyRecords[policyDecision.id] = policyDecision;
            updatedPolicyHistory = [
              policyDecision,
              ...updatedPolicyHistory.filter((d) => d.id !== policyDecision.id),
            ].slice(0, 50);
          }

          // Pain-swap: record the SAFETY-01 pain decision against the
          // ORIGINAL exercise that hurt — that is the lift whose
          // progression must lock and whose record must exist.
          if (painSwapOriginal && entryReportsPain) {
            const painPlannedEx = matchedPlan?.exercises.find(
              (pe) => canonicalizeExerciseName(pe.name) === canonicalizeExerciseName(painSwapOriginal)
            );
            const painTarget: CurrentPrescriptionTarget = {
              name: painSwapOriginal,
              targetWeight: painPlannedEx?.targetWeight ?? currentTarget.targetWeight,
              targetReps: painPlannedEx?.targetReps ?? currentTarget.targetReps,
              targetSets: painPlannedEx?.targetSets ?? currentTarget.targetSets,
              targetUnit,
              targetRpe: painPlannedEx?.targetRpe ?? currentTarget.targetRpe,
              notes: painPlannedEx?.notes,
            };
            const painDecision = evaluateTrainingDecisionPolicyV0(
              painSwapOriginal,
              painTarget,
              evidenceSummary,
              {
                workoutId: workout.id,
                referenceDate: workout.date,
                userUnit: targetUnit,
                repRange: {
                  min: painTarget.targetReps ?? targetRepsVal,
                  max: painTarget.targetReps ?? targetRepsVal,
                },
                athleteFlags: { reportsPain: true },
                targetExerciseId: painPlannedEx?.id,
                planExerciseId: painPlannedEx?.id,
              }
            );
            const painPersistence = canPersistDecisionToLedger(painDecision);
            if (painPersistence.canPersist) {
              updatedPolicyRecords[painDecision.id] = painDecision;
              updatedPolicyHistory = [
                painDecision,
                ...updatedPolicyHistory.filter((d) => d.id !== painDecision.id),
              ].slice(0, 50);
            }
          }
        }

        return {
          workouts: nextWorkouts,
          // Explicitly re-adding a workout clears its deletion tombstone.
          deletedWorkoutIds: workout?.id
            ? (state.deletedWorkoutIds || []).filter((d) => d !== workout.id)
            : state.deletedWorkoutIds,
          lifterProfile: nextProfile,
          trainingDecisions: updatedDecisions,
          decisionsLedgerHistory: updatedLedger,
          policyDecisionRecords: prunePolicyDecisionRecords(updatedPolicyRecords),
          policyDecisionsLedgerHistory: updatedPolicyHistory,
        };
        });
        // Award XP for the workout (idempotent — no double-counting on re-save).
        // Done outside set() so the XP ledger update is a separate, safe write.
        if (sanitizedForXp && xpForWorkout(sanitizedForXp) > 0) {
          get().awardXpEvents([{ id: xpEventId('workout', workout.id), type: 'workout' }]);
        }
        // Run coach engine: stall detection + readiness update (best-effort).
        get().processCoachingAfterWorkout();
        // QA4-011: a completed workout is a streak lifecycle point —
        // persist freeze consumption/refill instead of leaving the
        // streak slice as dead code the UI only reads.
        get().refreshStreak();
        // FND-02: recompute coach notes/counts on workout save.
        // Defense-in-depth beside the store subscription (which also
        // refreshes on signature change): the save path itself must
        // never leave Today showing pre-save counts. Cheap (pure
        // recompute, counts only) and idempotent.
        get().refreshAthleteModel();
        // PERF-3: a finished workout is a critical write — flush the
        // debounced persist now instead of waiting out the timer.
        flushMainStorePersist();
      },
      deleteWorkout: (id) => {
        const target = get().workouts.find((w) => w.id === id);
        // FUNC-57: missing target — no tombstone, no derived churn.
        if (!target) return;
        const exerciseNames = (target.exercises || []).map((e) => e.name);
        set((state) => {
          const nextWorkouts = state.workouts.filter(w => w.id !== id);
          const nextProfile = generateLifterTwinProfile(nextWorkouts, state.profile?.unit || 'kg');
          return {
            workouts: nextWorkouts,
            lifterProfile: nextProfile,
            // FUNC-57: decisions/policy derived from this session
            // are regenerated/pruned against remaining history.
            ...recomputeDerivedDecisions(
              { ...state, workouts: nextWorkouts },
              exerciseNames,
              id,
            ),
            // Tombstone so a stale server copy can't resurrect it (QA4-001);
            // the S1/S2 deletion stamp rides along via the §10 deletion API.
            ...applyDeletionToState(state, 'workouts', [id]),
          };
        });
        // QA-hardening R1: the deleted session may have minted PRs —
        // re-base the derived records on the history that remains, or
        // the Library keeps showing a PR with no history behind it.
        get().reconcileDerivedPRs(exerciseNames);
        // FUNC-57: streak/model/coach are functions of history —
        // refresh them here, not only on addWorkout.
        get().refreshStreak();
        get().refreshAthleteModel();
        get().processCoachingAfterWorkout({ recordReadiness: false });
      },
      reconcileDerivedPRs: (exerciseNames) => {
        const state = get();
        const plan = planDerivedPRsAfterHistoryChange({
          exerciseNames,
          prs: state.prs || [],
          allWorkouts: state.workouts || [],
          bodyweightKg: state.profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG,
          userUnit: state.profile?.unit || 'kg',
        });
        if (plan.create.length === 0 && plan.deleteIds.length === 0 && plan.update.length === 0) return;
        set((s) => {
          let deletedPrIds = s.deletedPrIds || [];
          let tombstoneStamps = s.tombstoneStamps;
          let prs = s.prs || [];
          // FUNC-90/89: baseline/attribution reconciliation on kept records.
          if (plan.update.length > 0) {
            const byId = new Map(plan.update.map((u) => [u.id, u.fields]));
            prs = prs.map((pr) =>
              byId.has(pr.id) ? stampEditedRow({ ...pr, ...byId.get(pr.id) }) : pr,
            );
          }
          if (plan.deleteIds.length > 0) {
            const deleteSet = new Set(plan.deleteIds);
            prs = prs.filter((pr) => !deleteSet.has(pr.id));
            // Same bookkeeping as deletePR: tombstone + stamp, so a
            // stale server copy cannot resurrect the removed record.
            for (const delId of plan.deleteIds) {
              if (!deletedPrIds.includes(delId)) deletedPrIds = [...deletedPrIds, delId];
            }
            tombstoneStamps = stampTombstoneDeletes(tombstoneStamps, 'personal_records', plan.deleteIds);
          }
          if (plan.create.length > 0) {
            const created = plan.create.map((pr) => stampNewRow(pr));
            prs = [...prs, ...created];
            // Re-creating a record clears its deletion tombstone (as
            // addPR does). No XP is awarded here: the performance was
            // already credited when it was first logged, and the
            // deterministic ids keep a delete/undo cycle idempotent.
            const createdIds = new Set(created.map((p) => p.id));
            deletedPrIds = deletedPrIds.filter((d) => !createdIds.has(d));
          }
          return { prs, deletedPrIds, tombstoneStamps };
        });
      },
      insertWorkoutAt: (workout, index) => {
        if (get().workouts.some((w) => w.id === workout.id)) return;
        set((state) => {
          const nextWorkouts = [...state.workouts];
          // §10 race fix: a restore is an EDIT — re-stamp it. The
          // server tombstone is stamped at delete time, NEWER than
          // the restored row's original stamp; without the re-stamp
          // the next pull's newest-wins check deletes the restored
          // row again (and push filters it out) — Undo of an
          // already-synced deletion was silently undone by sync.
          nextWorkouts.splice(clampInsertIndex(index, nextWorkouts.length), 0, stampEditedRow(workout));
          return {
            workouts: nextWorkouts,
            lifterProfile: generateLifterTwinProfile(nextWorkouts, state.profile?.unit || 'kg'),
            // FUNC-57: decisions regenerate from restored history.
            ...recomputeDerivedDecisions(
              { ...state, workouts: nextWorkouts },
              (workout.exercises || []).map((e) => e.name),
            ),
            // Undoing a deletion must also clear its tombstone (QA4-001),
            // or the next sync would delete the restored workout again.
            ...applyRestoreToState(state, 'workouts', [workout.id]),
          };
        });
        // QA-hardening R1: restore the PRs the deletion recomputed away.
        get().reconcileDerivedPRs((workout.exercises || []).map((e) => e.name));
        // FUNC-57: derived refresh (see deleteWorkout).
        get().refreshStreak();
        get().refreshAthleteModel();
        get().processCoachingAfterWorkout({ recordReadiness: false });
      },
      updateWorkout: (id, updated) => {
        const before = get().workouts.find((w) => w.id === id);
        // FUNC-57: missing target is a true no-op.
        if (!before) return;
        const names = new Set<string>();
        for (const e of before.exercises || []) if (e?.name) names.add(e.name);
        for (const e of updated.exercises || []) if (e?.name) names.add(e.name);
        set((state) => {
          // Gauntlet DI-15: clamp/validate at the store boundary, exactly
          // like updateMeal / updatePR.
          const nextWorkouts = state.workouts.map(w => w.id === id ? stampEditedRow(sanitizeWorkoutUpdate(w, updated)) : w);
          return {
            workouts: nextWorkouts,
            lifterProfile: generateLifterTwinProfile(nextWorkouts, state.profile?.unit || 'kg'),
            // FUNC-57: decisions/policy anchored to the pre-edit
            // session are regenerated/pruned.
            ...recomputeDerivedDecisions(
              { ...state, workouts: nextWorkouts },
              [...names],
              id,
            ),
          };
        });
        // §23 (Phase 3.1): a set-level edit can mint or un-mint derived
        // PRs exactly like a delete can — reconcile the affected
        // exercises (old ∪ new names) against the new history, the
        // same recompute deleteWorkout/insertWorkoutAt already ran.
        // Before this, only the WorkoutPage editor's private planner
        // kept records honest; every other edit path left stale PRs.
        if (names.size > 0) get().reconcileDerivedPRs([...names]);
        // FUNC-57: derived refresh (see deleteWorkout).
        get().refreshStreak();
        get().refreshAthleteModel();
        get().processCoachingAfterWorkout({ recordReadiness: false });
      },

      addMeal: (meal) => {
        // QA4-028: idempotency guard, mirroring addWorkout — a fast
        // double-tap re-submits the SAME meal id; storing it twice would
        // duplicate the meal and double-pay its XP.
        if (meal?.id && get().meals.some((m) => m.id === meal.id)) {
          return;
        }
        // P3-C2: create-boundary validation, mirroring addWorkout —
        // addMeal used to validate NOTHING (id-less / dateless /
        // foods-not-an-array rows persisted and synced; absurd
        // numerics survived until reload rewrote them). Invalid
        // shape is a true no-op; food numerics clamp to the same
        // caps update/persist apply (sanitizeFoodItem), so what is
        // stored is what reload keeps. Entry surfaces reject absurd
        // quantities with a toast before this backstop.
        if (!meal?.id || typeof meal.id !== 'string') return;
        const normalizedDate = normalizeDateToLocalDay(meal.date);
        if (!isValidEntryDate(normalizedDate)) return;
        if (!Array.isArray(meal.foods)) return;
        const cleanFoods = meal.foods
          .filter((f) => f && typeof f.name === 'string' && f.name.trim())
          .map((f) => sanitizeFoodItem(f));
        if (meal.foods.length > 0 && cleanFoods.length === 0) return;
        const cleanMeal: MealEntry = {
          ...meal,
          name: typeof meal.name === 'string' && meal.name.trim() ? meal.name : 'Meal',
          date: normalizedDate,
          foods: cleanFoods,
        };
        set((state) => ({
          meals: [...state.meals, stampNewRow(cleanMeal)],
          // Explicitly re-adding a meal clears its deletion tombstone.
          deletedMealIds: (state.deletedMealIds || []).filter((d) => d !== meal.id),
        }));
        if (xpForMeal(cleanMeal) > 0) {
          get().awardXpEvents([{ id: xpEventId('meal', meal.id), type: 'meal' }]);
        }
        // P3-C4: a logged meal is a critical write like a finished
        // workout — flush now so the save-time storage-health check
        // (getPersistSaveFailed) reads the real outcome, not a
        // debounce-pending hope.
        flushMainStorePersist();
      },
      deleteMeal: (id) => {
        // FUNC-57: missing target — no tombstone.
        if (!get().meals.some((meal) => meal.id === id)) return;
        set((state) => ({
          meals: state.meals.filter(meal => meal.id !== id),
          // Tombstone so a stale server copy can't resurrect it (QA4-001);
          // the S1/S2 deletion stamp rides along via the §10 deletion API.
          ...applyDeletionToState(state, 'meals', [id]),
        }));
        // FUNC-57: meals count toward streak active days.
        get().refreshStreak();
      },
      insertMealAt: (meal, index) => {
        set((state) => {
          if (state.meals.some((m) => m.id === meal.id)) return state;
          const nextMeals = [...state.meals];
          // §10 race fix: re-stamp the restore (see insertWorkoutAt).
          nextMeals.splice(clampInsertIndex(index, nextMeals.length), 0, stampEditedRow(meal));
          // Undoing a deletion must also clear its tombstone (QA4-001),
          // or the next sync would delete the restored meal again.
          return {
            meals: nextMeals,
            ...applyRestoreToState(state, 'meals', [meal.id]),
          };
        });
        get().refreshStreak();
      },
      restoreFoodToMeal: (mealSnapshot, mealIndex, foodIndex) => set((state) => {
        const food = mealSnapshot.foods[foodIndex];
        if (!food) return state;
        const existingIdx = state.meals.findIndex((m) => m.id === mealSnapshot.id);
        if (existingIdx >= 0) {
          const nextMeals = state.meals.map((meal, i) => {
            if (i !== existingIdx) return meal;
            const foods = [...meal.foods];
            foods.splice(clampInsertIndex(foodIndex, foods.length), 0, food);
            // Stamp the edit, mirroring deleteFoodFromMeal.
            return stampEditedRow({ ...meal, foods });
          });
          return {
            meals: nextMeals,
            ...applyRestoreToState(state, 'meals', [mealSnapshot.id]),
          };
        }
        // The removed food was the meal's last item, so deleteFoodFromMeal
        // removed the whole meal — restore the snapshot in place.
        // §10 race fix: re-stamp the resurrection (see insertWorkoutAt).
        const nextMeals = [...state.meals];
        nextMeals.splice(clampInsertIndex(mealIndex, nextMeals.length), 0, stampEditedRow(mealSnapshot));
        return {
          meals: nextMeals,
          ...applyRestoreToState(state, 'meals', [mealSnapshot.id]),
        };
      }),
      updateMeal: (id, updated) => {
        // FUNC-57: missing target is a true no-op.
        if (!get().meals.some((meal) => meal.id === id)) return;
        set((state) => ({
          // Gauntlet DI-15: clamp/validate at the store boundary.
          meals: state.meals.map(meal => meal.id === id ? stampEditedRow(sanitizeMealUpdate(meal, updated)) : meal),
        }));
        get().refreshStreak();
        // P3-C4: flush so the save-time health check reads reality.
        flushMainStorePersist();
      },
      deleteFoodFromMeal: (mealId, foodIndex) => {
        // FUNC-57: missing meal / invalid index — no-op (the old
        // path also swept up unrelated pre-existing empty meals
        // and tombstoned them).
        const targetMeal = get().meals.find((meal) => meal.id === mealId);
        if (
          !targetMeal ||
          !Number.isInteger(foodIndex) ||
          foodIndex < 0 ||
          foodIndex >= targetMeal.foods.length
        ) {
          return;
        }
        set((state) => {
        const nextMeals = state.meals
          .map((meal) => {
            if (meal.id !== mealId) return meal;
            const nextFoods = meal.foods.filter((_, idx) => idx !== foodIndex);
            return stampEditedRow({
              ...meal,
              foods: nextFoods,
            });
          })
          .filter((meal) => meal.id !== mealId || meal.foods.length > 0);
        // Removing a meal's last food deletes the meal itself — tombstone
        // it too, or the next sync pull resurrects the emptied meal.
        const removedIds = state.meals
          .filter((meal) => !nextMeals.some((m) => m.id === meal.id))
          .map((meal) => meal.id);
        return {
          meals: nextMeals,
          // §10 deletion API (the S1/S2 stamp rides along); an empty
          // removedIds leaves both fields untouched, as before.
          ...(removedIds.length > 0
            ? applyDeletionToState(state, 'meals', removedIds)
            : {}),
        };
        });
        get().refreshStreak();
      },

      copyMealsFromDate: (sourceDate, targetDate) => {
        const tgt = targetDate || getLocalTodayStr();
        let copiedCount = 0;
        set((state) => {
          const sourceMeals = state.meals.filter(m => m.date === sourceDate);
          if (sourceMeals.length === 0) return state;

          const clonedMeals = sourceMeals.map(m => ({
            ...m,
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `m_${Date.now()}_${Math.random()}`,
            date: tgt,
            // New rows (new ids): stamped at creation, never the
            // source row's stamp — the clone is not the source's edit.
            updatedAt: new Date().toISOString(),
            foods: m.foods.map(f => ({ ...f }))
          }));

          copiedCount = clonedMeals.length;
          return { meals: [...state.meals, ...clonedMeals] };
        });
        return copiedCount;
      },

      // Phase 3 (Task 3.1): this setter is the ONE write path for
      // macro targets — manual editors, Fuel prefs, GoalSelector,
      // the Home coach suggestion, onboarding seeding and the coach
      // action executor all land here — so the minor rule is
      // enforced here: for a 13–17 profile with real body stats,
      // stored targets are clamped to maintenance (see
      // lib/minor-targets.ts). Adults and null pass through verbatim.
      // QA-hardening R5: the unknown-age guard composes on top — no
      // DOB on file means no off-maintenance target may be written
      // either (see enforceUnknownAgeMacroGoals).
      // N1 (bug program Phase 2): the write is stamped with
      // provenance (source / updatedAt / inputsSnapshot) and rounded
      // by the one rule in lib/macro-goal-state, and the setter
      // RETURNS the stored goals — the read-back is the contract:
      // callers report what landed, never what was typed. When the
      // safety envelope changes the numbers, the change is written
      // to the diagnostics log (N3) instead of happening silently.
      setMacroGoals: (goals, source = 'recommended') => {
        let stored: MacroGoals | null = null;
        set((state) => {
          if (!goals) return { macroGoals: null };
          const activityLevel = state.trainingProfile?.activityLevel;
          const stamped = stampMacroGoals(goals, source, state.profile, activityLevel);
          // P3-K1 (Batch 15): minor / unknown-age profile with
          // placeholder body stats — there is no honest maintenance
          // figure to clamp to, so a calorie-target write is BLOCKED
          // (stored goals untouched, read-back returns them) instead
          // of passing through unclamped via the skip-stats path.
          // Gram-only writes that keep the stored calorie target are
          // not calorie-target writes and still land. The refusal is
          // diagnostics-logged (N3), never silent; UI surfaces
          // pre-check the same predicate to explain it honestly.
          if (
            calorieTargetWriteBlocked(state.profile) &&
            (!state.macroGoals || stamped.calories !== state.macroGoals.calories)
          ) {
            stored = state.macroGoals;
            return {
              goalDiagnostics: appendGoalDiagnostic(state.goalDiagnostics, {
                at: new Date().toISOString(),
                kind: 'safety-clamp',
                beforeKcal: stamped.calories,
                afterKcal: state.macroGoals?.calories,
                reason: 'needs-body-stats',
              }),
            };
          }
          const clamped = enforceUnknownAgeMacroGoals(
            enforceMinorMacroGoals(stamped, state.profile, activityLevel),
            state.profile,
            activityLevel
          );
          // P4-K1S (Batch 17): gram-only writes for a minor /
          // unknown-age profile are reconciled — maintenance
          // calories with near-zero carbs/fat is a hidden deficit
          // prescribed through the gram cards.
          const enforced =
            clamped && isMinorOrUnknownAge(state.profile)
              ? reconcileGramGoals(clamped)
              : clamped;
          stored = enforced;
          if (!enforced || enforced.calories === stamped.calories) {
            return { macroGoals: enforced };
          }
          return {
            macroGoals: enforced,
            goalDiagnostics: appendGoalDiagnostic(state.goalDiagnostics, {
              at: new Date().toISOString(),
              kind: 'safety-clamp',
              beforeKcal: stamped.calories,
              afterKcal: enforced.calories,
              reason: !hasKnownAge(state.profile?.age) ? 'unknown-age' : 'minor-maintenance',
            }),
          };
        });
        return stored;
      },

      setAutoRecalculateGoals: (on) => set({ autoRecalculateGoals: on }),
      setGoalRecalcPromptSeen: () => set({ goalRecalcPromptSeen: true }),

      addBodyMetric: (entry) => set((state) => {
        // Re-audit DI-R3: normalize the date like every other write path
        // (updateBodyMetrics, imports) — an invalid date must not be
        // stored verbatim.
        const entryDate = isValidEntryDate(entry.date) ? entry.date : getLocalTodayStr();
        const normalizedEntry = { ...entry, date: entryDate };
        // One entry per date: a same-date entry is replaced, and the
        // replaced row must be tombstoned or sync resurrects it (QA4-001).
        const replacedIds = state.bodyMetrics
          .filter(m => m.date === entryDate && m.id !== entry.id)
          .map(m => m.id);
        // §10 deletion API: un-tombstone the incoming id, then
        // tombstone (+ S1/S2 stamp) the same-date replacements.
        const afterUndelete: TombstoneListsState = {
          ...state,
          ...applyRestoreToState(state, 'body_metrics', [entry.id]),
        };
        return {
          bodyMetrics: [stampNewRow(normalizedEntry), ...state.bodyMetrics.filter(m => m.date !== entryDate)],
          ...applyDeletionToState(afterUndelete, 'body_metrics', replacedIds),
        };
      }),
      deleteBodyMetric: (id) => {
        // FUNC-57: missing target — no tombstone.
        if (!get().bodyMetrics.some((m) => m.id === id)) return;
        set((state) => ({
          bodyMetrics: state.bodyMetrics.filter(m => m.id !== id),
          // Tombstone so a stale server copy can't resurrect it (QA4-001).
          // The S1/S2 deletion stamp rides along via the §10 deletion API.
          ...applyDeletionToState(state, 'body_metrics', [id]),
        }));
        // FUNC-57: readiness/coach read body metrics.
        get().processCoachingAfterWorkout({ recordReadiness: false });
      },
      // Progress photos are downscaled (~800px JPEG) before storage; cap the
      // count so localStorage stays healthy. Persisted to their own key
      // (not the zustand blob) — see PROGRESS_PHOTOS_KEY.
      addProgressPhoto: (photo) => {
        const next = [photo, ...get().progressPhotos].slice(0, MAX_PROGRESS_PHOTOS);
        const persisted = persistProgressPhotos(next);
        set({ progressPhotos: next });
        return persisted;
      },
      removeProgressPhoto: (id) => {
        const next = get().progressPhotos.filter(p => p.id !== id);
        // REL-11: report quota failure — a silently unpersisted
        // removal resurrects the photo on reload.
        const persisted = persistProgressPhotos(next);
        set({ progressPhotos: next });
        return persisted;
      },
      updateBodyMetrics: (weightKg, heightCm, bodyFatPct, chestIn, waistIn, hipsIn, entryDate) => set((state) => {
        // P0-1/D1: the entry date is caller-supplied (the modal's date
        // field); it defaults to today for callers that don't pass one
        // (e.g. EditProfileModal). Previously this hardcoded today, so a
        // picked date was silently ignored and the entry overwrote
        // today's real entry.
        // F12 (audit): store-side defense in depth — the modal caps its
        // date input at today, but the store never enforced it, so a
        // future or malformed caller-supplied date could reach the store
        // and the DATE column. Past valid dates pass unchanged; anything
        // else falls back to today.
        const rawDate = entryDate || getLocalTodayStr();
        const entryDateStr = isValidEntryDate(rawDate) ? rawDate : getLocalTodayStr();
        const entry: BodyMetricEntry = {
          id: safeRandomId('bm'),
          date: entryDateStr,
          // R1/DI-08: new entry, stamped at creation.
          updatedAt: new Date().toISOString(),
          weightKg: Math.round(weightKg * 10) / 10,
          heightCm: heightCm ? Math.round(heightCm) : undefined,
          bodyFatPct: typeof bodyFatPct === 'number' && !isNaN(bodyFatPct) ? Math.round(bodyFatPct * 10) / 10 : undefined,
          chestIn: typeof chestIn === 'number' && !isNaN(chestIn) ? Math.round(chestIn * 10) / 10 : undefined,
          waistIn: typeof waistIn === 'number' && !isNaN(waistIn) ? Math.round(waistIn * 10) / 10 : undefined,
          hipsIn: typeof hipsIn === 'number' && !isNaN(hipsIn) ? Math.round(hipsIn * 10) / 10 : undefined,
        };
        const nextMetrics = [entry, ...state.bodyMetrics.filter(m => m.date !== entryDateStr)];
        // P0-1/D1: profile weight/height follow the NEWEST entry by date
        // (ignoring any future-dated rows), so a backdated entry never
        // moves current weight. Logging today behaves exactly as before
        // (today's entry is the newest), and a past date newer than all
        // existing entries still becomes the current weight.
        const todayStr = getLocalTodayStr();
        const dated = nextMetrics.filter(m => m.date <= todayStr);
        const newest = [...(dated.length > 0 ? dated : nextMetrics)].sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        )[0];
        const updatedProfile = state.profile ? {
          ...state.profile,
          bodyweightKg: Math.round(newest.weightKg * 10) / 10,
          bodyweightLbs: Math.round(kgToLbs(newest.weightKg) * 10) / 10,
          ...(newest.heightCm ? { heightCm: Math.round(newest.heightCm) } : {}),
          // Task 1.1: a logged measurement is a REAL stat — once the
          // profile weight/height follow a measurement, targets may
          // derive from them (this is "editing weight later makes the
          // target appear" for the Body Metrics path).
          bodyweightSource: 'user' as const,
          ...(newest.heightCm ? { heightSource: 'user' as const } : {}),
          // Profile changed — stamp it so sync's last-write-wins keeps
          // this edit over an older server row (QA4A-001).
          updatedAt: new Date().toISOString(),
        } : null;
        // The new entry replaces any same-date entry; tombstone the
        // replaced row or the next sync pull resurrects it (QA4-001).
        const replacedIds = state.bodyMetrics
          .filter(m => m.date === entryDateStr)
          .map(m => m.id);
        return {
          profile: updatedProfile,
          bodyMetrics: nextMetrics,
          deletedBodyMetricIds: [
            ...new Set([...(state.deletedBodyMetricIds || []), ...replacedIds]),
          ],
          // S1/S2: stamp the replaced entries' deletions.
          tombstoneStamps: stampTombstoneDeletes(state.tombstoneStamps, 'body_metrics', replacedIds),
        };
      }),

      addPlannedWorkout: (plan, opts) => set((state) => {
        // Never silently overwrite an existing plan: on a name collision,
        // auto-rename to "X (Copy)" / "X (Copy 2)" instead of deleting the original.
        const existingNames = new Set(state.plannedWorkouts.map(p => p.name.toLowerCase()));
        let finalName = plan.name;
        if (existingNames.has(finalName.toLowerCase())) {
          let copyIdx = 2;
          finalName = `${plan.name} (Copy)`;
          while (existingNames.has(finalName.toLowerCase())) {
            finalName = `${plan.name} (Copy ${copyIdx++})`;
          }
        }
        const finalPlan = stampNewRow(finalName === plan.name ? plan : { ...plan, name: finalName });
        const nextPlans = [finalPlan, ...state.plannedWorkouts.filter(p => p.id !== finalPlan.id)];
        const currentSched = state.weeklySchedule;
        const todayDay = getTodayDayOfWeek();

        // FUNC-32: adding a plan never rewrites the user's week by
        // itself. Scheduling today (and the builtin-template refresh
        // that rides with it) happens only on explicit scheduleToday
        // intent — shared-plan "Save to my plans" must not replace
        // today's scheduled workout.
        if (!opts?.scheduleToday) {
          return {
            plannedWorkouts: nextPlans,
            weeklySchedule: currentSched,
            deletedPlanIds: state.deletedPlanIds.filter((d) => d !== finalPlan.id),
          };
        }

        // Base schedule or default
        const baseSchedule: WeeklySchedule = currentSched && Object.keys(currentSched).length > 0
          ? { ...currentSched }
          : buildDefaultWeeklySchedule(nextPlans, state.trainingProfile?.daysPerWeek || 4);

        baseSchedule[todayDay] = {
          workoutPlanId: finalPlan.id,
          customTitle: finalPlan.name,
          bodyParts: getWorkoutBodyParts(finalPlan.exercises),
        };

        // If the user has custom plans (non-builtin), replace any stale builtin_ templates in the weekly schedule
        const userCustomPlans = nextPlans.filter(p => !p.id.startsWith('builtin_'));
        if (userCustomPlans.length > 0) {
          const freshCustomSched = buildDefaultWeeklySchedule(userCustomPlans, state.trainingProfile?.daysPerWeek || 4);
          for (const day of DAYS_OF_WEEK) {
            // §18: the day's plan via the one read (dayPlanRef).
            const dayRef = dayPlanRef(baseSchedule[day]);
            if (day !== todayDay && dayRef.kind === 'plan' && dayRef.planId.startsWith('builtin_')) {
              baseSchedule[day] = freshCustomSched[day] || baseSchedule[day];
            }
          }
        }

        return {
          plannedWorkouts: nextPlans,
          weeklySchedule: baseSchedule,
          // Explicitly re-adding a plan clears its deletion tombstone.
          deletedPlanIds: state.deletedPlanIds.filter((d) => d !== finalPlan.id),
        };
      }),

      updatePlannedWorkout: (id, plan) => {
        // FUNC-57: missing target is a true no-op.
        if (!get().plannedWorkouts.some((p) => p.id === id)) return;
        set((state) => {
        // Gauntlet DI-15: clamp prescription numbers at the boundary.
        plan = sanitizePlannedWorkout(plan);
        const nextPlans = state.plannedWorkouts.map(p => p.id === id ? stampEditedRow(plan) : p);
        let nextSchedule = state.weeklySchedule;
        if (nextSchedule) {
          const updatedSched = { ...nextSchedule };
          let changed = false;
          for (const day of DAYS_OF_WEEK) {
            if (updatedSched[day]?.workoutPlanId === id) {
              updatedSched[day] = {
                ...updatedSched[day],
                customTitle: plan.name,
                bodyParts: getWorkoutBodyParts(plan.exercises),
              };
              changed = true;
            }
          }
          if (changed) nextSchedule = updatedSched;
        }
        return {
          plannedWorkouts: nextPlans,
          weeklySchedule: nextSchedule,
        };
        });
        // FUNC-57: plan content feeds the athlete model.
        get().refreshAthleteModel();
      },

      clearDeletedPlanIds: (ids) => set((state) => ({
        deletedPlanIds: state.deletedPlanIds.filter((d) => !ids.includes(d)),
        tombstoneStamps: clearTombstoneStamps(state.tombstoneStamps, 'planned_workouts', ids),
      })),

      deletePlannedWorkout: (id) => {
        // FUNC-57: missing target — no tombstone, no schedule rewire.
        if (!get().plannedWorkouts.some((p) => p.id === id)) return;
        set((state) => {
        const nextPlans = state.plannedWorkouts.filter(p => p.id !== id);
        let nextSchedule = state.weeklySchedule;
        if (nextSchedule) {
          const updatedSched = { ...nextSchedule };
          let changed = false;
          for (const day of DAYS_OF_WEEK) {
            if (updatedSched[day]?.workoutPlanId === id) {
              const fallbackPlan = nextPlans[0];
              updatedSched[day] = fallbackPlan
                ? {
                    workoutPlanId: fallbackPlan.id,
                    customTitle: fallbackPlan.name,
                    bodyParts: getWorkoutBodyParts(fallbackPlan.exercises),
                  }
                : {
                    kind: 'rest',
                    customTitle: 'Rest Day',
                    bodyParts: [],
                  };
              changed = true;
            }
          }
          if (changed) nextSchedule = updatedSched;
        }
        return {
          plannedWorkouts: nextPlans,
          weeklySchedule: nextSchedule,
          // Tombstone the deletion so a stale server copy can never
          // resurrect this plan on the next sync pull.
          // The S1/S2 deletion stamp rides along via the §10 deletion API.
          ...applyDeletionToState(state, 'planned_workouts', [id]),
        };
        });
        get().refreshAthleteModel();
      },

      restorePlannedWorkout: (plan, index, prevSchedule, prevDeletedPlanIds) => set((state) => {
        if (state.plannedWorkouts.some((p) => p.id === plan.id)) return state;
        const nextPlans = [...state.plannedWorkouts];
        nextPlans.splice(clampInsertIndex(index, nextPlans.length), 0, plan);
        return {
          plannedWorkouts: nextPlans,
          // deletePlannedWorkout rewired schedule refs to a fallback
          // plan and tombstoned the id — undo restores both snapshots.
          weeklySchedule: prevSchedule,
          deletedPlanIds: prevDeletedPlanIds,
        };
      }),

      setPlannedWorkouts: (plans) => set((state) => {
        const currentSched = state.weeklySchedule;
        const validPlanIds = new Set(plans.map(p => p.id));
        const hasValidSchedule = currentSched && Object.values(currentSched).some(
          d => d.workoutPlanId && d.workoutPlanId !== 'rest' && validPlanIds.has(d.workoutPlanId)
        );
        const nextSchedule = hasValidSchedule ? currentSched : buildDefaultWeeklySchedule(plans, state.trainingProfile?.daysPerWeek || 4);
        return {
          // R1/DI-08: callers mix existing plans (keep their stamps —
          // refreshing them would falsify recency) with new plans
          // (stamp at introduction).
          plannedWorkouts: plans.map((p) => stampNewRow(p)),
          weeklySchedule: nextSchedule,
          // A full list replacement (backup restore / onboarding accept)
          // restores the listed plans: drop their tombstones.
          deletedPlanIds: state.deletedPlanIds.filter((d) => !validPlanIds.has(d)),
        };
      }),

      addFavoriteFood: (food) => set((state) => ({
        favoriteFoods: [
          {
            ...sanitizeFavoriteFood(food),
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fav_${Date.now()}`
          },
          ...state.favoriteFoods.filter(f => f.name.toLowerCase() !== food.name.toLowerCase())
        ]
      })),

      updateFavoriteFood: (id, updated) => set((state) => ({
        favoriteFoods: state.favoriteFoods.map((f) =>
          f.id === id ? sanitizeFavoriteFood({ ...f, ...updated }) : f,
        ),
      })),

      deleteFavoriteFood: (id) => set((state) => ({
        favoriteFoods: state.favoriteFoods.filter(f => f.id !== id && f.name.toLowerCase() !== id.toLowerCase())
      })),

      clearAllFavoriteFoods: () => set({ favoriteFoods: [] }),

      addCustomFood: (food) => {
        // P4-C2P: custom-food numerics capped at create (same caps
        // as favorite/persist) — the returned record is the capped
        // one actually stored.
        const created: CustomFood = sanitizeFavoriteFood({
          ...food,
          id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `custom_${Date.now()}`,
          createdAt: new Date().toISOString(),
        });
        set((state) => ({
          // Same name (case-insensitive) replaces the older version —
          // "my dal" should evolve, not duplicate.
          customFoods: [
            created,
            ...state.customFoods.filter(
              (f) => f.name.toLowerCase() !== food.name.toLowerCase()
            ),
          ],
        }));
        return created;
      },

      updateCustomFood: (id, updated) => set((state) => ({
        customFoods: state.customFoods.map((f) =>
          f.id === id ? sanitizeFavoriteFood({ ...f, ...updated }) : f,
        ),
      })),

      deleteCustomFood: (id) => set((state) => ({
        customFoods: state.customFoods.filter((f) => f.id !== id),
      })),

      setMealDayKind: (date, kind) => set((state) => {
        const next = { ...state.mealDayKinds };
        if (kind === null) delete next[date];
        else next[date] = kind;
        return { mealDayKinds: next };
      }),

      toggleFavoriteFood: (food) => {
        let isAdded = false;
        set((state) => {
          const existing = state.favoriteFoods.find(
            f => f.name.toLowerCase() === food.name.toLowerCase()
          );
          if (existing) {
            isAdded = false;
            return { favoriteFoods: state.favoriteFoods.filter(f => f.id !== existing.id) };
          } else {
            isAdded = true;
            const newFav: FavoriteFood = sanitizeFavoriteFood({
              id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fav_${Date.now()}`,
              name: food.name,
              defaultQuantity: food.quantity,
              unit: food.unit || 'g',
              calories: food.calories || 0,
              proteinG: food.proteinG || 0,
              carbsG: food.carbsG || 0,
              fatG: food.fatG || 0,
            });
            return { favoriteFoods: [newFav, ...state.favoriteFoods] };
          }
        });
        return isAdded;
      },

      logWater: (amountMl, date) => {
        const d = date || getLocalTodayStr();
        set((state) => {
          const current = state.waterLogs[d] || 0;
          const nextAmount = Math.max(0, current + amountMl);
          const batch: WaterLogBatch = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `water_${Date.now()}`,
            amountMl,
            timestamp: new Date().toISOString(),
          };
          return {
            waterLogs: { ...state.waterLogs, [d]: nextAmount },
            waterBatches: {
              ...state.waterBatches,
              [d]: [...(state.waterBatches[d] || []), batch],
            },
          };
        });
        // Award XP once per day for logging water (idempotent via date key).
        if (amountMl > 0) {
          get().awardXpEvents([{ id: xpEventId('water', d), type: 'water' }]);
        }
      },

      resetWater: (date) => set((state) => {
        const d = date || getLocalTodayStr();
        return {
          waterLogs: { ...state.waterLogs, [d]: 0 },
          waterBatches: { ...state.waterBatches, [d]: [] },
        };
      }),

      setHydrationConfig: (config) => set((state) => ({
        hydrationConfig: { ...state.hydrationConfig, ...config },
      })),

      toggleCreatine: (date, amountG) => set((state) => {
        const d = date || getLocalTodayStr();
        const existing = state.creatineLogs[d];
        const dose = amountG || state.creatineConfig?.dailyTargetG || 5;
        const wasTaken = !!existing?.taken;
        const nowTaken = !wasTaken;

        // Auto-decrement/increment container supply
        const currentSupply = state.creatineSupply?.currentAmountG ?? 500;
        const supplyDiff = nowTaken ? -dose : dose;
        const newSupplyAmount = Math.max(0, currentSupply + supplyDiff);

        return {
          creatineLogs: {
            ...state.creatineLogs,
            [d]: {
              taken: nowTaken,
              amountG: dose,
              timestamp: nowTaken ? new Date().toISOString() : undefined,
            },
          },
          creatineSupply: {
            containerG: state.creatineSupply?.containerG ?? 500,
            currentAmountG: newSupplyAmount,
            lastUpdated: d,
          },
        };
      }),

      setCreatineConfig: (config) => set((state) => ({
        creatineConfig: { ...state.creatineConfig, ...config },
      })),

      updateCreatineSupply: (supply) => set((state) => ({
        creatineSupply: {
          containerG: state.creatineSupply?.containerG ?? 500,
          currentAmountG: state.creatineSupply?.currentAmountG ?? 500,
          lastUpdated: getLocalTodayStr(),
          ...supply,
        },
      })),

      refillCreatineSupply: (containerG) => set((state) => {
        const size = containerG || state.creatineSupply?.containerG || 500;
        return {
          creatineSupply: {
            containerG: size,
            currentAmountG: size,
            lastUpdated: getLocalTodayStr(),
          },
        };
      }),

      setDayType: (date, type) => set((state) => ({
        dayTypeOverrides: { ...state.dayTypeOverrides, [date]: type },
      })),

      toggleGymToday: (date) => {
        let isMarked = false;
        set((state) => {
          const d = date || getLocalTodayStr();
          const current = !!state.gymLogs?.[d];
          isMarked = !current;
          return {
            gymLogs: {
              ...(state.gymLogs || {}),
              [d]: isMarked,
            },
          };
        });
        return isMarked;
      },

      logQuickProtein: (proteinG, date) => set((state) => {
        const d = date || getLocalTodayStr();
        const existingIndex = state.meals.findIndex((m) => m.date === d && m.name === 'Quick Protein');
        const newFood: FoodItem = {
          name: `Protein Boost (${proteinG}g)`,
          quantity: proteinG,
          unit: 'g',
          calories: Math.round(proteinG * 4),
          proteinG,
          carbsG: 0,
          fatG: 0,
        };

        if (existingIndex >= 0) {
          const updatedMeals = [...state.meals];
          const existingMeal = updatedMeals[existingIndex];
          updatedMeals[existingIndex] = stampEditedRow({
            ...existingMeal,
            foods: [...existingMeal.foods, newFood],
          });
          return { meals: updatedMeals };
        } else {
          const newMeal: MealEntry = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `meal_${Date.now()}`,
            date: d,
            name: 'Quick Protein',
            foods: [newFood],
            updatedAt: new Date().toISOString(),
          };
          return { meals: [newMeal, ...state.meals] };
        }
      }),

      saveWorkoutDraft: (draft) => {
        // §15 (Phase 3.3): the draft persists exactly as given —
        // including a zero-exercise draft, which is a REAL state:
        // it carries the session's start timestamp, and the
        // elapsed timer derives from it across remounts (final-cert
        // J2.3). An earlier §15 draft of this change cleared the
        // slot on empty exercises; the J2.3 gate caught that as a
        // regression and it was reverted the same day.
        if (!draft) {
          set({ activeWorkoutDraft: null });
          return;
        }
        const sanitizedExercises = (draft.exercises || []).map((ex) => ({
          ...ex,
          sets: (ex.sets || []).map((s) => {
            let cleanWeight: number | undefined = undefined;
            if (typeof s.weight === 'number' && !isNaN(s.weight)) {
              cleanWeight = s.weight;
            } else if (typeof s.weight === 'string' && (s.weight as string).trim() !== '') {
              const p = parseFloat(s.weight as string);
              if (!isNaN(p)) cleanWeight = p;
            }
            return {
              ...s,
              weight: cleanWeight,
            };
          }),
        }));
        set({
          activeWorkoutDraft: {
            ...draft,
            exercises: sanitizedExercises,
          },
        });
      },
      clearWorkoutDraft: () => set({ activeWorkoutDraft: null }),

      savePortionPreference: (foodName, grams) =>
        set((state) => ({
          userPortionPreferences: {
            ...state.userPortionPreferences,
            [foodName.toLowerCase().trim()]: grams,
          },
        })),


      setTrainingProfile: (profileUpdates) =>
        set((state) => ({
          trainingProfile: { ...state.trainingProfile, ...profileUpdates },
        })),



      // Lifter Twin & Decisions Ledger Handlers
      acceptTrainingDecision: (exerciseName: string, decision?: TrainingDecision) => {
        set((state) => {
          const existing = state.trainingDecisions[exerciseName] || decision;
          if (!existing) return state;
          const updated: TrainingDecision = {
            ...existing,
            status: 'accepted',
            timestamp: new Date().toISOString(),
          };
          return {
            trainingDecisions: {
              ...state.trainingDecisions,
              [exerciseName]: updated,
            },
            decisionsLedgerHistory: [updated, ...state.decisionsLedgerHistory.filter((d) => d.id !== existing.id).slice(0, 49)],
          };
        });
      },

      overrideTrainingDecision: (exerciseName: string, customWeight?: number, decision?: TrainingDecision) => {
        set((state) => {
          const existing = state.trainingDecisions[exerciseName] || decision;
          if (!existing) return state;
          const updated: TrainingDecision = {
            ...existing,
            status: 'overridden',
            userOverrideWeight: customWeight ?? existing.previousPerformance.weight,
            timestamp: new Date().toISOString(),
          };
          return {
            trainingDecisions: {
              ...state.trainingDecisions,
              [exerciseName]: updated,
            },
            decisionsLedgerHistory: [updated, ...state.decisionsLedgerHistory.filter((d) => d.id !== existing.id).slice(0, 49)],
          };
        });
      },

      dismissTrainingDecision: (exerciseName: string, decision?: TrainingDecision) => {
        set((state) => {
          const existing = state.trainingDecisions[exerciseName] || decision;
          if (!existing) return state;
          const updated: TrainingDecision = {
            ...existing,
            status: 'dismissed',
            timestamp: new Date().toISOString(),
          };
          return {
            trainingDecisions: {
              ...state.trainingDecisions,
              [exerciseName]: updated,
            },
            decisionsLedgerHistory: [updated, ...state.decisionsLedgerHistory.filter((d) => d.id !== existing.id).slice(0, 49)],
          };
        });
      },

      recordTrainingDecision: (decision: TrainingDecision) => {
        set((state) => ({
          trainingDecisions: {
            ...state.trainingDecisions,
            [decision.exerciseName]: decision,
          },
          decisionsLedgerHistory: [decision, ...state.decisionsLedgerHistory.filter((d) => d.id !== decision.id).slice(0, 49)],
        }));
      },

      refreshLifterProfile: () => {
        set((state) => ({
          lifterProfile: generateLifterTwinProfile(state.workouts, state.profile?.unit || 'kg'),
        }));
      },

      refreshAthleteModel: () => {
        set((state) => ({
          athleteModel: buildAthleteModel(
            {
              workouts: state.workouts,
              dailyCheckins: state.dailyCheckins,
              weeklySchedule: state.weeklySchedule,
              plannedWorkouts: state.plannedWorkouts,
              readinessHistory: state.coach?.readinessHistory || [],
              profileCreatedAt: state.profile?.createdAt ?? null,
            },
            getLocalTodayStr()
          ),
        }));
      },

      // ── Coach blocks (PR-B) ──────────────────────────────────────────────
      proposeCoachBlock: (intake) => {
        const state = get();
        const todayStr = getLocalTodayStr();
        // Weekday continuity: the days the ACTIVE block's plans are
        // actually scheduled on right now (which already reflects any
        // manual moves the lifter made) are the days the next block
        // keeps, when the day count is unchanged.
        const activePlanIds = new Set(state.coachBlocks.activeBlock?.planIds ?? []);
        const currentWeekdays = (
          ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const
        ).filter((d) => {
          const pid = state.weeklySchedule?.[d]?.workoutPlanId;
          return typeof pid === 'string' && activePlanIds.has(pid);
        });
        const proposal = generateBlockProposal({
          intake,
          athleteModel: state.athleteModel,
          prs: state.prs,
          workouts: state.workouts,
          existingPlans: state.plannedWorkouts,
          unit: state.profile?.unit ?? 'kg',
          todayStr,
          // §D2: the phase comes from the ONE derivation
          // (nutrition-phase.ts) — the same one Fuel's calorie
          // targets are clamped by. It yields 'deficit' only for
          // an adult lose_fat goal; minors and unknown-age
          // profiles are maintenance-only, so a minor's block
          // never carries a deficit (Phase 3 Task 3.1 rule,
          // preserved inside the derivation).
          nutritionPhase: deriveNutritionPhase(intake.goal, state.profile?.age),
          bodyweightKg: state.profile?.bodyweightKg,
          ageYears: state.profile?.age,
          dislikedExercises: state.trainingProfile?.dislikedExercises ?? [],
          currentWeekdays: currentWeekdays.length > 0 ? [...currentWeekdays] : undefined,
        });
        set({ coachBlocks: { ...state.coachBlocks, pendingProposal: proposal } });
        return proposal;
      },

      dismissBlockProposal: () => {
        set((state) => {
          const pending = state.coachBlocks.pendingProposal;
          if (!pending) return state;
          // §19: dismissal is recorded under the one convention —
          // status 'dismissed' — not just a cleared slot.
          return {
            coachBlocks: {
              ...state.coachBlocks,
              pendingProposal: null,
              dismissedProposals: [
                {
                  ...pending,
                  status: 'dismissed' as const,
                  dismissedOn: getLocalTodayStr(),
                },
                ...(state.coachBlocks.dismissedProposals ?? []),
              ].slice(0, MAX_DISMISSED_PROPOSALS),
            },
          };
        });
      },

      settleCoachBlocks: () => {
        const state = get();
        const settled = settleCoachBlocksState(state.coachBlocks, getLocalTodayStr());
        if (settled !== state.coachBlocks) set({ coachBlocks: settled });
      },

      updatePendingProposal: (edited) => {
        const pending = get().coachBlocks.pendingProposal;
        if (!pending || !edited || edited.id !== pending.id) return false;
        set((state) => ({
          coachBlocks: { ...state.coachBlocks, pendingProposal: edited },
        }));
        return true;
      },

      approveBlockProposal: (editedProposal) => {
        const state = get();
        const pending = state.coachBlocks.pendingProposal;
        if (!pending) return false;
        // An edited copy is only honoured when it IS the pending
        // proposal (same id) — anything else is ignored, never trusted.
        const proposal =
          editedProposal && editedProposal.id === pending.id ? editedProposal : pending;
        const todayStr = getLocalTodayStr();
        const previous = state.coachBlocks.activeBlock;
        // F-02: clearing the outgoing block's schedule residue happens
        // inside materializeProposal (it retires every superseded coach
        // block's days); only the archive label is decided here.
        const { plans, schedule, activeBlock } = materializeProposal(
          proposal,
          state.plannedWorkouts,
          state.weeklySchedule,
          todayStr
        );
        // Refuse a 0-plan materialization: every day empty (injuries +
        // equipment + session limits) used to create an "active" block
        // with no plans in it — a block that could never run. The
        // proposal stays pending so the user can adjust and retry.
        if (plans.length === state.plannedWorkouts.length) return false;
        // §19: archiving goes through the one helper — cap overflow
        // folds into the compacted count, never a silent drop.
        const archivedPrevious = previous
          ? archivePastBlock(
              state.coachBlocks.pastBlocks,
              {
                ...previous,
                // F-02: a block swapped out before its final week
                // did not complete — label it 'replaced'. Only a
                // block that had already run its course is
                // truthfully 'completed'.
                status: (isBlockEnded(previous, todayStr)
                  ? 'completed'
                  : 'replaced') as 'completed' | 'replaced',
              },
              state.coachBlocks.compactedBlockCount ?? 0
            )
          : null;
        set({
          plannedWorkouts: plans,
          weeklySchedule: schedule,
          coachBlocks: {
            ...state.coachBlocks,
            pendingProposal: null,
            activeBlock,
            pastBlocks: archivedPrevious
              ? archivedPrevious.pastBlocks
              : state.coachBlocks.pastBlocks,
            compactedBlockCount: archivedPrevious
              ? archivedPrevious.compactedBlockCount
              : state.coachBlocks.compactedBlockCount,
          },
        });
        // The schedule changed shape — rebuild through the store's own
        // action so its invariants (and any schedule-keyed derivations)
        // stay the single source of truth.
        get().refreshAthleteModel();
        return true;
      },

      adoptPlanForCoaching: (planId) => {
        const state = get();
        const plan = state.plannedWorkouts.find((p) => p.id === planId);
        if (!plan) return;
        set({
          coachBlocks: {
            ...state.coachBlocks,
            adoptedPlans: {
              ...state.coachBlocks.adoptedPlans,
              [planId]: {
                planId,
                adoptedOn: getLocalTodayStr(),
                schemes: deriveAdoptionSchemes(plan, state.athleteModel),
              },
            },
          },
        });
      },

      unadoptPlanForCoaching: (planId) => {
        set((state) => {
          const adoptedPlans = { ...state.coachBlocks.adoptedPlans };
          delete adoptedPlans[planId];
          return { coachBlocks: { ...state.coachBlocks, adoptedPlans } };
        });
      },

      refreshPlateauProposals: () => {
        const state = get();
        try {
          const stalls = detectStalls(state.workouts);
          const acknowledgedKeys = new Set<string>(
            Object.entries(state.coach?.stallFlags ?? {})
              .filter(([, v]) => (v as { acknowledged?: boolean })?.acknowledged)
              .map(([k]) => k.trim().toLowerCase())
          );
          const planIdByExerciseKey = managedPlanIdByExerciseKey(
            state.coachBlocks,
            state.plannedWorkouts
          );
          // Swap hygiene context: the plans themselves (no duplicate
          // names after a swap) plus the exclusions already in force —
          // the active block's declared injury/intake bans and the
          // athlete model's pain flags.
          const bannedFamilies = getInjuryBannedFamilies(
            state.coachBlocks.activeBlock?.intake.limitations ?? []
          );
          for (const f of state.athleteModel?.pain.flaggedFamilies ?? []) {
            bannedFamilies.add(f);
          }
          const fresh = buildPlateauProposals({
            stalls,
            blocks: state.coachBlocks,
            planIdByExerciseKey,
            acknowledgedKeys,
            todayStr: getLocalTodayStr(),
            plans: state.plannedWorkouts,
            bannedFamilies,
            recentPainKeys: new Set(
              state.athleteModel?.pain.recentPainExerciseKeys ?? []
            ),
          });
          if (fresh.length === 0) return;
          const withSnapshots = snapshotPlateauExpectations(fresh, state.plannedWorkouts);
          set({
            coachBlocks: {
              ...state.coachBlocks,
              plateauProposals: [...state.coachBlocks.plateauProposals, ...withSnapshots].slice(-12),
            },
          });
        } catch {
          /* plateau proposals are best-effort, never block the app */
        }
      },

      applyPlateauProposal: (proposalId) => {
        const state = get();
        const proposal = state.coachBlocks.plateauProposals.find((p) => p.id === proposalId);
        if (!proposal || proposal.status !== 'pending') return;
        const plan = state.plannedWorkouts.find((p) => p.id === proposal.planId);
        if (!plan) return;
        const active = state.coachBlocks.activeBlock;
        const inBlock = active && active.status === 'active' && active.planIds.includes(plan.id);
        const schemes = inBlock
          ? active.schemes
          : state.coachBlocks.adoptedPlans[plan.id]?.schemes;
        if (!schemes) return;
        const result = applyPlateauProposalToPlan(plan, schemes, proposal, getLocalTodayStr());
        if ('error' in result) {
          // Stale (plan changed since the proposal) or the exercise is
          // gone: retire the proposal instead of editing blind.
          set({
            coachBlocks: {
              ...state.coachBlocks,
              plateauProposals: state.coachBlocks.plateauProposals.map((p) =>
                p.id === proposalId ? { ...p, status: 'dismissed' as const } : p
              ),
            },
          });
          return;
        }
        const planChanged =
          JSON.stringify(result.plan.exercises) !== JSON.stringify(plan.exercises);
        set({
          ...(planChanged
            ? { plannedWorkouts: state.plannedWorkouts.map((p) => (p.id === plan.id ? result.plan : p)) }
            : {}),
          coachBlocks: {
            ...state.coachBlocks,
            activeBlock: inBlock && active ? { ...active, schemes: result.schemes } : active,
            adoptedPlans:
              !inBlock && state.coachBlocks.adoptedPlans[plan.id]
                ? {
                    ...state.coachBlocks.adoptedPlans,
                    [plan.id]: {
                      ...state.coachBlocks.adoptedPlans[plan.id],
                      schemes: result.schemes,
                    },
                  }
                : state.coachBlocks.adoptedPlans,
            plateauProposals: state.coachBlocks.plateauProposals.map((p) =>
              p.id === proposalId ? { ...p, status: 'applied' as const } : p
            ),
          },
        });
      },

      dismissPlateauProposal: (proposalId) => {
        set((state) => ({
          coachBlocks: {
            ...state.coachBlocks,
            plateauProposals: state.coachBlocks.plateauProposals.map((p) =>
              p.id === proposalId ? { ...p, status: 'dismissed' as const } : p
            ),
          },
        }));
      },

      // ── Weekly reviews (PR-C) ────────────────────────────────────────────
      refreshWeeklyReview: () => {
        const state = get();
        const todayStr = getLocalTodayStr();
        const monday = lastCompletedWeekMonday(todayStr);
        try {
          const review = buildWeeklyReview({
            anyDateInWeek: monday,
            workouts: state.workouts,
            plannedWorkouts: state.plannedWorkouts,
            weeklySchedule: state.weeklySchedule,
            athleteModel: state.athleteModel,
            coachBlocks: state.coachBlocks,
            prs: state.prs,
            dailyCheckins: state.dailyCheckins ?? {},
            policyRecords: Object.values(state.policyDecisionRecords ?? {}),
            stalls: detectStalls(state.workouts),
            unit: state.profile?.unit ?? 'kg',
            bodyweightKg: state.profile?.bodyweightKg,
            profileCreatedAt: state.profile?.createdAt ?? null,
            todayStr,
            // Coach bridge (B3): form-check sessions live in localStorage;
            // read them through the cycle-free storage leaf (the full
            // repository imports this store, so it cannot be imported here).
            formSessions: readFormSessions(),
          });
          // Gauntlet Cycle 2 (B-01): the review is a live aggregation, not
          // a write-once snapshot. The old guard returned early once a
          // review for the week existed, so a review generated before a
          // session was logged — e.g. on first Home mount, before the
          // user past-logged that week's Sunday session — kept showing
          // "No sessions" forever, while live surfaces (matrix, trends)
          // counted the session. Rebuild on every refresh, preserving
          // only the user's own markers: seen, and applied schedule-move
          // revisions. One entry per weekMonday is still enforced
          // (filter + append), so no duplicates can accumulate.
          const prev = state.weeklyReviews.find((r) => r.weekMonday === monday);
          if (prev?.seen) review.seen = true;
          if (prev) {
            const appliedPlanIds = new Set<string>();
            for (const r of prev.revisions) {
              if (r.kind === 'schedule_move' && r.applied) appliedPlanIds.add(r.planId);
            }
            if (appliedPlanIds.size > 0) {
              review.revisions = review.revisions.map((r) =>
                r.kind === 'schedule_move' && appliedPlanIds.has(r.planId)
                  ? { ...r, applied: true }
                  : r
              );
            }
          }
          set({
            weeklyReviews: [
              ...state.weeklyReviews.filter((r) => r.weekMonday !== monday),
              review,
            ].slice(-12),
          });
        } catch {
          /* reviews are best-effort, never block the app */
        }
      },

      markWeeklyReviewSeen: (weekMonday) => {
        set((state) => ({
          weeklyReviews: state.weeklyReviews.map((r) =>
            r.weekMonday === weekMonday ? { ...r, seen: true } : r
          ),
        }));
      },

      applyScheduleRevision: (weekMonday) => {
        const state = get();
        const review = state.weeklyReviews.find((r) => r.weekMonday === weekMonday);
        const revision = review?.revisions.find(
          (r) => r.kind === 'schedule_move' && !r.applied
        );
        if (!review || !revision || revision.kind !== 'schedule_move') return;
        const plan = state.plannedWorkouts.find((p) => p.id === revision.planId);
        if (!plan) return;
        // The proposal was made when toDay was free. If the athlete has
        // since scheduled something else there, the proposal is stale —
        // never overwrite a newer decision silently.
        // §18: via the one read (dayPlanRef); writes carry `kind`.
        const targetRef = dayPlanRef(state.weeklySchedule[revision.toDay]);
        if (targetRef.kind === 'plan' && targetRef.planId !== revision.planId) {
          return;
        }
        const nextSchedule: WeeklySchedule = { ...state.weeklySchedule };
        nextSchedule[revision.fromDay] = { kind: 'rest' };
        nextSchedule[revision.toDay] = {
          kind: 'plan',
          workoutPlanId: revision.planId,
          bodyParts: getWorkoutBodyParts(plan.exercises),
        };
        set({
          weeklySchedule: nextSchedule,
          weeklyReviews: state.weeklyReviews.map((r) =>
            r.weekMonday === weekMonday
              ? {
                  ...r,
                  revisions: r.revisions.map((rev) =>
                    rev.kind === 'schedule_move' ? { ...rev, applied: true } : rev
                  ),
                }
              : r
          ),
        });
      },

      completeActiveBlock: () => {
        set((state) => {
          const active = state.coachBlocks.activeBlock;
          if (!active) return state;
          // §19: same archive helper as approve/settle.
          const archived = archivePastBlock(
            state.coachBlocks.pastBlocks,
            { ...active, status: 'completed' as const },
            state.coachBlocks.compactedBlockCount ?? 0
          );
          return {
            coachBlocks: {
              ...state.coachBlocks,
              activeBlock: null,
              pastBlocks: archived.pastBlocks,
              compactedBlockCount: archived.compactedBlockCount,
            },
          };
        });
      },

      // Policy v0 Decisions Ledger Handlers
      acceptPolicyDecision: (id: string) => {
        set((state) => {
          const existing =
            state.policyDecisionRecords[id] ||
            state.policyDecisionsLedgerHistory.find((d) => d.id === id);

          // Transition guard: decision must exist and be in 'pending' status
          if (!existing || existing.status !== 'pending') {
            return state;
          }

          const updated: TrainingDecisionRecord = {
            ...existing,
            status: 'accepted',
            acceptedAt: new Date().toISOString(),
          };

          const nextRecords = {
            ...state.policyDecisionRecords,
            [updated.id]: updated,
          };

          const nextHistory = state.policyDecisionsLedgerHistory.map((d) =>
            d.id === updated.id ? updated : d
          );
          if (!state.policyDecisionsLedgerHistory.some((d) => d.id === updated.id)) {
            nextHistory.unshift(updated);
          }

          return {
            policyDecisionRecords: nextRecords,
            policyDecisionsLedgerHistory: nextHistory.slice(0, 50),
          };
        });
      },

      overridePolicyDecision: (
        id: string,
        override?: { customWeight?: number; customReps?: number; reason?: string }
      ) => {
        set((state) => {
          const existing =
            state.policyDecisionRecords[id] ||
            state.policyDecisionsLedgerHistory.find((d) => d.id === id);

          // Transition guard: decision must exist and be in 'pending' status
          if (!existing || existing.status !== 'pending') {
            return state;
          }
          // FUNC-51: validate at the store boundary. 0 is a valid
          // bodyweight override; negative/NaN/Infinity/huge is not.
          const unit = existing.proposedPrescription.unit;
          const maxWeight = unit === 'lbs' ? 1102 : 500;
          const cw = override?.customWeight;
          const cr = override?.customReps;
          if (
            (cw !== undefined && (!Number.isFinite(cw) || cw < 0 || cw > maxWeight)) ||
            (cr !== undefined && (!Number.isFinite(cr) || cr < 1 || cr > 100))
          ) {
            return state;
          }

          const updated: TrainingDecisionRecord = {
            ...existing,
            status: 'overridden',
            userOverride: {
              customWeight: cw === undefined ? undefined : Math.round(cw * 10) / 10,
              customReps: cr === undefined ? undefined : Math.floor(cr),
              overrideReason: override?.reason,
              overriddenAt: new Date().toISOString(),
            },
          };

          const nextRecords = {
            ...state.policyDecisionRecords,
            [updated.id]: updated,
          };

          const nextHistory = state.policyDecisionsLedgerHistory.map((d) =>
            d.id === updated.id ? updated : d
          );
          if (!state.policyDecisionsLedgerHistory.some((d) => d.id === updated.id)) {
            nextHistory.unshift(updated);
          }

          return {
            policyDecisionRecords: nextRecords,
            policyDecisionsLedgerHistory: nextHistory.slice(0, 50),
          };
        });
      },

      dismissPolicyDecision: (id: string) => {
        set((state) => {
          const existing =
            state.policyDecisionRecords[id] ||
            state.policyDecisionsLedgerHistory.find((d) => d.id === id);

          // Transition guard: decision must exist and be in 'pending' status
          if (!existing || existing.status !== 'pending') {
            return state;
          }

          const updated: TrainingDecisionRecord = {
            ...existing,
            status: 'dismissed',
            dismissedAt: new Date().toISOString(),
          };

          const nextRecords = {
            ...state.policyDecisionRecords,
            [updated.id]: updated,
          };

          const nextHistory = state.policyDecisionsLedgerHistory.map((d) =>
            d.id === updated.id ? updated : d
          );
          if (!state.policyDecisionsLedgerHistory.some((d) => d.id === updated.id)) {
            nextHistory.unshift(updated);
          }

          return {
            policyDecisionRecords: nextRecords,
            policyDecisionsLedgerHistory: nextHistory.slice(0, 50),
          };
        });
      },

      clearPolicyDecisions: () => {
        set({
          policyDecisionRecords: {},
          policyDecisionsLedgerHistory: [],
          policyDecisionApplications: [],
        });
      },

      applyPolicyDecisionToFuturePrescription: (
        options: ApplyPolicyDecisionOptions
      ): ApplyPolicyDecisionResult => {
        const state = get();
        const { decisionId, targetPlanId, targetExerciseIndex, targetExerciseId } = options;

        const decision =
          state.policyDecisionRecords[decisionId] ||
          state.policyDecisionsLedgerHistory.find((d) => d.id === decisionId);

        if (!decision) {
          return {
            success: false,
            error: 'decision_not_found',
            message: `Decision record '${decisionId}' was not found.`,
          };
        }

        const plan = state.plannedWorkouts.find((p) => p.id === targetPlanId);
        if (!plan) {
          return {
            success: false,
            error: 'plan_not_found',
            message: `Target workout plan '${targetPlanId}' was not found.`,
          };
        }

        const validation = validatePolicyDecisionApplication(
          decision,
          plan,
          targetExerciseIndex,
          targetExerciseId,
          state.policyDecisionApplications
        );

        if (!validation.valid) {
          return {
            success: false,
            error: validation.error,
            message: validation.message,
          };
        }

        const resolvedIndex = validation.targetExerciseIndex!;
        const targetExercise = plan.exercises[resolvedIndex];

        // If targets are already applied, handle idempotently without mutating or creating duplicate audits
        if (validation.alreadyApplied) {
          const existingAudit = state.policyDecisionApplications?.find(
            (a) =>
              a.decisionId === decision.id &&
              a.targetPlanId === plan.id &&
              (targetExercise.id ? a.targetExerciseId === targetExercise.id : a.targetExerciseIndex === resolvedIndex)
          );
          return {
            success: true,
            alreadyApplied: true,
            message: validation.message,
            auditRecord: existingAudit,
            targetPlan: plan,
          };
        }

        const timestamp = new Date().toISOString();
        const auditId = `audit_app_${decision.id}_${plan.id}_${Date.now()}`;

        const previousPrescription = {
          weight: targetExercise.targetWeight,
          reps: targetExercise.targetReps,
          sets: targetExercise.targetSets,
          unit: targetExercise.targetUnit,
          targetRpe: targetExercise.targetRpe,
        };

        const appliedPrescription = {
          weight: decision.proposedPrescription.weight,
          reps: decision.proposedPrescription.reps,
          sets: decision.proposedPrescription.sets ?? targetExercise.targetSets,
          unit: decision.proposedPrescription.unit,
          targetRpe: decision.proposedPrescription.targetRpe ?? targetExercise.targetRpe,
        };

        const auditRecord: PolicyDecisionApplicationAudit = {
          id: auditId,
          decisionId: decision.id,
          policyVersion: '0.1.0',
          targetPlanId: plan.id,
          targetPlanName: plan.name,
          targetExerciseId: targetExercise.id,
          targetExerciseName: targetExercise.name,
          targetExerciseIndex: resolvedIndex,
          previousPrescription,
          appliedPrescription,
          appliedAt: timestamp,
          actionSource: 'athlete_confirmed',
          status: 'applied',
        };

        // Construct updated plan narrowly: preserve order, other exercises, sets, notes, metadata
        const updatedExercises = plan.exercises.map((ex, idx) => {
          if (idx !== resolvedIndex) return ex;
          return {
            ...ex,
            targetWeight: decision.proposedPrescription.weight,
            targetReps: decision.proposedPrescription.reps,
            targetUnit: decision.proposedPrescription.unit,
            targetRpe: decision.proposedPrescription.targetRpe ?? ex.targetRpe,
            targetSets: decision.proposedPrescription.sets ?? ex.targetSets,
          };
        });

        const updatedPlan: PlannedWorkout = {
          ...plan,
          exercises: updatedExercises,
        };

        const updatedPlannedWorkouts = state.plannedWorkouts.map((p) =>
          p.id === plan.id ? updatedPlan : p
        );

        // Update decision record with application metadata
        const updatedDecision: TrainingDecisionRecord = {
          ...decision,
          appliedAt: timestamp,
          appliedTargetPlanId: plan.id,
          appliedTargetPlanName: plan.name,
          appliedTargetExerciseName: targetExercise.name,
          appliedTargetExerciseId: targetExercise.id,
          appliedTargetExerciseIndex: resolvedIndex,
        };

        const nextRecords = {
          ...state.policyDecisionRecords,
          [updatedDecision.id]: updatedDecision,
        };

        const nextHistory = state.policyDecisionsLedgerHistory.map((d) =>
          d.id === updatedDecision.id ? updatedDecision : d
        );
        if (!state.policyDecisionsLedgerHistory.some((d) => d.id === updatedDecision.id)) {
          nextHistory.unshift(updatedDecision);
        }

        const nextApplications = [auditRecord, ...(state.policyDecisionApplications || [])].slice(0, 100);

        set({
          plannedWorkouts: updatedPlannedWorkouts,
          policyDecisionRecords: nextRecords,
          policyDecisionsLedgerHistory: nextHistory.slice(0, 50),
          policyDecisionApplications: nextApplications,
        });

        return {
          success: true,
          message: `Successfully applied recommendation for ${targetExercise.name} to '${plan.name}': ${decision.proposedPrescription.weight} ${decision.proposedPrescription.unit} × ${decision.proposedPrescription.reps} reps.`,
          auditRecord,
          targetPlan: updatedPlan,
        };
      },

      clearAllData: (options?: { convergeOnly?: boolean }) => {
        // FUNC-12: spread the shared fresh-history slate instead of
        // hand-listing slices. The hand list omitted
        // activeWorkoutDraft / weeklySchedule / goals / dailyCheckins
        // / gymLogs / userPortionPreferences / customExerciseMuscles,
        // so purgeLocalAppData removed the blob and the NEXT persist
        // write re-serialized the previous user's draft + schedule
        // from memory. buildFreshHistoryState is the single slate
        // Start-fresh / logout / account-switch already share; the
        // explicit fields below are the ones it deliberately leaves
        // to callers. themeMode + notificationPreferences stay:
        // device preferences, kept by every reset path by design.
        set({
          ...buildFreshHistoryState(),
          profile: null,
          progressPhotos: [],
          uiPreferences: { ...DEFAULT_UI_PREFERENCES },
          userMode: 'beginner',
          lastActiveTab: 'home',
          lastProgressSubTab: 'overview',
          lastTrainSubTab: 'plans',
        });
        // Truly purge everything the app stored (see purgeLocalAppData).
        // Converge-only callers (purge broadcast from another tab)
        // skip everything below: their memory reset is the whole job,
        // and re-purging/re-claiming/re-marking would fight the
        // originating tab's reset.
        if (options?.convergeOnly) return;
        purgeLocalAppData();
        // Preview-fix B1b: the purge removes the leader record too,
        // leaving a vacuum the OLD leader's tick would win (a follower
        // tick re-claims when no record exists) — and then its stale
        // in-memory state would resurrect on its next write. Re-claim
        // synchronously, in the same task as the purge, so the old
        // leader's next tick sees a fresh record owned by this tab
        // and stays follower; the broadcast steps it down instantly
        // where BroadcastChannel is available.
        try {
          // P3-N2 opt-out: disk was just purged; the fresh slate
          // in memory is the truth, rehydrating would resurrect.
          getTabLeaderGuard()?.takeOver({ skipPromotionHandler: true });
        } catch {
          // The guard must never break the reset.
        }
        // Second-round B1b: purge broadcast marker (see
        // PURGE_MARKER_KEY). Written AFTER the purge so it survives
        // it; other tabs converge on the storage event, and pending
        // snapshot timers predating it abort at fire time.
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(PURGE_MARKER_KEY, String(Date.now()));
          }
        } catch {
          // The marker is best-effort; the purge itself already happened.
        }
      },

      logout: (options) => {
        // Final-cert SEC F-05: logout must also delete the app's Cache
        // Storage caches — the localStorage sweep alone left SW-cached
        // content behind for the next person on a shared device.
        void purgeAppCaches();
        // FE-06 (audit-3): the coach-chat thread lives in its own
        // persisted store — clear it on ANY logout, so one user's
        // conversation (their own words, grounded in their data)
        // never greets the next person on a shared device. The
        // persist middleware writes the cleared state; the explicit
        // removeItem covers a storage write racing the unload.
        try {
          useCoachChatStore.getState().clearCoachChat();
          if (typeof window !== 'undefined') localStorage.removeItem(COACH_CHAT_STORAGE_KEY);
        } catch {}
        if (typeof window !== 'undefined') {
          try {
            markLoggedOut();
            localStorage.removeItem('ascend_emergency_snapshot');
            localStorage.removeItem('ascend_profile');
            // §25: a saved onboarding resume point belongs to the
            // flow that created it — never greet the next person
            // on this device mid-flow.
            localStorage.removeItem('ascend_onboarding_screen');
          } catch {}
        }

        if (options?.clearLocalData) {
          // P2-F4: spread the canonical fresh-history slate, exactly
          // like clearAllData — the hand list this replaces omitted
          // activeWorkoutDraft / weeklySchedule / goals /
          // dailyCheckins / gymLogs / tombstoneStamps /
          // deletedWorkoutIds (and xp/streak/challenges/runProgram/
          // portion prefs/custom muscles), so they survived in
          // memory and the next set() re-persisted them under the
          // next profile. The explicit fields are the ones the
          // slate deliberately leaves to callers, mirroring
          // clearAllData; themeMode + notificationPreferences stay
          // (device preferences, kept by every reset path).
          set({
            ...buildFreshHistoryState(),
            profile: null,
            progressPhotos: [],
            uiPreferences: { ...DEFAULT_UI_PREFERENCES },
            userMode: 'beginner',
            lastActiveTab: 'home',
            lastProgressSubTab: 'overview',
            lastTrainSubTab: 'plans',
          });
          // PERF-3: cancel the pending debounced write so it cannot
          // recreate the blob this logout just removed.
          cancelMainStorePersist();
          if (typeof window !== 'undefined') {
            try {
              localStorage.removeItem('ascend_store');
              // Live-data mirrors outside the blob: photos load
              // synchronously at store creation and the legacy
              // mirrors feed disaster recovery, so leaving them
              // resurrects the cleared user on next boot. The
              // retained-history ARCHIVE is deliberately untouched
              // (pinned behaviour: this action never archives and
              // never deletes a previous archive; the full purge
              // paths — clearAllData / account deletion — own that).
              localStorage.removeItem(PROGRESS_PHOTOS_KEY);
              localStorage.removeItem('ascend_workouts');
              localStorage.removeItem('ascend_prs');
              localStorage.removeItem('ascend_meals');
              localStorage.removeItem('ascend_custom_barcodes');
            } catch {}
          }
          return;
        }

        // Logout-to-onboarding (user order): the keep-data logout used
        // to leave history live, so the !profile boot branch showed the
        // fork. Archive first (never deletes), then clear the same
        // fresh slate Start fresh uses, so the boot branch finds no
        // retained history and renders onboarding directly. Guarded on
        // retained history actually existing: a logout with nothing
        // retained must not overwrite a previous archive with an empty
        // one — and Log Out & Clear already wiped state before reaching
        // here, so it archives nothing. A failed archive write leaves
        // live state intact, so the fork still protects it (FND-06)
        // instead of history being lost silently.
        const live = get();
        if (
          hasRetainedHistory({
            workouts: live.workouts,
            meals: live.meals,
            plannedWorkouts: live.plannedWorkouts,
            prs: live.prs,
            bodyMetrics: live.bodyMetrics,
            prTargets: live.prTargets,
            macroGoals: live.macroGoals,
          })
        ) {
          if (get().archiveRetainedHistory()) {
            set({
              ...buildFreshHistoryState(),
              progressPhotos: [],
            });
            try {
              localStorage.removeItem('ascend_workouts');
              localStorage.removeItem('ascend_prs');
              localStorage.removeItem('ascend_meals');
              localStorage.removeItem(PROGRESS_PHOTOS_KEY);
            } catch {}
          }
        }

        set({
          profile: null,
          activeWorkoutDraft: null,
          lifterProfile: null,
          athleteModel: null,
        });
      },

      // FND-06: Start fresh WITHOUT deleting. Archive first (a failed
      // archive write aborts the whole operation — nothing is cleared
      // unless the old history is safely stored), then clear the live
      // slices. Deliberately NOT purgeLocalAppData: the purge would
      // remove the archive key just written. The logged-out flag stays
      // 'true' so disaster recovery stays gated off and cannot
      // resurrect the cleared history into the fresh profile. The
      // archive survives until a later Start fresh rotates it into
      // the previous generation (DI-13) or an explicit Delete WebApp
      // Data & Reset purges it.
      // Logout-to-onboarding + Start fresh share this write: a full
      // backup (storage.ts shape) appended via history-fork's §12
      // list write, which keeps one older generation recoverable
      // instead of destroying it. A failed write returns false and
      // the caller must NOT clear live state — the archive is the
      // only copy.
      archiveRetainedHistory: () => {
        if (typeof window === 'undefined') return false;
        const state = get();
        try {
          const archive = {
            ...buildFullBackup(state as unknown as Record<string, any>, {
              customBarcodes: getCustomBarcodes(),
              progressPhotos: state.progressPhotos || [],
            }),
            archivedAt: new Date().toISOString(),
          };
          // §12: the rotation is history-fork's single-key list
          // write — one setItem carries both generations, so the
          // older copy can no longer be lost to a silent half-write.
          return appendArchive(archive as Record<string, unknown>);
        } catch {
          return false;
        }
      },

      startFreshFromRetainedHistory: () => {
        if (typeof window === 'undefined') return false;
        if (!get().archiveRetainedHistory()) return false;
        set({
          profile: null,
          ...buildFreshHistoryState(),
          lastActiveTab: 'home',
        });
        try {
          // Legacy mirrors of the same archived data — removing them
          // is safe (the archive holds the copy) and stops the
          // disaster-recovery path from re-reading them.
          localStorage.removeItem('ascend_emergency_snapshot');
          localStorage.removeItem('ascend_profile');
          localStorage.removeItem('ascend_workouts');
          localStorage.removeItem('ascend_prs');
          localStorage.removeItem('ascend_meals');
          localStorage.removeItem(PROGRESS_PHOTOS_KEY);
        } catch {}
        // NEW (user decision, 2026-10-26): Start fresh no longer
        // strands the user on the onboarding start screen. The
        // archive above already holds the old history, so build the
        // same default profile untouched onboarding produces and land
        // on Today: ONBOARDING_DEFAULTS in Onboarding.tsx (beginner /
        // male / kg / 70 kg / 175 cm / 4 days / full gym / light
        // activity / non-vegetarian), NO name (audit-3 FE-21: never
        // invent one — the details form asks for a real name), no injuries, no DOB (age stays unset —
        // never fabricated), no plans (the plan offer is an onboarding
        // choice). Goals have no untouched value — onboarding requires
        // a choice — so use the repo's own fallback DEFAULT_GOALS
        // (['build_muscle']), the same fallback setProfile applies to
        // an empty goals list. Macro targets use the same derivation
        // onboarding calls, with age unspecified (the macro lib
        // defaults to 25 internally). setProfile also clears the
        // logged-out flag, exactly as a normal onboarding completion
        // does; disaster recovery has nothing to resurrect here
        // (snapshot + legacy keys deleted above). The guide flag is
        // cleared so the new user sees the guide once on first Today
        // arrival, same as a fresh onboarding completion.
        // Task 1.1: the 70 kg / 175 cm values here are placeholders,
        // exactly like an onboarding skip — they are flagged 'default'
        // on the profile below and NO macro goals are seeded from
        // them (onboarding stopped seeding default-derived targets;
        // this path mirrors it). Targets appear once the user enters
        // real stats (Fuel prompt / Edit Profile / Body Metrics).
        const store = get();
        store.setProfile({
          id: getOrCreateGuestId(),
          name: sanitizeAthleteName('', MAX_ATHLETE_NAME_LENGTH),
          gender: 'male',
          bodyweightKg: 70,
          bodyweightLbs: Math.round(kgToLbs(70) * 10) / 10,
          heightCm: 175,
          bodyweightSource: 'default',
          heightSource: 'default',
          unit: 'kg',
          dietPreference: 'non_vegetarian',
          // P3-P1: seeded, unanswered — safe suggestion pool.
          dietPreferenceSource: 'default',
          createdAt: new Date().toISOString(),
          goals: [...DEFAULT_GOALS],
          userMode: 'beginner',
        });
        store.setUserMode('beginner');
        store.setTrainingProfile({
          goal: 'build_muscle',
          experience: 'beginner',
          daysPerWeek: 4,
          preferredDurationMin: 45,
          equipment: 'full_gym',
          activityLevel: 'light',
          preferredSplit: 'upper_lower',
          dislikedExercises: [],
          injuriesOrLimitations: [],
          coachingStyle: 'balanced',
        });
        // Task 1.1: no macro-goal seeding here — see the provenance
        // note above. macroGoals stay null until real stats exist.
        return true;
      },

      // FND-06: restore the Start-fresh archive over the current live
      // state (the user confirms first, in Settings → Data & Account).
      // Store fields go through importAllData's validated path; the
      // side slices importAllData does not carry (photos, barcodes,
      // coach chat, Form Coach, AI-report log) go through the shared
      // restoreBackupSideData, exactly like a backup-file restore.
      // P4-M2A (Batch 17): this used to hand-restore only photos +
      // barcodes, silently leaving the CURRENT coach chat / Form
      // Coach sessions in place over the archived history — and an
      // archived empty chat must replace (no resurrection). Archive
      // creation (archiveRetainedHistory → buildFullBackup) already
      // includes those slices, explicitly empty when absent.
      // The archive itself is kept, so a restore is repeatable.
      restoreArchivedHistory: () => {
        if (typeof window === 'undefined') return false;
        try {
          // §12: the shared discriminated read — newest READABLE
          // generation (a corrupt newest slot falls back to the
          // previous generation instead of failing the restore).
          const archiveResult = readArchiveResult();
          if (archiveResult.kind !== 'found') return false;
          const parsed = archiveResult.archive as Record<string, any>;
          // Gauntlet R4: restoring the archive must NOT re-archive the
          // current state over it — the archive stays repeatable.
          const ok = get().importAllData(parsed, { archiveFirst: false });
          if (!ok) return false;
          // §26: no completion flag to repair here — completion
          // is derived from profile presence, and the archive
          // carries the profile it was written with, so a restore
          // lands exactly as onboarded as the archive was.
          // Shallow copy: restoreBackupSideData deletes the side
          // keys it consumes, and `parsed` must stay whole.
          if (!restoreBackupSideData({ ...parsed })) {
            // REL-11: caller surfaces this instead of full success.
            lastImportPhotosPersistFailed = true;
          }
          return true;
        } catch {
          return false;
        }
      },

      importAllData: (data, opts) => {
        try {
          if (!data || typeof data !== 'object') return false;
          // Shape gate (QA4-013): a payload with none of the backup's
          // recognized fields is not a backup — reject it instead of
          // reporting success while applying nothing ({"hello":1} used
          // to "restore" successfully). Partial imports carrying at
          // least one recognized field still apply.
          if (!isRecognizedBackupData(data)) return false;
          // FUNC-27: a backup from a NEWER app version may carry
          // shapes this build cannot render — reject it honestly
          // instead of importing a crash loop. Backup versions are
          // '2.0.0'-style; anything past major 2 is from the future.
          if (
            typeof data.version === 'string' &&
            Number.parseInt(data.version, 10) > 2
          ) {
            return false;
          }
          // FUNC-27: shape-sanitize every slice before anything is
          // applied. Corrupt rows (meal.foods: "x", workouts: {},
          // NaN macro goals…) used to restore verbatim, persist,
          // and crash rendering on every load. Now they are dropped
          // or repaired here, counted, and reported to the user via
          // getLastImportSkippedCount(); the rest of the backup
          // still restores.
          const sanitizedImport = sanitizeStateSlices(data);
          data = sanitizedImport.state;
          lastImportSanitizeReport = sanitizedImport.report;
          lastImportNormalizedCount = 0;
          lastImportPhotosPersistFailed = false;
          // Gauntlet R4: an import replaces every slice the backup
          // carries, with no undo. Archive the current state first so
          // Settings → Restore archived can undo the import. Gated on
          // retained history (an empty state must not clobber a previous
          // archive — the logout rule) and skipped for archive restores
          // themselves, whose archive must stay repeatable.
          if (opts?.archiveFirst !== false && typeof window !== 'undefined') {
            const live = get();
            if (
              hasRetainedHistory({
                workouts: live.workouts,
                meals: live.meals,
                plannedWorkouts: live.plannedWorkouts,
                prs: live.prs,
                bodyMetrics: live.bodyMetrics,
                prTargets: live.prTargets,
                macroGoals: live.macroGoals,
              })
            ) {
              get().archiveRetainedHistory();
            }
          }
          if (typeof window !== 'undefined') {
            try {
              clearLoggedOutLatch();
            } catch {}
          }

          // Gauntlet DI-07: EVERY restored date now goes through the
          // same normalization (previously only bodyMetrics dates
          // were checked — F12 — while meals/workouts/PRs restored
          // verbatim, future and malformed dates included). Valid
          // YYYY-MM-DD days pass unchanged; slash formats and ISO
          // datetimes become their local day; malformed/future dates
          // take the F12 today-fallback. Body metrics are additionally
          // deduped by date (last row wins — DI-16's rule). The count
          // is reported to the user via getLastImportNormalizedCount.
          let importNormalizedCount = 0;
          const normCollection = (rows: unknown) => {
            if (!Array.isArray(rows)) return null;
            const { rows: out, normalizedCount } = normalizeRowDates(rows);
            importNormalizedCount += normalizedCount;
            return out;
          };
          const normalizedPrs = normCollection(data.prs);
          const normalizedWorkouts = normCollection(data.workouts);
          const normalizedMeals = normCollection(data.meals);
          // §35: theme restore — a new backup's themeMode wins; an
          // OLD backup's (theme, hasCustomTheme) pair derives the
          // mode via the same legacy rule as the blob migration;
          // a backup with neither leaves the current mode alone.
          const restoredThemeMode: ThemeMode | null =
            data.themeMode === 'light' || data.themeMode === 'dark' || data.themeMode === 'system'
              ? data.themeMode
              : data.theme !== undefined || data.hasCustomTheme !== undefined
                ? themeModeFromLegacy(data.theme, data.hasCustomTheme)
                : null;
          let normalizedBodyMetrics: ReturnType<typeof normalizeRowDates>['rows'] | null = null;
          if (Array.isArray(data.bodyMetrics)) {
            const deduped = normalizeAndDedupeBodyMetricDates(data.bodyMetrics);
            importNormalizedCount += deduped.normalizedCount;
            normalizedBodyMetrics = deduped.rows;
          }

          // FUNC-44: stamp policy for restored rows. A user restore
          // re-stamps "now" (newest intent); disaster recovery
          // (preserveStamps) keeps each row's own valid stamp and
          // drops invalid ones to stamp-less (the push gate then
          // skips rows the server already holds newer).
          const preserveStamps = opts?.preserveStamps === true;
          const importStamp = (row: any): { updatedAt: string | undefined } => {
            if (!preserveStamps) return { updatedAt: new Date().toISOString() };
            return typeof row?.updatedAt === 'string' &&
              Number.isFinite(Date.parse(row.updatedAt))
              ? { updatedAt: row.updatedAt }
              : { updatedAt: undefined };
          };

          // Validate profile data before merging into store — only allow
          // well-formed fields with correct types to prevent injection of
          // arbitrary or malformed data from backup imports.
          set((state) => {
            // Tombstone restore (QA4-001): backups carry the deletion
            // lists. Restoring an entity list revives those entities, so
            // their tombstones are dropped; tombstones for entities not
            // in the backup are kept so their deletions still propagate.
            const restoredTombstones = (
              current: string[] | undefined,
              fromBackup: unknown,
              restoredList: unknown,
            ): string[] => {
              const base = Array.isArray(fromBackup)
                ? fromBackup.filter((d): d is string => typeof d === 'string')
                : (current || []);
              if (!Array.isArray(restoredList)) return base;
              const revived = new Set(
                restoredList.map((e: any) => e?.id).filter((id: any) => typeof id === 'string'),
              );
              return base.filter((d) => !revived.has(d));
            };
            const validatedProfile =
              data.profile && typeof data.profile === 'object'
                ? {
                    id: typeof data.profile.id === 'string' && data.profile.id.trim()
                      ? data.profile.id.trim()
                      : undefined,
                    // §6 provenance (Phase 1.4): a backup that recorded
                    // its owning account keeps it, so a same-account
                    // restore stays same-account. Every import is
                    // flagged: without createdByUid, identity routing
                    // treats the profile as cross-account.
                    createdByUid:
                      typeof data.profile.createdByUid === 'string' && data.profile.createdByUid.trim()
                        ? data.profile.createdByUid.trim()
                        : undefined,
                    importedFromBackup: true,
                    name: typeof data.profile.name === 'string' ? data.profile.name.trim().slice(0, 100) : undefined,
                    gender:
                      data.profile.gender === 'male' ||
                      data.profile.gender === 'female' ||
                      data.profile.gender === 'other'
                        ? data.profile.gender
                        : undefined,
                    bodyweightKg:
                      typeof data.profile.bodyweightKg === 'number' &&
                      !isNaN(data.profile.bodyweightKg) &&
                      data.profile.bodyweightKg > 0 &&
                      data.profile.bodyweightKg < 500
                        ? data.profile.bodyweightKg
                        : undefined,
                    bodyweightLbs:
                      typeof data.profile.bodyweightLbs === 'number' &&
                      !isNaN(data.profile.bodyweightLbs) &&
                      data.profile.bodyweightLbs > 0 &&
                      data.profile.bodyweightLbs < 1100
                        ? data.profile.bodyweightLbs
                        : undefined,
                    heightCm:
                      typeof data.profile.heightCm === 'number' &&
                      !isNaN(data.profile.heightCm) &&
                      data.profile.heightCm > 0 &&
                      data.profile.heightCm < 300
                        ? data.profile.heightCm
                        : undefined,
                    age:
                      typeof data.profile.age === 'number' &&
                      !isNaN(data.profile.age) &&
                      data.profile.age >= 10 &&
                      data.profile.age <= 120
                        ? data.profile.age
                        : undefined,
                    unit: data.profile.unit === 'kg' || data.profile.unit === 'lbs' ? data.profile.unit : undefined,
                    // FUNC-28: DOB + provenance + avatar were dropped
                    // by validation — DOB loss re-triggered the macro
                    // clamp on the restored profile.
                    dateOfBirth:
                      typeof data.profile.dateOfBirth === 'string' &&
                      isValidEntryDate(data.profile.dateOfBirth)
                        ? data.profile.dateOfBirth
                        : undefined,
                    bodyweightSource:
                      data.profile.bodyweightSource === 'user' ||
                      data.profile.bodyweightSource === 'default'
                        ? data.profile.bodyweightSource
                        : undefined,
                    heightSource:
                      data.profile.heightSource === 'user' ||
                      data.profile.heightSource === 'default'
                        ? data.profile.heightSource
                        : undefined,
                    avatar:
                      typeof data.profile.avatar === 'string' &&
                      data.profile.avatar.startsWith('data:image/') &&
                      data.profile.avatar.length <= 2_000_000
                        ? data.profile.avatar
                        : undefined,
                    // QA4A-009: dietPreference was missing from the
                    // validated profile — a backup restore silently lost
                    // it. Validate against the DietPreference literals,
                    // same style as gender/unit above.
                    dietPreference:
                      data.profile.dietPreference === 'vegetarian' ||
                      data.profile.dietPreference === 'eggitarian' ||
                      data.profile.dietPreference === 'non_vegetarian' ||
                      data.profile.dietPreference === 'vegan'
                        ? data.profile.dietPreference
                        : undefined,
                    // P3-P1: diet provenance survives restore too —
                    // a restored seeded default stays unanswered.
                    dietPreferenceSource:
                      data.profile.dietPreferenceSource === 'user' ||
                      data.profile.dietPreferenceSource === 'default'
                        ? data.profile.dietPreferenceSource
                        : undefined,
                    goals: Array.isArray(data.profile.goals)
                      ? data.profile.goals.filter(
                          (g: any) =>
                            g === 'build_muscle' ||
                            g === 'get_stronger' ||
                            g === 'lose_fat' ||
                            g === 'stamina' ||
                            g === 'general_fitness'
                        )
                      : undefined,
                    createdAt:
                      typeof data.profile.createdAt === 'string' && !isNaN(Date.parse(data.profile.createdAt))
                        ? data.profile.createdAt
                        : new Date().toISOString(),
                    // A restore is the user's newest intent — stamp it so
                    // sync's last-write-wins doesn't undo it (QA4A-001).
                    // FUNC-44: disaster recovery keeps the snapshot stamp.
                    ...importStamp(data.profile),
                  }
                : state.profile;
            return {
              profile: validatedProfile || state.profile,
            prs: normalizedPrs
              // R1/DI-08: a restore is the user's newest intent (same
              // rule as the profile stamp above) — stamp every
              // imported row so sync doesn't undo the restore.
              ? normalizedPrs.map((e: any) => (e && typeof e === 'object' ? { ...e, ...importStamp(e) } : e))
              : state.prs,
            workouts: normalizedWorkouts
              ? normalizedWorkouts.map((w: any) => ({
                  ...w,
                  ...importStamp(w),
                  exercises: Array.isArray(w.exercises)
                    ? w.exercises.map((ex: any) => ({
                        ...ex,
                        sets: Array.isArray(ex.sets)
                          ? ex.sets.map((s: any) => {
                              let cleanWeight: number | undefined = undefined;
                              if (typeof s?.weight === 'number' && !isNaN(s.weight)) {
                                cleanWeight = s.weight;
                              } else if (typeof s?.weight === 'string' && s.weight.trim() !== '') {
                                const p = parseFloat(s.weight);
                                if (!isNaN(p)) cleanWeight = p;
                              }
                              // §17 (Phase 3.4): imported history is
                              // canonicalized to the one stored set
                              // encoding (status only), same as the
                              // persist migration.
                              return normalizePersistedWorkoutSet({
                                ...s,
                                weight: cleanWeight,
                              });
                            })
                          : [],
                      }))
                    : [],
                }))
              : state.workouts,
            meals: normalizedMeals
              ? normalizedMeals.map((e: any) => (e && typeof e === 'object' ? { ...e, ...importStamp(e) } : e))
              : state.meals,
            // F12 (preview-fix) + gauntlet DI-07: restore must not
            // bypass the entry-date rule. Dates were normalized above
            // (valid days unchanged, salvageable formats localized,
            // invalid/future → today) and same-date rows deduped.
            bodyMetrics: normalizedBodyMetrics
              ? normalizedBodyMetrics.map((m: any) =>
                  m && typeof m === 'object'
                    ? {
                        ...m,
                        ...importStamp(m),
                      }
                    : m,
                )
              : state.bodyMetrics,
            // P4-C2P: restored PR targets capped like setPRTarget;
            // junk entries dropped, never stored verbatim.
            prTargets: (() => {
              if (!data.prTargets || typeof data.prTargets !== 'object') {
                return state.prTargets;
              }
              const restored: Record<string, number> = {};
              for (const [exercise, target] of Object.entries(data.prTargets)) {
                if (
                  typeof target === 'number' &&
                  Number.isFinite(target) &&
                  target > 0
                ) {
                  restored[exercise] = clampWorkoutWeight(target, 'kg');
                }
              }
              return restored;
            })(),
            // P4-K1S (Batch 17): a restored deficit target must not
            // land verbatim on a minor/unknown-age profile — the
            // backup's own validated profile (or the kept current
            // one) governs: clamp to maintenance with real stats,
            // blocked (null) without. Applies whether the goals
            // came from the backup or were already on device.
            macroGoals: enforceStoredMacroGoals(
              data.macroGoals !== undefined ? data.macroGoals : state.macroGoals,
              validatedProfile || state.profile,
              data.trainingProfile?.activityLevel ??
                state.trainingProfile?.activityLevel,
            ),
            theme: restoredThemeMode
              ? resolveTheme(restoredThemeMode, systemThemeNow())
              : state.theme,
            themeMode: restoredThemeMode ?? state.themeMode,
            plannedWorkouts: Array.isArray(data.plannedWorkouts)
              ? data.plannedWorkouts.map((e: any) => (e && typeof e === 'object' ? { ...e, ...importStamp(e) } : e))
              : state.plannedWorkouts,
            deletedPlanIds: restoredTombstones(state.deletedPlanIds, data.deletedPlanIds, data.plannedWorkouts),
            deletedPrIds: restoredTombstones(state.deletedPrIds, data.deletedPrIds, data.prs),
            deletedWorkoutIds: restoredTombstones(state.deletedWorkoutIds, data.deletedWorkoutIds, data.workouts),
            deletedMealIds: restoredTombstones(state.deletedMealIds, data.deletedMealIds, data.meals),
            deletedBodyMetricIds: restoredTombstones(state.deletedBodyMetricIds, data.deletedBodyMetricIds, data.bodyMetrics),
            favoriteFoods: Array.isArray(data.favoriteFoods) ? data.favoriteFoods : state.favoriteFoods,
            customFoods: (() => {
              if (!Array.isArray(data.customFoods)) return state.customFoods;
              // P4-C2P: same food caps as create/persist.
              const num = (v: any, max: number) =>
                typeof v === 'number' && Number.isFinite(v) && v >= 0
                  ? Math.min(max, v)
                  : 0;
              return data.customFoods
                .filter(
                  (f: any) =>
                    f &&
                    typeof f === 'object' &&
                    typeof f.id === 'string' &&
                    typeof f.name === 'string' &&
                    f.name.trim().length > 0
                )
                .slice(0, 300)
                .map((f: any) => ({
                  id: f.id,
                  name: f.name.trim().slice(0, 120),
                  calories: num(f.calories, 10000),
                  proteinG: num(f.proteinG, 2000),
                  carbsG: num(f.carbsG, 2000),
                  fatG: num(f.fatG, 2000),
                  defaultQuantity:
                    typeof f.defaultQuantity === 'number' &&
                    Number.isFinite(f.defaultQuantity) &&
                    f.defaultQuantity > 0
                      ? Math.min(100000, f.defaultQuantity)
                      : undefined,
                  unit: typeof f.unit === 'string' ? f.unit.slice(0, 20) : 'g',
                  baseFoodKey: typeof f.baseFoodKey === 'string' ? f.baseFoodKey : undefined,
                  oilLevel:
                    f.oilLevel === 'none' || f.oilLevel === 'tsp' || f.oilLevel === 'tbsp' || f.oilLevel === 'tbsp2'
                      ? f.oilLevel
                      : undefined,
                  createdAt: typeof f.createdAt === 'string' ? f.createdAt : new Date().toISOString(),
                }));
            })(),
            mealDayKinds: (() => {
              if (!data.mealDayKinds || typeof data.mealDayKinds !== 'object') {
                return state.mealDayKinds;
              }
              const restored: Record<string, MealDayKind> = {};
              for (const [date, kind] of Object.entries(data.mealDayKinds)) {
                if (
                  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
                  (kind === 'no_grain_fast' || kind === 'one_meal_fast' || kind === 'festival_feast')
                ) {
                  restored[date] = kind as MealDayKind;
                }
              }
              return restored;
            })(),
            waterLogs: data.waterLogs && typeof data.waterLogs === 'object' ? data.waterLogs : state.waterLogs,
            waterBatches: data.waterBatches && typeof data.waterBatches === 'object' ? data.waterBatches : state.waterBatches,
            hydrationConfig: data.hydrationConfig || state.hydrationConfig,
            creatineLogs: data.creatineLogs && typeof data.creatineLogs === 'object' ? data.creatineLogs : state.creatineLogs,
            creatineConfig: data.creatineConfig || state.creatineConfig,
            creatineSupply: data.creatineSupply || state.creatineSupply,
            dayTypeOverrides: data.dayTypeOverrides && typeof data.dayTypeOverrides === 'object' ? data.dayTypeOverrides : state.dayTypeOverrides,
            gymLogs: data.gymLogs && typeof data.gymLogs === 'object' ? data.gymLogs : state.gymLogs,
            trainingProfile: data.trainingProfile || state.trainingProfile,
            trainingDecisions: data.trainingDecisions || state.trainingDecisions,
            decisionsLedgerHistory: Array.isArray(data.decisionsLedgerHistory) ? data.decisionsLedgerHistory : state.decisionsLedgerHistory,
            lifterProfile: data.lifterProfile || state.lifterProfile,
            // Athlete model is derived: set null here and recompute AFTER
            // this set lands (below), from the sanitized/merged state the
            // store actually keeps — never from the raw payload.
            athleteModel: null,
            // Coach blocks are user-decision state: restore from backup
            // when present and well-formed, else keep current.
            coachBlocks:
              data.coachBlocks &&
              typeof data.coachBlocks === 'object' &&
              !Array.isArray(data.coachBlocks)
                ? {
                    ...getInitialCoachBlocksState(),
                    ...(data.coachBlocks as Partial<CoachBlocksState>),
                  }
                : state.coachBlocks,
            weeklyReviews: Array.isArray(data.weeklyReviews)
              ? (data.weeklyReviews as WeeklyReview[])
              : state.weeklyReviews,
            policyDecisionRecords:
              data.policyDecisionRecords && typeof data.policyDecisionRecords === 'object'
                ? data.policyDecisionRecords
                : state.policyDecisionRecords,
            policyDecisionsLedgerHistory: Array.isArray(data.policyDecisionsLedgerHistory)
              ? data.policyDecisionsLedgerHistory
              : state.policyDecisionsLedgerHistory,
            policyDecisionApplications: Array.isArray(data.policyDecisionApplications)
              ? data.policyDecisionApplications.filter((a: any) => {
                  if (
                    !a ||
                    typeof a !== 'object' ||
                    typeof a.id !== 'string' ||
                    a.id.trim().length === 0 ||
                    typeof a.decisionId !== 'string' ||
                    a.decisionId.trim().length === 0 ||
                    typeof a.targetPlanId !== 'string' ||
                    a.targetPlanId.trim().length === 0 ||
                    typeof a.targetExerciseName !== 'string' ||
                    a.targetExerciseName.trim().length === 0 ||
                    typeof a.targetExerciseIndex !== 'number' ||
                    a.targetExerciseIndex < 0 ||
                    a.status !== 'applied' ||
                    typeof a.appliedAt !== 'string' ||
                    isNaN(Date.parse(a.appliedAt)) ||
                    !a.appliedPrescription ||
                    typeof a.appliedPrescription !== 'object' ||
                    !Number.isFinite(a.appliedPrescription.weight) ||
                    a.appliedPrescription.weight < 0 ||
                    !Number.isFinite(a.appliedPrescription.reps) ||
                    a.appliedPrescription.reps <= 0
                  ) {
                    return false;
                  }

                  // Cross-validation: Check for mismatched decision exercise
                  const matchedDecision =
                    (data.policyDecisionRecords && data.policyDecisionRecords[a.decisionId]) ||
                    (Array.isArray(data.policyDecisionsLedgerHistory) &&
                      data.policyDecisionsLedgerHistory.find((d: any) => d && d.id === a.decisionId));

                  if (
                    matchedDecision &&
                    matchedDecision.exerciseName &&
                    matchedDecision.exerciseName.trim().toLowerCase() !==
                      a.targetExerciseName.trim().toLowerCase()
                  ) {
                    return false;
                  }

                  // Cross-validation: Check for mismatched plan exercise
                  const matchedPlan =
                    Array.isArray(data.plannedWorkouts) &&
                    data.plannedWorkouts.find((p: any) => p && p.id === a.targetPlanId);

                  if (matchedPlan && Array.isArray(matchedPlan.exercises)) {
                    const exAtIndex = matchedPlan.exercises[a.targetExerciseIndex];
                    if (
                      exAtIndex &&
                      exAtIndex.name &&
                      exAtIndex.name.trim().toLowerCase() !==
                        a.targetExerciseName.trim().toLowerCase()
                    ) {
                      return false;
                    }
                  }

                  return true;
                })
              : state.policyDecisionApplications,
            goals: Array.isArray(data.goals) ? data.goals : (data.profile?.goals || state.goals),
            userMode: data.userMode || state.userMode,
            weeklySchedule: data.weeklySchedule && typeof data.weeklySchedule === 'object' ? data.weeklySchedule : state.weeklySchedule,
            // Backups from the unified exporter carry these; older backups
            // silently defaulted them, losing the user's schedule prefs,
            // customization toggles and progress photos on restore.
            // P3-N6: restore REPLACES (the confirm copy says so) — the
            // backup's prefs over product defaults, validated, never
            // merged over the current device's prefs (a pref the
            // backup turned off / never had used to survive restore).
            // Absent slice (old backup) keeps current, like every
            // other slice here.
            uiPreferences:
              data.uiPreferences && typeof data.uiPreferences === 'object'
                ? (sanitizeUiPreferences(
                    data.uiPreferences,
                    Boolean(
                      data.profile ||
                        (Array.isArray(data.workouts) && data.workouts.length > 0) ||
                        (Array.isArray(data.meals) && data.meals.length > 0),
                    ),
                  ) as unknown as UiPreferences)
                : state.uiPreferences,
            customExerciseMuscles: (() => {
              if (!data.customExerciseMuscles || typeof data.customExerciseMuscles !== 'object') {
                return state.customExerciseMuscles;
              }
              const restored: Record<string, LibraryMuscleGroup> = {};
              for (const [name, muscle] of Object.entries(data.customExerciseMuscles)) {
                if (
                  typeof name === 'string' &&
                  ['Chest', 'Back', 'Legs', 'Shoulders', 'Arms', 'Core', 'Conditioning'].includes(
                    muscle as string
                  )
                ) {
                  restored[name.toLowerCase()] = muscle as LibraryMuscleGroup;
                }
              }
              // P3-N6: replace, don't merge — muscles/check-ins the
              // backup does not carry must not survive a restore the
              // user confirmed as replacing current data. Registry
              // replaced too, or removed customs keep classifying
              // in-session. Absent slice keeps current (old backups).
              replaceCustomExerciseMuscles(restored);
              return restored;
            })(),
            dailyCheckins:
              data.dailyCheckins && typeof data.dailyCheckins === 'object'
                ? { ...data.dailyCheckins }
                : state.dailyCheckins,
            // FUNC-28: coach was exported but never restored.
            coach:
              data.coach && typeof data.coach === 'object' && !Array.isArray(data.coach)
                ? { ...getInitialCoachState(), ...data.coach }
                : state.coach,
            // FUNC-28: slices added to the backup field list.
            autoRecalculateGoals:
              typeof data.autoRecalculateGoals === 'boolean'
                ? data.autoRecalculateGoals
                : state.autoRecalculateGoals,
            goalRecalcPromptSeen:
              typeof data.goalRecalcPromptSeen === 'boolean'
                ? data.goalRecalcPromptSeen
                : state.goalRecalcPromptSeen,
            goalDiagnostics: Array.isArray(data.goalDiagnostics)
              ? data.goalDiagnostics.filter(
                  (d: any) => d && typeof d === 'object' && !Array.isArray(d)
                )
              : state.goalDiagnostics,
            tombstoneStamps:
              data.tombstoneStamps &&
              typeof data.tombstoneStamps === 'object' &&
              !Array.isArray(data.tombstoneStamps)
                ? (Object.fromEntries(
                    Object.entries(data.tombstoneStamps).filter(
                      ([, v]) => typeof v === 'string'
                    )
                  ) as Record<string, string>)
                : state.tombstoneStamps,
            // FUNC-61: a restore replaces the draft slot too — the
            // backup's draft (already shape/timestamp-sanitized)
            // or NONE. Keeping the current draft across a restore
            // resurrects a session from the pre-restore account/
            // history over the restored state.
            activeWorkoutDraft:
              data.activeWorkoutDraft &&
              typeof data.activeWorkoutDraft === 'object' &&
              Array.isArray(data.activeWorkoutDraft.exercises)
                ? data.activeWorkoutDraft
                : null,
            friendChallenges:
              data.friendChallenges !== undefined
                ? sanitizeFriendChallengesState(data.friendChallenges)
                : state.friendChallenges,
            runProgram:
              data.runProgram !== undefined
                ? sanitizeRunProgramState(data.runProgram)
                : state.runProgram,
            // Gamification + notification slices (QA4-005): backups have
            // always EXPORTED these, but restore silently dropped them —
            // XP, streak freezes, challenge progress and notification
            // prefs reverted to defaults under a success toast.
            xp: (() => {
              if (!data.xp || typeof data.xp !== 'object') return state.xp;
              const totalXp =
                typeof data.xp.totalXp === 'number' && Number.isFinite(data.xp.totalXp) && data.xp.totalXp >= 0
                  ? data.xp.totalXp
                  : state.xp.totalXp;
              const awardedIds = Array.isArray(data.xp.awardedIds)
                ? data.xp.awardedIds.filter((id: any) => typeof id === 'string').slice(0, 10000)
                : state.xp.awardedIds;
              return { totalXp, awardedIds };
            })(),
            streak: (() => {
              if (!data.streak || typeof data.streak !== 'object') return state.streak;
              const num = (v: any, fallback: number) =>
                typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
              return {
                freezesAvailable: num(data.streak.freezesAvailable, state.streak.freezesAvailable),
                freezesUsedThisWeek: num(data.streak.freezesUsedThisWeek, state.streak.freezesUsedThisWeek),
                weekStart:
                  typeof data.streak.weekStart === 'string' && data.streak.weekStart
                    ? data.streak.weekStart
                    : state.streak.weekStart,
                longestStreak: num(data.streak.longestStreak, state.streak.longestStreak),
              };
            })(),
            challenges: (() => {
              if (!data.challenges || typeof data.challenges !== 'object' || !data.challenges.instances || typeof data.challenges.instances !== 'object') {
                return state.challenges;
              }
              const instances: ChallengesXState['instances'] = {};
              for (const [key, inst] of Object.entries(data.challenges.instances)) {
                if (inst && typeof inst === 'object') {
                  const i = inst as Record<string, unknown>;
                  instances[key] = {
                    optedIn: i.optedIn === true,
                    dismissed: i.dismissed === true,
                    rewardGranted: i.rewardGranted === true,
                  };
                }
              }
              return { instances };
            })(),
            notificationPreferences:
              data.notificationPreferences && typeof data.notificationPreferences === 'object'
                ? { ...state.notificationPreferences, ...data.notificationPreferences }
                : state.notificationPreferences,
            userPortionPreferences: (() => {
              if (!data.userPortionPreferences || typeof data.userPortionPreferences !== 'object') {
                return state.userPortionPreferences;
              }
              const restored: Record<string, number> = {};
              for (const [name, grams] of Object.entries(data.userPortionPreferences)) {
                if (typeof grams === 'number' && Number.isFinite(grams) && grams > 0) {
                  restored[name] = grams;
                }
              }
              return restored;
            })(),
            progressPhotos: (() => {
              if (!Array.isArray(data.progressPhotos)) return state.progressPhotos;
              const valid = data.progressPhotos
                .filter(
                  (p: any) =>
                    p &&
                    typeof p === 'object' &&
                    typeof p.id === 'string' &&
                    typeof p.dataUrl === 'string' &&
                    p.dataUrl.startsWith('data:image/')
                )
                .slice(0, MAX_PROGRESS_PHOTOS);
              // REL-11: surface quota failure via the module flag —
              // ignoring this boolean claimed success while restored
              // photos vanished on reload.
              if (!persistProgressPhotos(valid)) {
                lastImportPhotosPersistFailed = true;
              }
              return valid;
            })(),
          }});
          // Recompute the derived athlete model from the restored state
          // (sanitized workouts, merged check-ins, stored readiness).
          get().refreshAthleteModel();
          lastImportNormalizedCount = importNormalizedCount;
          // PERF-3: an import is a critical write — the blob on disk
          // must carry the restored state before anything reads it.
          flushMainStorePersist();
          return true;
        } catch {
          return false;
        }
      },
    }),
    {
      name: 'ascend_store',
      storage: mainStorePersist as unknown as PersistStorage<Record<string, unknown>>,

      onRehydrateStorage: () => (state, error) => {
        // FUNC-3: zustand calls this with (undefined, error) when
        // rehydration throws. The old handler ignored both, leaving
        // _hasHydrated false all session (theme/language/age effects
        // gated, splash on fallback). Corrupt JSON no longer reaches
        // here (quarantine adapter), but any residual throw must
        // still unblock the app on defaults rather than wedge it.
        if (error || !state) {
          if (error && typeof console !== 'undefined') {
            console.warn('[ascend] Persist rehydration failed; continuing on defaults.', error);
          }
          try {
            useAppStore.getState().setHasHydrated(true);
          } catch {}
          return;
        }
        if (state) {
          state.setHasHydrated(true);

          // QA4-011: app start is a streak lifecycle point — run the
          // persisted refresh (weekly freeze refill + silent freeze
          // consumption for a bridged miss) once per launch. Before
          // this wiring, refreshStreak had zero callers and the
          // 1-freeze-per-week cap was never enforced in persisted state.
          try {
            state.refreshStreak();
          } catch {
            // Streak maintenance must never block hydration.
          }

          // §19: settle the coach-block lifecycle — a block whose
          // weeks ran out is persisted as 'completed' at launch,
          // not left 'active' until a successor is approved.
          try {
            state.settleCoachBlocks();
          } catch {
            // Block settling must never block hydration either.
          }

          // Custom-exercise muscle registry: hydrate the classifier's
          // override map from persisted choices.
          registerCustomExerciseMuscles(state.customExerciseMuscles);

          // Avatar recovery: if a profile rebuild (or a blob written by an
          // older build) dropped the local-only avatar, restore it from
          // the dedicated mirror key.
          if (state.profile && !state.profile.avatar) {
            const mirrored = loadAvatarMirror();
            if (mirrored) {
              state.profile = { ...state.profile, avatar: mirrored };
            }
          }

          // Progress photos: already initialized from disk at store creation
          // (see above). The persisted state excludes them via partialize,
          // so rehydration never overwrites them — nothing to do here.
          // (Legacy: very old blobs might contain photos; the disk key is
          // the source of truth and already loaded.)

          if (state.activeWorkoutDraft) {
            const sanitizedExercises = (state.activeWorkoutDraft.exercises || []).map((ex) => ({
              ...ex,
              sets: (ex.sets || []).map((s) => {
                let cleanWeight: number | undefined = undefined;
                if (typeof s.weight === 'number' && !isNaN(s.weight)) {
                  cleanWeight = s.weight;
                } else if (typeof s.weight === 'string' && (s.weight as string).trim() !== '') {
                  const p = parseFloat(s.weight as string);
                  if (!isNaN(p)) cleanWeight = p;
                }
                return {
                  ...s,
                  weight: cleanWeight,
                };
              }),
            }));
            state.activeWorkoutDraft = {
              ...state.activeWorkoutDraft,
              exercises: sanitizedExercises,
            };
          }

          // Disaster Recovery: If profile is missing or PRs/workouts are empty, check fallbacks
          if (typeof window !== 'undefined') {
            queueMicrotask(() => {
              // P3-C1: disaster recovery restores a SUBSET (snapshot /
              // legacy keys carry no water/XP/streak/schedule/
              // check-ins/draft) — track whether it actually restored
              // anything so the banner can say so honestly instead of
              // the subset silently becoming "your data".
              let disasterRecovered = false;
              try {
                if (isLoggedOutLatchSet()) {
                  // Athlete explicitly logged out. Do not resurrect old profile session.
                  return;
                }

                // 1. Check emergency snapshot
                const rawSnap = localStorage.getItem('ascend_emergency_snapshot');
                if (rawSnap) {
                  const snap = JSON.parse(rawSnap);
                  const snapState = snap.state || snap;
                  if (
                    snapState?.profile?.name ||
                    (Array.isArray(snapState?.workouts) && snapState.workouts.length > 0) ||
                    (Array.isArray(snapState?.prs) && snapState.prs.length > 0)
                  ) {
                    if (!state.profile || (!state.workouts?.length && snapState.workouts?.length)) {
                      // FUNC-44: disaster recovery is not a user
                      // restore — keep the snapshot's own stamps so
                      // a stale snapshot cannot win newest-wins
                      // against the server on the next push.
                      state.importAllData(snapState, { preserveStamps: true });
                      disasterRecovered = true;
                    }
                  }
                }

                // 2. Check discrete legacy keys if profile is still missing
                const currentProfile = useAppStore.getState().profile;
                if (!currentProfile) {
                  const rawProfile = localStorage.getItem('ascend_profile');
                  if (rawProfile) {
                    try {
                      const parsedProfile = JSON.parse(rawProfile);
                      if (parsedProfile?.name) {
                        useAppStore.setState({ profile: parsedProfile });
                        disasterRecovered = true;
                      }
                    } catch {
                      // Ignore malformed profile backup
                    }
                  }
                }

                const currentWorkouts = useAppStore.getState().workouts;
                if (!currentWorkouts || currentWorkouts.length === 0) {
                  const rawW = localStorage.getItem('ascend_workouts');
                  if (rawW) {
                    try {
                      const parsedW = JSON.parse(rawW);
                      if (Array.isArray(parsedW) && parsedW.length > 0) {
                        useAppStore.setState({ workouts: parsedW });
                        disasterRecovered = true;
                      }
                    } catch {
                      // Ignore malformed workouts backup
                    }
                  }
                }

                const currentPRs = useAppStore.getState().prs;
                if (!currentPRs || currentPRs.length === 0) {
                  const rawPRs = localStorage.getItem('ascend_prs');
                  if (rawPRs) {
                    try {
                      const parsedPRs = JSON.parse(rawPRs);
                      if (Array.isArray(parsedPRs) && parsedPRs.length > 0) {
                        useAppStore.setState({ prs: parsedPRs });
                        disasterRecovered = true;
                      }
                    } catch {
                      // Ignore malformed PRs backup
                    }
                  }
                }

                const currentMeals = useAppStore.getState().meals;
                if (!currentMeals || currentMeals.length === 0) {
                  const rawMeals = localStorage.getItem('ascend_meals');
                  if (rawMeals) {
                    try {
                      const parsedMeals = JSON.parse(rawMeals);
                      if (Array.isArray(parsedMeals) && parsedMeals.length > 0) {
                        useAppStore.setState({ meals: parsedMeals });
                        disasterRecovered = true;
                      }
                    } catch {
                      // Ignore malformed meals backup
                    }
                  }
                }

                // Idempotent baseline backfill: only add when the stable
                // `initial_bw_<profileId>` entry is missing. Never fabricate
                // weight-log entries from the profile weight.
                const currentState = useAppStore.getState();
                const baselineId = 'initial_bw_' + (currentState.profile?.id || 'user');
                const hasBaseline = (currentState.bodyMetrics || []).some((m) => m.id === baselineId);
                const baselineDate = currentState.profile?.createdAt ? getLocalTodayStr(new Date(currentState.profile.createdAt)) : getLocalTodayStr();
                // Re-audit DI-R2: never stack the baseline onto a date the
                // user already logged — that creates a same-date duplicate
                // (and a UNIQUE-constraint risk on the next sync push).
                const hasRowOnBaselineDate = (currentState.bodyMetrics || []).some((m) => m.date === baselineDate);
                if (currentState.profile?.bodyweightKg && !hasBaseline && !hasRowOnBaselineDate) {
                  const entry: BodyMetricEntry = {
                    id: baselineId,
                    date: baselineDate,
                    weightKg: currentState.profile.bodyweightKg,
                    heightCm: currentState.profile.heightCm,
                    notes: 'Baseline calibration',
                    // R1/DI-08: boot-recovery backfill creates this row now.
                    updatedAt: new Date().toISOString(),
                  };
                  useAppStore.setState({ bodyMetrics: [...(currentState.bodyMetrics || []), entry] });
                } else if (currentState.bodyMetrics && currentState.bodyMetrics.length > 0) {
                  // Deduplicate existing bodyMetrics by date
                  const seenDates = new Set<string>();
                  const deduped: BodyMetricEntry[] = [];
                  for (const m of currentState.bodyMetrics) {
                    if (!seenDates.has(m.date)) {
                      seenDates.add(m.date);
                      deduped.push(m);
                    }
                  }
                  if (deduped.length !== currentState.bodyMetrics.length) {
                    useAppStore.setState({ bodyMetrics: deduped });
                  }
                }

                // Ensure staple foods are populated if absent.
                // Preview-fix B1a: an explicit empty list is a user
                // clear-all, not "never seeded" — the old
                // `length === 0` arm reseeded it to defaults on every
                // boot, so a follower-tab clear-all (which persisted
                // correctly) came back as Roti-through-Eggs after
                // reload. Only legacy blobs lacking the field get
                // defaults now.
                if (!currentState.favoriteFoods) {
                  useAppStore.setState({ favoriteFoods: DEFAULT_FAVORITE_FOODS });
                }

                // Ensure policyDecisionApplications array is initialized if missing in legacy storage
                if (!Array.isArray(currentState.policyDecisionApplications)) {
                  useAppStore.setState({ policyDecisionApplications: [] });
                }

                // Initialize or refresh Lifter Twin Profile if workouts exist
                if (currentState.workouts && currentState.workouts.length > 0 && !currentState.lifterProfile) {
                  currentState.refreshLifterProfile();
                }

                // Athlete model: refresh when missing or anchored to a
                // previous day — its windows (28d pain, 8wk adherence)
                // are relative to today, so a stale todayStr is wrong data.
                if (
                  (currentState.workouts?.length || Object.keys(currentState.dailyCheckins || {}).length) &&
                  (!currentState.athleteModel || currentState.athleteModel.todayStr !== getLocalTodayStr())
                ) {
                  currentState.refreshAthleteModel();
                }

                // R4 heal (audit): a row that is BOTH local and
                // tombstoned is a contradiction produced only by
                // resurrection artifacts (snapshot import, legacy keys,
                // mid-sync delete, restore) — never by a normal delete
                // (removes the row) or undo (clears the tombstone).
                // Deletion wins: drop the row, KEEP the tombstone so
                // the server delete still propagates on the next push.
                // Runs last, after every recovery import above.
                try {
                  const s = useAppStore.getState();
                  const healed = dropTombstonedRows({
                    workouts: s.workouts || [],
                    meals: s.meals || [],
                    prs: s.prs || [],
                    bodyMetrics: s.bodyMetrics || [],
                    plannedWorkouts: s.plannedWorkouts || [],
                    deletedWorkoutIds: s.deletedWorkoutIds || [],
                    deletedMealIds: s.deletedMealIds || [],
                    deletedPrIds: s.deletedPrIds || [],
                    deletedBodyMetricIds: s.deletedBodyMetricIds || [],
                    deletedPlanIds: s.deletedPlanIds || [],
                  });
                  if (healed.droppedTotal > 0) {
                    console.warn('[ascend] Healed poisoned local+tombstoned rows:', healed.dropped);
                    useAppStore.setState(healed.slices);
                  }
                } catch (healErr) {
                  console.warn('Tombstone heal error:', healErr);
                }
              } catch (recoveryErr) {
                console.warn('Disaster recovery check error:', recoveryErr);
              } finally {
                if (disasterRecovered) {
                  recordPersistHealthNotice('disaster-recovery');
                }
              }
            });
          }

          // §35: resolve the stored MODE on load. 'system'
          // resolves from the OS right now (and keeps following
          // via the page effect); an explicit mode resolves to
          // itself. The stored mode is never rewritten here.
          if (typeof window !== 'undefined') {
            const mode: ThemeMode =
              state.themeMode === 'light' || state.themeMode === 'dark' || state.themeMode === 'system'
                ? state.themeMode
                : 'system';
            const resolved = resolveTheme(mode, systemThemeNow());
            if (mode === 'system') {
              state.applySystemTheme(resolved);
            } else if (state.theme !== resolved) {
              state.setThemeMode(mode);
            } else {
              applyThemeToDocument(resolved);
            }
          }
        }
      },
      partialize: partializeAppState,
      // QA4-012: versioned migrations — legacy blobs (version 0) are
      // deep-merged over current defaults so newer default-ON fields
      // are never lost on rehydration. See migratePersistedState.
      // UX redesign: v2 adds the six personalization keys; v1 blobs
      // migrate existing accounts to density 'detailed' (see above).
      // Simple-for-everyone: v3 migrates all existing accounts to
      // density 'simple' (see above).
      version: PERSIST_VERSION,
      migrate: (persistedState: unknown, version: number) =>
        migratePersistedState(persistedState, version) as unknown as Record<string, unknown>,
      // UX redesign §5.4: validate preference VALUES on read (the
      // default merge only fills missing keys). Otherwise identical
      // to zustand's default shallow merge.
      // FUNC-7: shape-coerce every slice before the spread — valid
      // JSON with wrong shapes (workouts: {}, draft.exercises: {})
      // used to crash boot/recovery. A corrupt slice falls back to
      // its empty/default shape; the rest of the data survives.
      merge: (persistedState, currentState) => {
        const rawPersisted = (persistedState ?? {}) as Record<string, any>;
        const { state: persisted } = sanitizeStateSlices(rawPersisted);
        const merged = { ...(currentState as unknown as Record<string, unknown>), ...persisted } as Record<
          string,
          unknown
        >;
        merged.uiPreferences = sanitizeUiPreferences(
          persisted.uiPreferences ?? (currentState as AppState).uiPreferences,
          blobHasUserData(persisted),
        );
        // P4-K1S (Batch 17): a persisted deficit target beside a
        // minor/unknown-age profile (age edited on another build,
        // crafted blob) is clamped/blocked on the way in, same as
        // restore/pull — never displayed verbatim after reload.
        if (merged.macroGoals) {
          merged.macroGoals = enforceStoredMacroGoals(
            merged.macroGoals as MacroGoals,
            merged.profile as UserProfile | null,
            (merged.trainingProfile as { activityLevel?: never } | undefined)
              ?.activityLevel,
          );
        }
        return merged as unknown as AppState;
      },
    }
  )
);

export const useStore = useAppStore;

// QA4-011: day-rollover streak refresh. An app left open overnight
// (or resumed next morning) must run the persisted streak refresh when
// the local date flips — weekly freeze refill and missed-day bridging
// are date-driven. Mirrors useToday's triggers (focus / visibility /
// a slow poll) at the store level so it fires regardless of which tab
// is mounted.
if (typeof window !== 'undefined') {
  let lastStreakDate = getLocalTodayStr();
  const checkStreakRollover = () => {
    const today = getLocalTodayStr();
    if (today !== lastStreakDate) {
      lastStreakDate = today;
      try {
        useAppStore.getState().refreshStreak();
      } catch {
        // Never let streak maintenance break the app shell.
      }
    }
  };
  window.addEventListener('focus', checkStreakRollover);
  document.addEventListener('visibilitychange', checkStreakRollover);
  setInterval(checkStreakRollover, 60_000);
}

// Auto-refresh the Lifter Twin profile whenever workouts or profile unit changes.
// This ensures the profile stays consistent after cloud sync pulls remote data,
// not just on local add/delete operations.
let lastLifterProfileWorkoutCount = 0;
useAppStore.subscribe((state) => {
  const workoutCount = state.workouts?.length || 0;
  if (workoutCount !== lastLifterProfileWorkoutCount) {
    lastLifterProfileWorkoutCount = workoutCount;
    if (workoutCount > 0 && selectHasCompletedOnboarding(state)) {
      state.refreshLifterProfile();
    }
  }
});

// Auto-refresh the athlete model when any of its inputs change — workouts
// (log/delete/import/sync pull), check-ins, schedule, plans, or readiness
// history. The signature is a content hash, not a length: editing a
// check-in value, a set's weight, or a pain flag at an unchanged count
// must still recompute — a stale pain flag is a safety bug, not a nit.
// The model itself is not part of the signature, so a refresh cannot loop.
function athleteModelSignature(state: AppState): string {
  const projection = {
    w: (state.workouts || []).map((w) => [
      w.id,
      w.date,
      w.reportsPain ? 1 : 0,
      (w.exercises || []).map((e) => [
        e?.name,
        e?.painfulExerciseName || '',
        e?.reportsPain ? 1 : 0,
        (e?.sets || []).map((s) => [s?.weight, s?.reps, s?.status || '', s?.isWarmup ? 1 : 0]),
      ]),
    ]),
    c: state.dailyCheckins || {},
    s: state.weeklySchedule || {},
    p: (state.plannedWorkouts || []).map((p) => p.id),
    r: (state.coach?.readinessHistory || []).map((e) => [e.date, e.band]),
  };
  const str = JSON.stringify(projection);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${str.length}:${(h >>> 0).toString(36)}`;
}
let lastAthleteModelSignature = '';
useAppStore.subscribe((state) => {
  const signature = athleteModelSignature(state);
  if (signature !== lastAthleteModelSignature) {
    lastAthleteModelSignature = signature;
    // No hasInputs gate: deleting the last workout/check-in must refresh
    // to the honest empty model, not leave the old one (and its pain
    // facts) on screen. Logout/clear-all null the profile, which (via
    // the §26 derivation) keeps their explicit null in place.
    if (selectHasCompletedOnboarding(state)) {
      state.refreshAthleteModel();
    }
  }
});

// Emergency redundancy mirror. This used to rewrite FIVE keys (snapshot +
// per-collection legacy mirrors) 500 ms after EVERY state change — on
// top of the zustand persist blob, a budget phone serialized the full
// history three times per keystroke. Now: ONE snapshot write, 2 s
// trailing debounce. The legacy keys are still READ by the recovery path
// (old installs) but no longer written. A failed write (quota) is no
// longer swallowed silently — it flips a health flag the UI/diagnostics
// can read instead of pretending the mirror exists.
let snapshotWriteFailed = false;
export function getSnapshotWriteFailed(): boolean {
  return snapshotWriteFailed;
}

/**
 * Combined device-storage health: true when ANY local persistence
 * writer (main persist blob or emergency snapshot mirror) has failed
 * and not yet recovered. This is the flag the Data Vault warning reads
 * — before QA4A-004 the snapshot flag existed but had no UI consumer,
 * and the main blob had no flag at all.
 */
export function getStorageWriteFailed(): boolean {
  return mainStoreWriteFailed || snapshotWriteFailed;
}

/**
 * P3-C4: save-time persistence verdict for meal/workout saves —
 * true when the MAIN blob write failed (quota) or is refused
 * (future-version write block, P3-C1), i.e. this save will not
 * survive a restart. Deliberately excludes the emergency-snapshot
 * mirror: its failure alone does not lose the save, and warning
 * "not saved" then would be its own dishonesty. Callers flush
 * first (addMeal/addWorkout already do) so the flag is current.
 */
export function getPersistSaveFailed(): boolean {
  return mainStoreWriteFailed || isMainStoreWriteBlocked();
}

/**
 * Gauntlet DI-07: how many row dates the most recent importAllData
 * had to normalize (slash formats, future dates, malformed values).
 * The Data Vault reads this after a restore to tell the user.
 */
let lastImportNormalizedCount = 0;
export function getLastImportNormalizedCount(): number {
  return lastImportNormalizedCount;
}

/**
 * REL-11: true when the most recent importAllData / archive restore
 * could not persist progress photos (quota) — the photos are in
 * memory for this session only and vanish on reload. Restore
 * surfaces must check this instead of claiming full success.
 */
let lastImportPhotosPersistFailed = false;
export function getLastImportPhotosPersistFailed(): boolean {
  return lastImportPhotosPersistFailed;
}

/**
 * FUNC-27: shape-sanitize report from the most recent importAllData
 * — rows dropped/repaired because they could not render. The Data
 * Vault / Settings restore surfaces the total so a partial restore
 * is never presented as a complete one.
 */
let lastImportSanitizeReport: SanitizeReport | null = null;
export function getLastImportSanitizeReport(): SanitizeReport | null {
  return lastImportSanitizeReport;
}
export function getLastImportSkippedCount(): number {
  return lastImportSanitizeReport ? sanitizeReportTotal(lastImportSanitizeReport) : 0;
}

/**
 * Second-round B1b: purge broadcast marker. clearAllData writes the
 * purge timestamp here AFTER purging (purgeLocalAppData would remove
 * a pre-existing marker, so the write must come after the purge).
 * Other tabs converge on it two ways: (1) the storage-event listener
 * below resets their in-memory state to fresh, so a later claim or
 * write cannot resurrect; (2) a pending snapshot timer aborts when
 * the marker is at or after its schedule time. The marker is
 * monotonic in practice (one write per purge, timestamps only move
 * forward across purges); it is never exported in backups and never
 * blocks a tab that booted after the purge (lastSeen initializes to
 * the current marker at startup).
 */
export const PURGE_MARKER_KEY = 'ascend_purge_at';

if (typeof window !== 'undefined') {
  let syncTimer: any = null;
  let syncTimerScheduledAt = 0;
  const unsubscribe = useAppStore.subscribe((state) => {
    // Second-round B1b: cancel a pending timer on EVERY state change,
    // before any guard. Previously clearTimeout lived inside the data
    // guard below, so the reset-to-defaults set() (profile null, no
    // workouts, no PRs) never cancelled a timer scheduled by the
    // pre-reset state — e.g. the rehydrate inside
    // ensureDeleteWillPersist. That timer then fired after the purge
    // carrying the OLD state, and passed the fire-time proof below,
    // because the resetting tab legitimately holds leadership after
    // re-claim. The resetter's own timer was the systematic vector
    // behind the second live failure, not the old leader's.
    clearTimeout(syncTimer);
    syncTimer = null;
    // QA4-010: a follower tab must not overwrite the leader's snapshot.
    if (getTabLeaderGuard()?.shouldSuppressWrites()) return;
    if (state.profile || (state.workouts && state.workouts.length > 0) || (state.prs && state.prs.length > 0)) {
      syncTimerScheduledAt = Date.now();
      syncTimer = setTimeout(() => {
        // Preview-fix B1b (TOCTOU): this timer is scheduled while
        // leader but can fire arbitrarily late — background-tab
        // throttling stretches the 2s debounce, so it can land after
        // another tab took over and purged. The schedule-time check
        // above is not enough; prove leadership against the CURRENT
        // record before writing, or a stale snapshot resurrects
        // purged data via boot-time disaster recovery. A missing or
        // stale record is not proof (post-purge there is no record).
        try {
          const guard = getTabLeaderGuard();
          if (guard && !guard.isProvenLeader()) return;
        } catch {
          return;
        }
        // Second-round B1b: a purge marker at or after this timer's
        // schedule time means a reset happened after scheduling (the
        // old leader claims after the resetter unloads, then its
        // pending timer fires as proven leader). The captured state
        // predates the purge and must not be written. `>=` is
        // deliberate: a same-millisecond legitimate timer is just a
        // skipped redundancy-mirror write (the blob is primary),
        // while a stale snapshot resurrecting is the bug.
        try {
          if (typeof localStorage !== 'undefined') {
            const marker = Number(localStorage.getItem(PURGE_MARKER_KEY));
            if (marker && marker >= syncTimerScheduledAt) return;
          }
        } catch {
          return;
        }
        try {
          const snapshot = {
            profile: state.profile,
            prs: state.prs,
            workouts: state.workouts,
            meals: state.meals,
            bodyMetrics: state.bodyMetrics,
            macroGoals: state.macroGoals,
            plannedWorkouts: state.plannedWorkouts,
            favoriteFoods: state.favoriteFoods,
            customFoods: state.customFoods,
            mealDayKinds: state.mealDayKinds,
            policyDecisionRecords: state.policyDecisionRecords,
            policyDecisionsLedgerHistory: state.policyDecisionsLedgerHistory,
            policyDecisionApplications: state.policyDecisionApplications,
            goals: state.goals,
            userMode: state.userMode,
            theme: state.theme,
            themeMode: state.themeMode,
            savedAt: new Date().toISOString(),
          };
          localStorage.setItem('ascend_emergency_snapshot', JSON.stringify(snapshot));
          snapshotWriteFailed = false;
        } catch {
          snapshotWriteFailed = true;
          if (typeof console !== 'undefined') {
            console.warn('[ascend] Emergency snapshot write failed (storage quota?). Main store blob is unaffected.');
          }
        }
      }, 2000);
    }
  });

  // Clean up timer and unsubscribe on page unload to prevent memory leaks
  const cleanup = () => {
    clearTimeout(syncTimer);
    unsubscribe();
  };
  window.addEventListener('beforeunload', cleanup);
  window.addEventListener('pagehide', cleanup);
}

// Second-round B1b: purge convergence. When another tab resets, this
// tab's in-memory state is stale by definition — without convergence
// it can resurrect the purged data the moment it claims leadership
// (resetter unloads) or writes (any later state change that slips
// past suppression). The storage event fires in every OTHER live tab
// when the marker is written, so convergence is prompt; it never
// fires in the originating tab, so no loop is possible. Converging
// means exactly the clearAllData state reset, WITHOUT re-purging,
// re-claiming, or re-marking (convergeOnly): the resulting persist
// write, if any, carries fresh defaults — harmless whether this tab
// is follower (suppressed) or leader (defaults blob). The
// reset-to-defaults set() also cancels any pending snapshot timer
// via the subscribe fix above. A tab that boots after a purge
// initializes lastSeen to the current marker, so an old purge never
// wipes a fresh boot (disk is already clean then).
if (typeof window !== 'undefined') {
  let lastSeenPurgeAt = 0;
  try {
    lastSeenPurgeAt = Number(localStorage.getItem(PURGE_MARKER_KEY)) || 0;
  } catch {
    // Storage unavailable — convergence simply never triggers.
  }
  window.addEventListener('storage', (event) => {
    try {
      if (!event || event.key !== PURGE_MARKER_KEY || !event.newValue) return;
      const marker = Number(event.newValue);
      if (!marker || marker <= lastSeenPurgeAt) return;
      lastSeenPurgeAt = marker;
      useAppStore.getState().clearAllData({ convergeOnly: true });
    } catch {
      // A broadcast must never break the app shell.
    }
  });
}

// P3-N2: follower→leader promotion (banner takeover, leader-exit
// auto-promotion, stale-record claim) rehydrates from disk before
// this tab can write — its in-memory state is stale and its first
// edit/persist/sync-push used to overwrite the leader's newer
// blob. The guard invokes this synchronously at promotion; the
// rehydrate's storage read cancels any suppressed pending persist
// write (debounced-persist getItem) in the same task. Optional
// call: unit-test doubles for tab-leader may not provide the
// registrar.
try {
  setTabPromotionHandler?.(() =>
    // Return the promise: the guard suppresses writes until the
    // rehydrate lands (Batch 17 same-tick edit guard).
    useAppStore.persist.rehydrate(),
  );
} catch {
  // The guard must never break the app shell.
}
