import { UserProfile, PersonalRecord, WorkoutEntry, MealEntry, ProgressPhoto } from './types';
import { LOGGED_OUT_LATCH_KEY } from './logged-out-latch';
import { cancelMainStorePersist } from './debounced-persist';
import { normalizeRowDates, normalizeAndDedupeBodyMetricDates } from './formatters';
import {
  sanitizeStateSlices,
  sanitizeReportTotal,
  type SanitizeReport,
} from './persist-sanitize';
import { useCoachChatStore } from './coach-chat-store';
import { clearGaCookies } from './telemetry';

/**
 * Mirrors PERSIST_VERSION in store.ts (duplicated to avoid an import
 * cycle; a test pins the two equal). FUNC-40: importFullBackupJSON
 * used to write the EXISTING blob's version, so imported old-format
 * data skipped migratePersistedState entirely. Writing the current
 * version is correct only because the import path now shape-
 * sanitizes (below) and the merge path re-sanitizes on boot.
 */
export const CURRENT_PERSIST_VERSION = 4;

/** Mirrors PROGRESS_PHOTOS_KEY in store.ts (duplicated to avoid an import cycle). */
const PROGRESS_PHOTOS_STORAGE_KEY = 'ascend_progress_photos_v1';

/**
 * P3-M2 (Batch 15): mirrors COACH_CHAT_STORAGE_KEY
 * (coach-chat-store.ts) and FORM_SESSIONS_STORAGE_KEY
 * (features/form-coach/repositories/form-session-storage.ts),
 * duplicated to avoid import cycles; a test pins all three equal.
 * Export used to omit both, contradicting privacy §8 "export all
 * of your local data".
 */
export const COACH_CHAT_EXPORT_KEY = 'ascend_coach_chat_v1';
export const FORM_SESSIONS_EXPORT_KEY = 'ascend_form_coach_sessions';
/** P4-M2A (Batch 17): local AI-report audit log (ReportAIModal). */
export const AI_REPORTS_EXPORT_KEY = 'ascend_ai_reports';

const PREFIX = 'ascend_';

/**
 * Keys that must survive a "Delete WebApp Data & Reset": the backend
 * connection config the athlete entered, their theme preference, and the
 * session flag. Everything else under the ascend_ namespace is athlete
 * data and gets wiped.
 */
export const PRESERVED_LOCAL_KEYS: ReadonlySet<string> = new Set([
  'ascend_supabase_url',
  'ascend_supabase_anon_key',
  'ascend_theme',
  'ascend_theme_mode',
  'ascend_has_custom_theme',
  LOGGED_OUT_LATCH_KEY,
]);

/**
 * Returns the subset of localStorage keys a data reset must remove.
 * Pure function — unit-testable without a DOM.
 */
export function getPurgeableLocalKeys(allKeys: readonly string[]): string[] {
  return allKeys.filter((k) => k.startsWith(PREFIX) && !PRESERVED_LOCAL_KEYS.has(k));
}

/**
 * Removes every purgeable ascend_* key from localStorage and returns the
 * removed keys. This is what makes "Delete WebApp Data & Reset" honest:
 * without it, discrete legacy mirrors (ascend_profile, ascend_prs,
 * ascend_workouts, ascend_meals, emergency snapshots) are re-read on boot
 * and resurrect supposedly deleted data.
 */
/**
 * Cache names that belong to this app (final-cert SEC F-05): the
 * service worker's caches are all named `ascend-…`
 * (src/lib/sw-template.ts). Pure — unit-testable without a DOM.
 */
export function getAppCacheNames(allNames: readonly string[]): string[] {
  return allNames.filter((n) => n.startsWith('ascend-'));
}

/**
 * Delete the app's Cache Storage caches (page-side Cache Storage API).
 * The localStorage purge alone left SW-cached content — including
 * responses cached by the old default fetch branch — behind on
 * logout / "Delete WebApp Data & Reset", so the purge's promise was
 * incomplete on a shared device. Guarded for environments without the
 * caches API; best-effort, never throws. Returns the deleted names.
 */
export async function purgeAppCaches(): Promise<string[]> {
  try {
    if (typeof window === 'undefined' || typeof caches === 'undefined') return [];
    const names = getAppCacheNames(await caches.keys());
    await Promise.all(names.map((n) => caches.delete(n)));
    return names;
  } catch {
    return [];
  }
}

export function purgeLocalAppData(): string[] {
  // PERF-3: drop any pending debounced persist write first — a
  // timer flushing after the purge would resurrect the blob.
  cancelMainStorePersist();
  // P4-M3C (Batch 17): the GA _ga/_gid/_gat cookies are not
  // localStorage — the purge below never touched them, so the
  // pre-deletion analytics ID survived a wipe and was reused on
  // re-opt-in. Expire them on every purge (deletion wipe incl.).
  clearGaCookies();
  // SEC F-05: the data purge must also drop Cache Storage (async,
  // fire-and-forget — the localStorage sweep stays synchronous).
  void purgeAppCaches();
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k) keys.push(k);
  }
  const purgeable = getPurgeableLocalKeys(keys);
  purgeable.forEach((k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // Best effort
    }
  });
  return purgeable;
}

/**
 * Stable guest identity. Minted once per device and reused for every guest
 * onboarding, so a guest who logs out and onboards again keeps the SAME
 * identity — their old data stays attributable instead of being orphaned
 * under a fresh random id. Wiped by "Delete WebApp Data & Reset" (fresh
 * start), preserved by logout.
 *
 * LIVE CODE (Batch 14d, P2-L5): callers are Onboarding (guest profile id)
 * and store.ts (fresh-start profile id). It is disclosed as an on-device
 * guest profile ID in PLAY_STORE_COMPLIANCE.md's User IDs row — if this
 * id ever starts being transmitted, that row and the Data Safety answers
 * must change with it.
 */
const GUEST_ID_KEY = 'ascend_guest_id';

export function getOrCreateGuestId(): string {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return 'guest_server';
  }
  try {
    let id = localStorage.getItem(GUEST_ID_KEY);
    if (!id) {
      id = 'guest_' + generateId().replace(/-/g, '').slice(0, 16);
      localStorage.setItem(GUEST_ID_KEY, id);
    }
    return id;
  } catch {
    return 'guest_fallback';
  }
}

export function generateId(): string {
  // Use the Web Crypto API for cryptographically strong IDs when available,
  // falling back to Math.random only in constrained environments.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let hex = '';
    for (let i = 0; i < 16; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex;
  }
  return Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
}

function save<T>(key: string, data: T): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PREFIX + key, JSON.stringify(data));
    }
  } catch (error) {
    console.error(`Error saving ${key} to localStorage`, error);
  }
}

function load<T>(key: string, defaultValue: T): T {
  try {
    if (typeof window !== 'undefined') {
      const item = window.localStorage.getItem(PREFIX + key);
      return item ? JSON.parse(item) : defaultValue;
    }
  } catch (error) {
    console.error(`Error loading ${key} from localStorage`, error);
  }
  return defaultValue;
}









export interface CustomBarcodeItem {
  barcode: string;
  name: string;
  brand?: string;
  per100g: {
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
  };
  servingSize?: string;
  servingQuantity?: number;
  updatedAt: number;
}

export function getCustomBarcodes(): Record<string, CustomBarcodeItem> {
  return load<Record<string, CustomBarcodeItem>>('custom_barcodes', {});
}

export function getCustomBarcode(barcode: string): CustomBarcodeItem | null {
  const clean = barcode.trim().replace(/\D/g, '');
  if (!clean) return null;
  const barcodes = getCustomBarcodes();
  return barcodes[clean] || null;
}

export function saveCustomBarcode(item: CustomBarcodeItem): void {
  const clean = item.barcode.trim().replace(/\D/g, '');
  if (!clean) return;
  const current = getCustomBarcodes();
  current[clean] = {
    ...item,
    barcode: clean,
    updatedAt: Date.now(),
  };
  save('custom_barcodes', current);
}

export interface FullAppBackup {
  version: string;
  exportedAt: string;
  source: string;
  profile?: UserProfile | null;
  prs?: PersonalRecord[];
  workouts?: WorkoutEntry[];
  meals?: MealEntry[];
  customBarcodes?: Record<string, CustomBarcodeItem>;
  progressPhotos?: ProgressPhoto[];
  /** P3-M2: coach-chat thread (sanitized messages only). */
  coachChat?: { messages: Record<string, any>[] };
  /** P3-M2: Form Coach session summaries (never video). */
  formCoachSessions?: Record<string, any>[];
  /** P4-M2A: local AI-report audit log entries. */
  aiReports?: Record<string, any>[];
  [key: string]: any;
}

/**
 * THE backup field list — every exporter (Data Vault modal, storage
 * helper, emergency snapshot) builds from this one function. Two
 * divergent exporters used to write the same filename with different
 * contents: the modal's 11-field payload silently dropped the weekly
 * schedule, training profile, UI preferences, water/creatine logs,
 * custom barcodes AND all progress photos, and restore defaulted them.
 */
const BACKUP_STATE_FIELDS = [
  'profile',
  'prs',
  'workouts',
  'meals',
  'bodyMetrics',
  'plannedWorkouts',
  'deletedPlanIds',
  'deletedPrIds',
  'deletedWorkoutIds',
  'deletedMealIds',
  'deletedBodyMetricIds',
  'customFoods',
  'mealDayKinds',
  'userPortionPreferences',
  'favoriteFoods',
  'prTargets',
  'macroGoals',
  'theme',
  'themeMode',
  'hasCustomTheme',
  'hasCompletedOnboarding',
  'weeklySchedule',
  'uiPreferences',
  'trainingProfile',
  'goals',
  'userMode',
  'waterLogs',
  'waterBatches',
  'hydrationConfig',
  'creatineLogs',
  'creatineConfig',
  'creatineSupply',
  'dayTypeOverrides',
  'gymLogs',
  'trainingDecisions',
  'decisionsLedgerHistory',
  'lifterProfile',
  // NOTE: athleteModel is deliberately NOT a backup field — it is fully
  // derived and recomputed on import from the restored inputs, so
  // exporting the blob would ship dead bytes in every backup.
  // coachBlocks IS a backup field (PR-B): it holds user decisions
  // (approved blocks, adopted plans, plateau choices) that cannot be
  // re-derived from history.
  'coachBlocks',
  // weeklyReviews (PR-C): seen/applied state is user data.
  'weeklyReviews',
  'notificationPreferences',
  'xp',
  'streak',
  'challenges',
  'friendChallenges',
  'runProgram',
  'coach',
  'policyDecisionRecords',
  'policyDecisionsLedgerHistory',
  'policyDecisionApplications',
  'customExerciseMuscles',
  'dailyCheckins',
  // FUNC-28: persisted slices that were missing from the backup —
  // goal provenance prefs/diagnostics, tombstone stamps (deletion
  // propagation), and the in-progress workout draft.
  'autoRecalculateGoals',
  'goalRecalcPromptSeen',
  'goalDiagnostics',
  'tombstoneStamps',
  'activeWorkoutDraft',
] as const;

const SENSITIVE_BACKUP_KEYS = ['customGeminiKey', 'apiKey', 'token', 'password', 'secret'];

/**
 * Keys a payload may carry and still count as ASCEND data. The union of
 * the backup field list plus the extras that travel outside it
 * (customBarcodes / progressPhotos) and store-only slices that partial
 * imports legitimately carry (e.g. the Policy v0 ledger).
 */
const RECOGNIZED_BACKUP_KEYS: ReadonlySet<string> = new Set<string>([
  ...BACKUP_STATE_FIELDS,
  'customBarcodes',
  'progressPhotos',
  'coachChat',
  'formCoachSessions',
  'aiReports',
  'hiddenBuiltinRoutineIds',
  'activeWorkoutDraft',
  'lastActiveTab',
  'lastProgressSubTab',
  'lastTrainSubTab',
]);

/**
 * Backup shape gate (QA4-013). True only when the payload is a plain
 * object carrying at least one recognized ASCEND field. Before this,
 * `{"hello":1}` passed every import path and reported success while
 * restoring nothing.
 */
export function isRecognizedBackupData(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  return Object.keys(data as Record<string, unknown>).some((k) => RECOGNIZED_BACKUP_KEYS.has(k));
}

/**
 * P3-M2: sanitize a coach-chat payload for export/import. Only
 * well-shaped messages survive (role + string content, capped like
 * the store's own persist cap); action receipts ride along through
 * the deep sensitive-key strip. The daily-left counter is NOT
 * exported — it is a server-reported allowance, not user data, and
 * restoring a stale count would misstate today's quota.
 */
export function sanitizeCoachChatForBackup(
  raw: unknown,
): { messages: Record<string, any>[] } | undefined {
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  if (!obj || !Array.isArray(obj.messages)) return undefined;
  const messages = obj.messages
    .filter(
      (m): m is Record<string, any> =>
        Boolean(m) &&
        typeof m === 'object' &&
        !Array.isArray(m) &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string',
    )
    .slice(-100)
    .map((m) => {
      const clean = sanitizeImportObject(m);
      clean.content = String(m.content).slice(0, 8000);
      return clean;
    });
  return { messages };
}

/**
 * P3-M2: sanitize Form Coach session summaries for export/import
 * (plain objects only, store's own 50-session cap, sensitive keys
 * stripped deep). Summaries only — video never leaves the device
 * and is not part of a session record.
 */
export function sanitizeFormSessionsForBackup(
  raw: unknown,
): Record<string, any>[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter(
      (s): s is Record<string, any> =>
        Boolean(s) && typeof s === 'object' && !Array.isArray(s),
    )
    .slice(0, 50)
    .map((s) => sanitizeImportObject(s));
}

/**
 * P4-M2A: sanitize the local AI-report log for export/import
 * (plain objects only, ReportAIModal's own 50-entry cap, sensitive
 * keys stripped deep).
 */
export function sanitizeAiReportsForBackup(
  raw: unknown,
): Record<string, any>[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter(
      (r): r is Record<string, any> =>
        Boolean(r) && typeof r === 'object' && !Array.isArray(r),
    )
    .slice(-50)
    .map((r) => sanitizeImportObject(r));
}

function readCoachChatFromDisk(): { messages: Record<string, any>[] } | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(COACH_CHAT_EXPORT_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    // Zustand persist shape: { state: { messages, ... }, version }
    return sanitizeCoachChatForBackup(parsed?.state ?? parsed);
  } catch {
    return undefined;
  }
}

function readFormSessionsFromDisk(): Record<string, any>[] | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(FORM_SESSIONS_EXPORT_KEY);
    if (!raw) return undefined;
    return sanitizeFormSessionsForBackup(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function readAiReportsFromDisk(): Record<string, any>[] | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(AI_REPORTS_EXPORT_KEY);
    if (!raw) return undefined;
    return sanitizeAiReportsForBackup(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export function buildFullBackup(
  state: Record<string, any>,
  extras?: {
    customBarcodes?: Record<string, CustomBarcodeItem>;
    progressPhotos?: ProgressPhoto[];
    coachChat?: { messages: Record<string, any>[] };
    formCoachSessions?: Record<string, any>[];
    aiReports?: Record<string, any>[];
  }
): FullAppBackup {
  const backup: Record<string, any> = {
    version: '2.0.0',
    exportedAt: new Date().toISOString(),
    source: 'ASCEND Strength Tracker',
  };
  for (const field of BACKUP_STATE_FIELDS) {
    if (state && state[field] !== undefined) backup[field] = state[field];
  }
  for (const key of SENSITIVE_BACKUP_KEYS) delete backup[key];
  if (extras?.customBarcodes !== undefined) backup.customBarcodes = extras.customBarcodes;
  if (extras?.progressPhotos !== undefined) backup.progressPhotos = extras.progressPhotos;
  // P3-M2: coach-chat + Form Coach local data are part of the
  // export scope (privacy §8). Default to the on-disk copies so
  // EVERY exporter (Data Vault, Settings, archive) includes them;
  // callers may pass explicit values (tests, live store).
  // P4-M2A (Batch 17): the slices are ALWAYS present, explicitly
  // empty when there is nothing — omitting an empty chat made a
  // backup taken after deleting the chat restore as "keep current"
  // and resurrect the deleted thread on the target device. A
  // present-but-empty slice now means "replace with empty"; only
  // OLD backups without the key keep current data. Archived
  // Start-fresh generations are deliberately NOT nested here
  // (archive creation builds from this same function — nesting
  // would recurse and multiply photo bytes); privacy §8 + the
  // Settings export hint state that exclusion exactly.
  const coachChat =
    extras?.coachChat !== undefined
      ? sanitizeCoachChatForBackup(extras.coachChat)
      : readCoachChatFromDisk();
  backup.coachChat = coachChat ?? { messages: [] };
  const formCoachSessions =
    extras?.formCoachSessions !== undefined
      ? sanitizeFormSessionsForBackup(extras.formCoachSessions)
      : readFormSessionsFromDisk();
  backup.formCoachSessions = formCoachSessions ?? [];
  const aiReports =
    extras?.aiReports !== undefined
      ? sanitizeAiReportsForBackup(extras.aiReports)
      : readAiReportsFromDisk();
  backup.aiReports = aiReports ?? [];
  return backup as FullAppBackup;
}

function readProgressPhotosFromDisk(): ProgressPhoto[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PROGRESS_PHOTOS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const DISALLOWED_IMPORT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'customGeminiKey',
  'apiKey',
  'token',
  'password',
  'secret',
]);

function sanitizeImportObject<T extends Record<string, any>>(obj: any): T {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {} as T;
  }
  const clean: Record<string, any> = Object.create(null);
  for (const [key, value] of Object.entries(obj)) {
    if (DISALLOWED_IMPORT_KEYS.has(key)) continue;
    if (key.includes('__proto__') || key.includes('constructor') || key.includes('prototype')) continue;
    if (Array.isArray(value)) {
      clean[key] = value.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item) ? sanitizeImportObject(item) : item
      );
    } else if (value && typeof value === 'object') {
      clean[key] = sanitizeImportObject(value);
    } else {
      clean[key] = value;
    }
  }
  return clean as T;
}

/**
 * FUNC-26: true when a built backup carries no user data at all —
 * exporting it under a success toast is a false backup. Profile,
 * workouts, meals or PRs present means there is something to save.
 */
export function isEmptyBackup(backup: Record<string, any>): boolean {
  const hasRows = (v: unknown) => Array.isArray(v) && v.length > 0;
  return (
    !backup.profile &&
    !hasRows(backup.workouts) &&
    !hasRows(backup.meals) &&
    !hasRows(backup.prs) &&
    // P3-M2: a chat/form-only backup is still user data.
    !hasRows(backup.coachChat?.messages) &&
    !hasRows(backup.formCoachSessions) &&
    !hasRows(backup.aiReports)
  );
}

/**
 * Builds the backup JSON from LIVE state when the caller passes it
 * (Settings / BackupNudge pass useStore.getState() — storage cannot
 * import the store, cycle). The old implementation read the
 * persisted ascend_store blob: when persist was failing (quota) or
 * suppressed (follower tab) the file was stale, and when the blob
 * was missing/corrupt it was near-empty — under a success toast.
 * Returns null for an empty backup or any failure; callers must
 * show an error and must NOT record a backup as exported.
 * The no-arg blob path remains only for legacy callers/tests.
 */
export function exportFullBackupJSON(
  liveState?: Record<string, any>
): string | null {
  if (typeof window === 'undefined') return null;
  try {
    let storeData: Record<string, any> = {};
    if (liveState && typeof liveState === 'object') {
      storeData = liveState;
    } else {
      const rawStore = window.localStorage.getItem('ascend_store');
      if (rawStore) {
        try {
          const parsed = JSON.parse(rawStore);
          storeData = parsed.state || parsed;
        } catch {}
      }
    }

    const backup = buildFullBackup(storeData, {
      customBarcodes: getCustomBarcodes(),
      progressPhotos: Array.isArray(storeData.progressPhotos)
        ? storeData.progressPhotos
        : readProgressPhotosFromDisk(),
    });
    if (isEmptyBackup(backup as Record<string, any>)) return null;
    return JSON.stringify(backup, null, 2);
  } catch (err) {
    console.error('Error generating full backup JSON', err);
    return null;
  }
}

/**
 * FUNC-73: ONE backup size cap everywhere. The import parser capped
 * at 10 MB while DataVault/Settings/Onboarding file pickers allowed
 * 20 MB — a photo-heavy backup the app itself exported could not be
 * restored on a fresh install. Every picker, the parser, and the
 * export warning now share this constant.
 */
export const MAX_BACKUP_IMPORT_BYTES = 20 * 1024 * 1024; // 20 MB

/** True when an exported backup is too large to ever re-import. */
export function backupExceedsImportCap(jsonString: string): boolean {
  return typeof jsonString === 'string' && jsonString.length > MAX_BACKUP_IMPORT_BYTES;
}

export interface BackupRestoreSummary {
  /** YYYY-MM-DD the backup was exported, or null when absent/invalid. */
  exportedDate: string | null;
  workouts: number;
  meals: number;
  prs: number;
  progressPhotos: number;
}

/**
 * REL-11: what the overwrite-confirmation dialog shows before a
 * restore replaces current data — backup date + record counts.
 * Pure and defensive: a malformed payload summarizes as zeros/null
 * rather than throwing (the import path itself validates).
 */
export function summarizeBackupForRestore(data: unknown): BackupRestoreSummary {
  const obj =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  let exportedDate: string | null = null;
  if (typeof obj.exportedAt === 'string') {
    const parsed = new Date(obj.exportedAt);
    if (!Number.isNaN(parsed.getTime())) {
      exportedDate = parsed.toISOString().slice(0, 10);
    }
  }
  return {
    exportedDate,
    workouts: count(obj.workouts),
    meals: count(obj.meals),
    prs: count(obj.prs),
    progressPhotos: count(obj.progressPhotos),
  };
}

let lastImportError: string | null = null;

/** The reason the most recent import attempt was rejected, if any. */
export function getLastImportError(): string | null {
  return lastImportError;
}

let lastBackupNormalizedCount = 0;

/** Gauntlet DI-07: rows whose dates the last import normalized. */
export function getLastImportNormalizedCount(): number {
  return lastBackupNormalizedCount;
}

/** FUNC-27: rows the last direct-blob import dropped/repaired. */
let lastBackupSanitizeReport: SanitizeReport | null = null;
export function getLastBackupSkippedCount(): number {
  return lastBackupSanitizeReport ? sanitizeReportTotal(lastBackupSanitizeReport) : 0;
}

/**
 * Restores the backup payload parts that live OUTSIDE the store
 * blob: custom barcodes, progress photos, coach chat, and Form
 * Coach sessions (each replaced into its own storage key, P3-N6).
 * Shared by importFullBackupJSON
 * (the direct-blob path, used by Onboarding) and the Settings restore,
 * which since re-audit DI-R4 routes store fields exclusively through
 * the store's validated, R1-stamped importAllData path and calls this
 * helper only for the side keys — the same split the store's own
 * restoreArchivedHistory already uses.
 *
 * Expects a sanitized payload object (importFullBackupJSON passes its
 * sanitized copy; the barcode block sanitizes its sub-object again,
 * and photos are shape-filtered, so a raw parsed payload is equally
 * safe). Mutates the passed object the way the original inline code
 * did: progressPhotos is removed so it never lands in the store blob.
 */
export function restoreBackupSideData(data: Record<string, any>): boolean {
  if (typeof window === 'undefined' || !data || typeof data !== 'object') return false;
  let ok = true;

  // Restore custom barcodes if present. FUNC-74: write directly and
  // report failure — save() swallows quota errors, which let a
  // half-restored backup toast success.
  // P3-N6: replace, don't merge — restore is confirmed as replacing
  // current data, and every other side slice here (photos, coach
  // chat, form sessions) already replaces. Merging kept the previous
  // device's barcodes alive inside the restored state. An absent
  // slice (old backup) leaves current barcodes untouched.
  if (data.customBarcodes && typeof data.customBarcodes === 'object') {
    const safeBarcodes = sanitizeImportObject(data.customBarcodes);
    try {
      window.localStorage.setItem(PREFIX + 'custom_barcodes', JSON.stringify(safeBarcodes));
    } catch {
      ok = false;
    }
  }

  // Restore progress photos to their dedicated key if present (they
  // live outside the store blob by design).
  if (Array.isArray(data.progressPhotos)) {
    const validPhotos = data.progressPhotos.filter(
      (p: any) =>
        p &&
        typeof p === 'object' &&
        typeof p.id === 'string' &&
        typeof p.dataUrl === 'string' &&
        p.dataUrl.startsWith('data:image/')
    );
    try {
      window.localStorage.setItem(
        PROGRESS_PHOTOS_STORAGE_KEY,
        JSON.stringify(validPhotos.slice(0, 24))
      );
    } catch {
      ok = false;
    }
    delete data.progressPhotos;
  }

  // P3-M2: restore coach-chat thread to its own persist key
  // (zustand shape; counter reset — server re-reports on next send).
  // P4-M2A: a PRESENT key replaces even when empty (or malformed —
  // sanitized to empty): a backup made after deleting the chat
  // must delete it on restore, not resurrect the target's thread.
  // Only an ABSENT key (old backup) keeps current data. The
  // in-memory store is synced too, or its next persist would
  // rewrite the pre-restore thread over the restored key.
  if (data.coachChat !== undefined) {
    const coachChat = sanitizeCoachChatForBackup(data.coachChat) ?? {
      messages: [],
    };
    try {
      window.localStorage.setItem(
        COACH_CHAT_EXPORT_KEY,
        JSON.stringify({
          state: {
            messages: coachChat.messages,
            dailyLeft: null,
            dailyLeftDate: null,
          },
          version: 1,
        }),
      );
      useCoachChatStore.setState({
        messages: coachChat.messages as never,
        dailyLeft: null,
        dailyLeftDate: null,
      });
    } catch {
      ok = false;
    }
    delete data.coachChat;
  }

  // P3-M2: restore Form Coach session summaries to their key.
  // P4-M2A: present-but-empty/malformed replaces with empty, same
  // rule as coach chat above.
  if (data.formCoachSessions !== undefined) {
    const sessions = sanitizeFormSessionsForBackup(data.formCoachSessions) ?? [];
    try {
      window.localStorage.setItem(
        FORM_SESSIONS_EXPORT_KEY,
        JSON.stringify(sessions),
      );
    } catch {
      ok = false;
    }
    delete data.formCoachSessions;
  }

  // P4-M2A: restore the local AI-report log to its key, same
  // present-replaces rule.
  if (data.aiReports !== undefined) {
    const reports = sanitizeAiReportsForBackup(data.aiReports) ?? [];
    try {
      window.localStorage.setItem(
        AI_REPORTS_EXPORT_KEY,
        JSON.stringify(reports),
      );
    } catch {
      ok = false;
    }
    delete data.aiReports;
  }
  return ok;
}

export function importFullBackupJSON(jsonString: string): boolean {
  lastImportError = null;
  if (typeof window === 'undefined') return false;
  try {
    if (!jsonString || typeof jsonString !== 'string') {
      lastImportError = 'That backup file is empty or unreadable.';
      return false;
    }
    // Gauntlet R12 + FUNC-73: cap shared with every file picker and
    // the export warning (MAX_BACKUP_IMPORT_BYTES).
    if (jsonString.length > MAX_BACKUP_IMPORT_BYTES) {
      lastImportError = `Backup file is too large (max ${Math.round(
        MAX_BACKUP_IMPORT_BYTES / (1024 * 1024),
      )} MB).`;
      return false;
    }

    const rawData = JSON.parse(jsonString);
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
      lastImportError = 'That file is not a valid ASCEND backup.';
      return false;
    }
    // Shape gate (QA4-013): reject payloads with no recognized ASCEND
    // fields instead of merging nothing and reporting success.
    if (!isRecognizedBackupData(rawData)) {
      lastImportError = 'That file does not look like an ASCEND backup.';
      return false;
    }
    // FUNC-27: future-major backups may carry shapes this build
    // cannot render — reject honestly (same gate as importAllData).
    if (typeof rawData.version === 'string' && Number.parseInt(rawData.version, 10) > 2) {
      lastImportError = 'That backup was made by a newer version of ASCEND. Update the app and try again.';
      return false;
    }

    // Deep sanitize imported object to prevent prototype pollution and unauthorized credential injection
    const protoSafe = sanitizeImportObject(rawData);
    // FUNC-27: shape-sanitize slices before they reach the blob —
    // this path writes ascend_store directly, so a corrupt row here
    // used to persist and crash every load. Dropped/repaired rows
    // are counted for the caller (getLastBackupSkippedCount).
    const sanitized = sanitizeStateSlices(protoSafe);
    const data = sanitized.state;
    lastBackupSanitizeReport = sanitized.report;

    // FUNC-74: side data (custom barcodes, progress photos) used to
    // be overwritten BEFORE the main blob write — a quota failure on
    // the main write left a half-restored state behind an error.
    // Now: snapshot everything, write main first, side second, and
    // roll all three keys back if either write fails.
    const snapshot: Record<string, string | null> = {
      ascend_store: window.localStorage.getItem('ascend_store'),
      [PREFIX + 'custom_barcodes']: window.localStorage.getItem(PREFIX + 'custom_barcodes'),
      [PROGRESS_PHOTOS_STORAGE_KEY]: window.localStorage.getItem(PROGRESS_PHOTOS_STORAGE_KEY),
      // P3-M2: side keys restored below roll back with the rest.
      [COACH_CHAT_EXPORT_KEY]: window.localStorage.getItem(COACH_CHAT_EXPORT_KEY),
      [FORM_SESSIONS_EXPORT_KEY]: window.localStorage.getItem(FORM_SESSIONS_EXPORT_KEY),
      [AI_REPORTS_EXPORT_KEY]: window.localStorage.getItem(AI_REPORTS_EXPORT_KEY),
    };
    const rollback = () => {
      // Two-phase: clear first so the (previously fitting) snapshot
      // is not competing for quota with the failed restore's bytes.
      for (const key of Object.keys(snapshot)) {
        try {
          window.localStorage.removeItem(key);
        } catch {
          // Best effort — storage is already failing.
        }
      }
      for (const [key, raw] of Object.entries(snapshot)) {
        if (raw === null) continue;
        try {
          window.localStorage.setItem(key, raw);
        } catch {
          // Best effort — storage is already failing.
        }
      }
    };

    // Restore main ascend_store
    const rawStore = window.localStorage.getItem('ascend_store');
    let currentState: Record<string, any> = {};
    if (rawStore) {
      try {
        const parsed = JSON.parse(rawStore);
        currentState = parsed.state || parsed;
      } catch {}
    }

    const nextState: Record<string, any> = {
      ...currentState,
      ...data,
      // §26: no completion flag to force — completion derives
      // from the restored profile's presence.
      _hasHydrated: true,
    };
    // F12 (preview-fix) + gauntlet DI-07: same entry-date rule as
    // importAllData — this path writes the blob directly, bypassing
    // importAllData's validation, so ALL date-bearing collections are
    // normalized here too (valid days unchanged, salvageable formats
    // localized, invalid/future → today), and body metrics are
    // deduped by date. The count is readable via
    // getLastImportNormalizedCount().
    lastBackupNormalizedCount = 0;
    for (const key of ['workouts', 'meals', 'prs'] as const) {
      if (Array.isArray(nextState[key])) {
        const { rows, normalizedCount } = normalizeRowDates(nextState[key]);
        lastBackupNormalizedCount += normalizedCount;
        nextState[key] = rows;
      }
    }
    if (Array.isArray(nextState.bodyMetrics)) {
      const { rows, normalizedCount } = normalizeAndDedupeBodyMetricDates(nextState.bodyMetrics);
      lastBackupNormalizedCount += normalizedCount;
      nextState.bodyMetrics = rows;
    }
    delete nextState.customBarcodes;
    delete nextState.progressPhotos;
    // P3-M2: side data lives in its own keys, never the store blob.
    delete nextState.coachChat;
    delete nextState.formCoachSessions;
    delete nextState.aiReports;
    delete nextState.version;
    delete nextState.exportedAt;
    delete nextState.source;
    delete nextState.customGeminiKey;
    delete nextState.apiKey;
    delete nextState.token;
    delete nextState.password;
    delete nextState.secret;
    // Slices inherited from the replaced blob were never validated
    // either — sanitize the merged result so the written blob is
    // render-safe as a whole, not just in the imported fields.
    const finalState = sanitizeStateSlices(nextState).state;

    // PERF-3: this path writes the blob directly; a pending
    // debounced persist of the pre-import state flushing afterwards
    // would silently undo the import.
    cancelMainStorePersist();
    try {
      window.localStorage.setItem(
        'ascend_store',
        JSON.stringify({
          state: finalState,
          // FUNC-40: current version, not the replaced blob's — the
          // payload was shape-sanitized above and merge re-sanitizes
          // on boot, so no migration is being skipped unsafely.
          version: CURRENT_PERSIST_VERSION,
        })
      );
    } catch {
      rollback();
      lastImportError =
        'Restore failed: not enough storage space on this device. Nothing was changed.';
      return false;
    }

    // Main blob landed — now the side keys. A failure here rolls
    // the whole restore back rather than leaving it half-applied.
    if (!restoreBackupSideData(data)) {
      rollback();
      lastImportError =
        'Restore failed: not enough storage space on this device. Nothing was changed.';
      return false;
    }

    return true;
  } catch (err) {
    console.error('Error importing full backup JSON', err);
    lastImportError = 'That backup file could not be read (invalid or corrupted file).';
    return false;
  }
}

