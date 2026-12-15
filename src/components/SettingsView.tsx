'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useStore, getLastImportNormalizedCount, getLastImportSkippedCount, getLastImportPhotosPersistFailed } from '@/lib/store';
import { localizedUserMessage } from '@/lib/user-error';
import { useToast } from '@/components/ui/Toast';
import { ensureDeleteWillPersist, ensureImportWillPersist } from '@/lib/delete-persist-guard';
import { resolveWorkoutMode } from '@/lib/workout-mode';
import {
  ChevronLeft,
  ChevronRight,
  User,
  Shield,
  Download,
  Upload,
  RefreshCw,
  Trash2,
  Lock,
  Moon,
  Sun,
  Laptop,
  CheckCircle2,
  AlertCircle,
  FileText,
  ExternalLink,
  Calendar,
  Bell,
  LogOut,
  ChevronDown,
  MessageCircle,
} from 'lucide-react';
import { exportFullBackupJSON, restoreBackupSideData, summarizeBackupForRestore, MAX_BACKUP_IMPORT_BYTES, backupExceedsImportCap, type BackupRestoreSummary } from '@/lib/storage';
import { recordBackupExported } from '@/lib/backup-nudge';
import { buildCombinedCsvExport } from '@/lib/csv-export';
import { getLocalTodayStr, formatDateTime } from '@/lib/formatters';
import { useSupabaseSync } from '@/lib/supabase/useSupabaseSync';
import { selectSyncLabel } from '@/lib/supabase/sync-state';
import type { SyncQuarantineCollection } from '@/lib/supabase/sync';
import { useAppNavigation } from '@/lib/navigation';
import { getTelemetryConsent, setTelemetryConsent, wasTelemetryStoppedThisSession, TelemetryConsent, TELEMETRY_CONSENT_EVENT } from '@/lib/telemetry';
import { API_BASE_URL } from '@/lib/api-client';
import { legalPageHref } from '@/lib/legal';
import ConfirmationModal from '@/components/ConfirmationModal';
import DataVaultModal from '@/components/DataVaultModal';
import { readArchivedHistory } from '@/lib/history-fork';
import AuthModal from '@/components/AuthModal';
import WeeklyScheduleModal from '@/components/WeeklyScheduleModal';
import ReminderCenterModal from '@/components/ReminderCenterModal';
import DietPreferencePicker from '@/components/DietPreferencePicker';
import ThemePicker from '@/components/ThemePicker';
import CustomizeSheet from '@/components/CustomizeSheet';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Switch from '@/components/ui/Switch';
import FeedbackModal from '@/components/FeedbackModal';
import { ACCENT_PRESETS, deriveCustomAccent, normalizeHex, isCustomAccentUsable, resolveAccentVariant } from '@/lib/accent-themes';
import { resolveTodayLayout, sanitizeTodayLayout, DEFAULT_TODAY_LAYOUT } from '@/lib/today-layout';
import LanguagePicker from '@/components/ui/LanguagePicker';
import { useTranslation } from '@/lib/i18n';
import { dataLocationMessageKey, getDataLocationStatus, isPermanentAccount } from '@/lib/data-location';
import type { StringKey } from '@/lib/i18n/en';
import { exportFile } from '@/lib/export-file';

/** Settings FAQ — plain 1–2 sentence answers. The privacy answer is
 *  COMPUTED from the live auth state (Task 1.2, lib/data-location.ts)
 *  rather than a static string, and links to the full Privacy Policy
 *  page; nothing here is legal advice. */
const FAQ_ITEMS: { q: StringKey; a: StringKey; link?: { href: string; label: StringKey } }[] = [
  { q: 'settings.faqQ1', a: 'settings.faqA1' },
  { q: 'settings.faqQ2', a: 'settings.faqA2' },
  { q: 'settings.faqQ3', a: 'settings.faqA3' },
  { q: 'settings.faqQ4', a: 'settings.faqA4' },
  // The `a` here is the status-neutral fallback; the render overrides
  // it with the computed status line for the live auth state.
  { q: 'settings.faqQ5', a: 'settings.faqA5', link: { href: '/privacy', label: 'settings.privacyPolicy' } },
  { q: 'settings.faqQ6', a: 'settings.faqA6' },
  { q: 'settings.faqQ7', a: 'settings.faqA7' },
];

// Phase 4 (Task 4.1): the settings switch is the shared ui/Switch —
// the local SettingsToggle that lived here was deleted so there is
// exactly one switch implementation.

export interface SettingsViewProps {
  onBack?: () => void;
  onNavigate?: (tab: 'home' | 'workout' | 'progress' | 'meals' | 'prs' | 'profile' | 'settings') => void;
  isModal?: boolean;
}

/** Defect 2: plain-words label per sync-quarantine collection. */
const SYNC_COLLECTION_LABEL_KEYS: Record<SyncQuarantineCollection, StringKey> = {
  body_metrics: 'settings.syncCollectionBodyMetrics',
  workouts: 'settings.syncCollectionWorkouts',
  meals: 'settings.syncCollectionMeals',
  planned_workouts: 'settings.syncCollectionPlans',
  personal_records: 'settings.syncCollectionPrs',
  profiles: 'settings.syncCollectionProfile',
  coach_blocks: 'settings.syncCollectionCoachBlocks',
  user_state: 'settings.syncCollectionUserState',
};

/**
 * Phase 1.7 (§7): plain-words label per quarantine error CLASS. The
 * store keeps only the class (never the raw server message), so this
 * lookup is total: any unknown class falls back to the generic line.
 */
const SYNC_REASON_LABEL_KEYS: Record<string, StringKey> = {
  unique_violation: 'settings.syncReasonUnique',
  foreign_key_violation: 'settings.syncReasonValues',
  not_null_violation: 'settings.syncReasonValues',
  check_violation: 'settings.syncReasonValues',
  invalid_datetime: 'settings.syncReasonValues',
  datetime_overflow: 'settings.syncReasonValues',
  numeric_out_of_range: 'settings.syncReasonValues',
  invalid_text_representation: 'settings.syncReasonValues',
  permission_denied: 'settings.syncReasonPermission',
};

export default function SettingsView({ onBack, onNavigate, isModal = false }: SettingsViewProps) {
  const storeProfile = useStore((state) => state.profile);
  const profile = storeProfile ?? useStore.getState().profile;
  const setProfile = useStore((state) => state.setProfile);
  const theme = useStore((state) => state.theme);
  const setThemeMode = useStore((state) => state.setThemeMode);
  const resetThemeToSystem = useStore((state) => state.resetThemeToSystem);
  const themeMode = useStore((state) => state.themeMode);
  const importAllData = useStore((state) => state.importAllData);
  const uiPreferences = useStore((state) => state.uiPreferences);
  const setUiPreferences = useStore((state) => state.setUiPreferences);
  // UX redesign Stage 4 — this row drives the density-following workout
  // view (override null = Auto), not the legacy userMode key.
  const workoutMode = resolveWorkoutMode(uiPreferences.density, uiPreferences.workoutModeOverride);
  const plannedWorkouts = useStore((state) => state.plannedWorkouts);
  const toast = useToast();
  const { t, language } = useTranslation();
  const modeLabel = (m: string) =>
    t(
      m === 'intermediate'
        ? 'settings.modeIntermediate'
        : m === 'advanced'
        ? 'settings.modeAdvanced'
        : 'settings.modeBeginner'
    );

  const { goBack, canGoBack, registerBackHandler } = useAppNavigation();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Cloud Sync
  const {
    syncState,
    lastSyncedAt,
    syncNow,
    user,
    signOut,
    deleteAccount,
    quarantined,
  } = useSupabaseSync();
  // §2 (Phase 2.1): Settings describes the ONE sync state through
  // the shared selector — the same derivation as the banner and the
  // Today caption (B3: 'offline' no longer falls through to
  // 'Sync Idle' here while the banner says failed).
  const syncLabel = selectSyncLabel(syncState, !!user);
  const logout = useStore((state) => state.logout);
  const clearAllData = useStore((state) => state.clearAllData);
  const restoreArchivedHistory = useStore((state) => state.restoreArchivedHistory);

  const [isSyncing, setIsSyncing] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // FND-05: destructive actions consolidated in the Data & Account
  // section below (moved here from ProfileView and the Data Vault).
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showLogoutClearConfirm, setShowLogoutClearConfirm] = useState(false);
  const [isDataVaultOpen, setIsDataVaultOpen] = useState(false);
  // FND-06: the Start-fresh archive, when one exists — its restore row
  // lives in Data & Account beside the actions that can erase data.
  const [archivedSummary] = useState(() => readArchivedHistory());
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  // REL-11: parsed backup file awaiting overwrite confirmation.
  const [pendingFileRestore, setPendingFileRestore] = useState<{
    parsed: any;
    summary: BackupRestoreSummary;
  } | null>(null);
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [isReminderCenterOpen, setIsReminderCenterOpen] = useState(false);

  // UX discoverability: Settings is one long scrolling page. These
  // section chips jump straight to each section so the user never has
  // to scroll-hunt for a setting they already know they want.
  const accountSectionRef = useRef<HTMLDivElement>(null);
  const appearanceSectionRef = useRef<HTMLDivElement>(null);
  const trainingSectionRef = useRef<HTMLDivElement>(null);
  const dataSectionRef = useRef<HTMLDivElement>(null);
  const dataAccountSectionRef = useRef<HTMLDivElement>(null);
  const faqSectionRef = useRef<HTMLDivElement>(null);
  const scrollToSection = (ref: React.RefObject<HTMLDivElement | null>) => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // FND-05: deep-link landing — ProfileView's Data & Account row and
  // the onboarding summary button set this flag, then Settings opens
  // scrolled to the named section. The flag is consumed once, so a
  // plain ?tab=settings visit still lands at the top, unchanged.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let target: string | null = null;
    try {
      target = sessionStorage.getItem('ascend_settings_section');
      if (target) sessionStorage.removeItem('ascend_settings_section');
    } catch {}
    if (!target) return;
    const ref =
      target === 'data-account'
        ? dataAccountSectionRef
        : target === 'training'
          ? trainingSectionRef
          : null;
    ref?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  // ── UX redesign Stage 6 — accent + dashboard personalization ──────────
  // Accent selection is NOT a theme-mode pick: it never touches
  // themeMode. The page.tsx effect restyles the app from these keys.
  const isDarkMode = theme === 'dark';
  const accentSwatches = ACCENT_PRESETS.map((p) => ({
    id: p.id,
    name: t(
      p.id === 'vermilion'
        ? 'settings.accentVermilion'
        : p.id === 'cobalt'
          ? 'settings.accentCobalt'
          : p.id === 'forest'
            ? 'settings.accentForest'
            : p.id === 'plum'
              ? 'settings.accentPlum'
              : p.id === 'teal'
                ? 'settings.accentTeal'
                : 'settings.accentRose',
    ),
    swatch: isDarkMode ? p.dark.accent : p.light.accent,
  }));
  // Audit phase 4 (2026-11-06), Task 4.3 (P1-8): the custom-hex
  // field's placeholder shows the accent CURRENTLY in effect for this
  // mode (preset variant, or the corrected custom variant) — it used
  // to hard-code Vermilion's #E44427 beside every other preset.
  // Recomputed on every selection, so picking a preset updates it.
  const activeAccentHex = resolveAccentVariant(
    uiPreferences.accentTheme,
    uiPreferences.customAccentHex ?? null,
    isDarkMode ? 'dark' : 'light',
  ).accent;
  const [draftHex, setDraftHex] = useState(() =>
    uiPreferences.accentTheme === 'custom' ? (uiPreferences.customAccentHex ?? '') : '',
  );
  const normalizedDraft = normalizeHex(draftHex);
  // A custom accent must stand out from the page background in BOTH modes.
  // Derivation corrects both directions (light variant darkened, dark
  // variant brightened, each until ≥3:1), so a pale hex now applies with
  // the adjusted note instead of blocking; the gate checks the derived
  // light variant and still blocks if correction somehow failed, so an
  // invisible accent/focus ring can never ship (preview null).
  const tooCloseToBackground =
    normalizedDraft !== null && !isCustomAccentUsable(normalizedDraft);
  const customError =
    draftHex.trim() !== '' && !normalizedDraft
      ? t('settings.customAccentInvalid')
      : tooCloseToBackground
        ? t('settings.customAccentTooClose')
        : null;
  const customDerived =
    normalizedDraft !== null
      ? deriveCustomAccent(normalizedDraft, isDarkMode ? 'dark' : 'light')
      : null;
  const customPreview = customError ? null : (customDerived?.variant ?? null);
  const customPreviewNote = customDerived?.correctedNote
    ? t('settings.customAccentAdjusted', { shade: customDerived.variant.text, entered: normalizedDraft ?? '' })
    : null;
  const handleSelectPreset = (id: string) => {
    setUiPreferences({
      accentTheme: id as 'vermilion' | 'cobalt' | 'forest' | 'plum' | 'teal' | 'rose',
    });
    // Final-cert J5.2: the custom-hex draft is local state initialized
    // once — reverting to a preset left the OLD custom hex sitting in
    // the custom field for the rest of the session. The field mirrors
    // the active theme: a preset means no custom hex is in use.
    setDraftHex('');
  };
  const handleApplyCustom = () => {
    if (!normalizedDraft) return;
    setUiPreferences({ accentTheme: 'custom', customAccentHex: normalizedDraft });
  };
  const handleCancelCustom = () => {
    setDraftHex(uiPreferences.accentTheme === 'custom' ? (uiPreferences.customAccentHex ?? '') : '');
  };
  const handleResetTheme = () => {
    // S6 (audit): a no-op reset used to toast anyway. Only announce
    // when something actually changed.
    if (uiPreferences.accentTheme === 'vermilion' && uiPreferences.customAccentHex == null) return;
    setUiPreferences({ accentTheme: 'vermilion', customAccentHex: null });
    setDraftHex(''); // J5.2: same stale-draft sync as preset selection
    toast.info(t('settings.themeResetMsg'));
  };

  // ── UX redesign Stage 6 — the same Customize Today sheet as Today ──────
  // Sheet labels must match the visible Today section titles exactly.
  const sheetSectionTitles: Record<string, string> = {
    'nutrition-strip': t('home.nutrition'),
    coach: t('home.coachSection'),
    'habit-matrix': t('homeMatrix.title'),
    'quick-actions': t('home.quickActions'),
    hydration: t('home.hydration'),
    readiness: t('home.readiness'),
    level: t('home.level'),
    challenge: t('home.monthlyChallenge'),
    'weekly-review-detail': t('weeklyReview.cardTitle'),
    quote: t('home.quote'),
  };
  const resolvedTodayForSheet = useMemo(
    () => resolveTodayLayout(uiPreferences.todayLayout, uiPreferences.density),
    [uiPreferences.todayLayout, uiPreferences.density],
  );
  const rawTodayLayoutForSheet = useMemo(
    () => sanitizeTodayLayout(uiPreferences.todayLayout),
    [uiPreferences.todayLayout],
  );
  const [isCustomizeOpen, setIsCustomizeOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);
  const handleToggleSection = (id: string, next: boolean) => {
    setUiPreferences({
      todayLayout: { ...rawTodayLayoutForSheet, visible: { ...rawTodayLayoutForSheet.visible, [id]: next } },
    });
  };
  const handleMoveSection = (id: string, dir: -1 | 1) => {
    // FE-01 (audit-3): move in RESOLVED order (what this sheet
    // displays), not raw stored order — the same fix HomePage's
    // handler already carries. For a never-reordered layout the
    // resolved order is the density default, which differs from the
    // stored canonical order; swapping neighbours in the raw order
    // first "un-pristined" the layout, jumping the whole Today list
    // to canonical order on the user's first ▲ tap.
    const order: string[] = resolvedTodayForSheet.map((s) => s.id);
    const idx = order.indexOf(id);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= order.length) return;
    [order[idx], order[next]] = [order[next], order[idx]];
    setUiPreferences({ todayLayout: { ...rawTodayLayoutForSheet, order } });
  };
  // Audit phase 5, task 5.1(k): drag reorder — same one-write contract
  // as HomePage's handler.
  const handleReorderSections = (orderedIds: string[]) => {
    setUiPreferences({ todayLayout: { ...rawTodayLayoutForSheet, order: [...orderedIds] } });
  };
  const handleRestoreLayout = () => {
    setUiPreferences({ todayLayout: { ...DEFAULT_TODAY_LAYOUT, order: [...DEFAULT_TODAY_LAYOUT.order] } });
    toast.success(t('customize.layoutRestored'));
  };


  const [telemetryConsent, setTelemetryConsentState] = useState<TelemetryConsent>('unasked');

  useEffect(() => {
    setTelemetryConsentState(getTelemetryConsent());
    const handler = () => setTelemetryConsentState(getTelemetryConsent());
    window.addEventListener(TELEMETRY_CONSENT_EVENT, handler);
    return () => window.removeEventListener(TELEMETRY_CONSENT_EVENT, handler);
  }, []);

  // Back button handling
  const handleBack = useCallback(() => {
    if (onBack) {
      onBack();
    } else if (canGoBack) {
      goBack();
    } else if (onNavigate) {
      onNavigate('profile');
    }
  }, [onBack, canGoBack, goBack, onNavigate]);

  // Register a system-back handler only in modal mode (onBack provided), where
  // it safely closes the modal. In full-page mode the navigation stack already
  // handles back; registering handleBack here would recurse
  // (handleBack -> goBack -> runBackHandlers -> handleBack ...).
  useEffect(() => {
    if (!onBack) return;
    return registerBackHandler(() => {
      handleBack();
      return true;
    }, 50);
  }, [registerBackHandler, handleBack, onBack]);

  // Close the schedule modal on system back while it is open.
  useEffect(() => {
    if (isScheduleModalOpen) {
      return registerBackHandler(() => {
        setIsScheduleModalOpen(false);
        return true;
      }, 100);
    }
  }, [isScheduleModalOpen, registerBackHandler]);

  // Sync action
  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      await syncNow();
      toast.success(t('settings.syncDoneMsg'), t('settings.syncDoneTitle'));
    } catch {
      toast.error(t('settings.syncErrorMsg'), t('settings.syncErrorTitle'));
    } finally {
      setIsSyncing(false);
    }
  };

  // Export JSON Backup. Native uses the share sheet via exportFile
  // (blob downloads silently no-op in the Android WebView — AND-8);
  // success toast only on real success.
  const handleExportBackup = async () => {
    try {
      // FUNC-26: export live state at click time, never the
      // persisted blob (stale when persist fails/is suppressed);
      // null = empty/failed backup — error, no success record.
      const jsonStr = exportFullBackupJSON(
        useStore.getState() as unknown as Record<string, any>
      );
      if (!jsonStr) {
        toast.error(t('settings.exportErrorMsg'), t('settings.exportErrorTitle'));
        return;
      }
      const dateStr = getLocalTodayStr(); // DI-10: local date, not UTC
      const res = await exportFile({
        filename: `ascend_backup_${dateStr}.json`,
        data: jsonStr,
        mimeType: 'application/json',
      });
      if (!res.ok) {
        if (!res.cancelled) {
          toast.error(t('settings.exportErrorMsg'), t('settings.exportErrorTitle'));
        }
        return;
      }
      recordBackupExported(); // Task 2.4: last-backup tracking
      toast.success(t('settings.backupSavedMsg'), t('settings.backupSavedTitle'));
      if (backupExceedsImportCap(jsonStr)) {
        toast.info(t('vault.exportTooLargeMsg'), t('vault.exportTooLargeTitle'));
      }
    } catch {
      toast.error(t('settings.exportErrorMsg'), t('settings.exportErrorTitle'));
    }
  };

  // Export CSV (workouts + meals + body metrics in one file, same
  // exportFile path as the JSON backup).
  const handleExportCsv = async () => {
    try {
      const state = useStore.getState();
      const csv = buildCombinedCsvExport({
        workouts: state.workouts || [],
        meals: state.meals || [],
        bodyMetrics: state.bodyMetrics || [],
      });
      const dateStr = getLocalTodayStr(); // DI-10: local date, not UTC
      const res = await exportFile({
        filename: `ascend_export_${dateStr}.csv`,
        data: csv,
        mimeType: 'text/csv',
      });
      if (!res.ok) {
        if (!res.cancelled) {
          toast.error(t('settings.csvErrorMsg'), t('settings.exportErrorTitle'));
        }
        return;
      }
      toast.success(t('settings.csvExportedMsg'), t('settings.csvExportedTitle'));
    } catch {
      toast.error(t('settings.csvErrorMsg'), t('settings.exportErrorTitle'));
    }
  };

  // Restore JSON Backup
  const handleRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // F12 (audit): pre-read cap — the backup parser only caps at 50 MB
    // AFTER the read, so an uncapped file was fully buffered first.
    // Reuses the vault's existing too-large copy (no new strings).
    if (file.size > MAX_BACKUP_IMPORT_BYTES) {
      toast.error(t('vault.tooLargeMsg'), t('vault.tooLargeTitle'));
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        const parsed = JSON.parse(content);
        // REL-11: confirm the overwrite before replacing anything.
        setPendingFileRestore({ parsed, summary: summarizeBackupForRestore(parsed) });
      } catch {
        toast.error(t('settings.parseFailedMsg'), t('settings.parseFailedTitle'));
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.readAsText(file);
  };

  // REL-11: the confirmed file restore (overwrite dialog accepted).
  const handleConfirmFileRestore = async () => {
    if (!pendingFileRestore) return;
    const { parsed } = pendingFileRestore;
    setPendingFileRestore(null);
    try {
      // FUNC-74: follower-tab restore must take over first.
      if (!(await ensureImportWillPersist())) {
        toast.error(t('vault.importNotSavedMsg'), t('vault.importNotSavedTitle'));
        return;
      }
      const success = importAllData(parsed);
      // Re-audit DI-R4: single-path restore. Store fields go ONLY
      // through importAllData above (validated, archive-first, and
      // R1-stamped so sync's newest-wins keeps the restore). The old
      // second call rewrote the ascend_store blob from the raw
      // payload, silently discarding those stamps — on the next
      // reload the unstamped blob won and sync could undo restored
      // rows. The two payload parts that live outside the store
      // (custom barcodes, progress photos) go to their own keys via
      // the shared helper, mirroring restoreArchivedHistory. That
      // write is the authoritative photos-persist check here.
      if (success && !restoreBackupSideData(parsed)) {
        toast.error(t('vault.sideRestoreMsg'), t('vault.sideRestoreTitle'));
        return;
      }
      if (success) {
        // Gauntlet DI-07: report any dates the import had to fix.
        const fixedDates = getLastImportNormalizedCount();
        const skippedRows = getLastImportSkippedCount();
        toast.success(
          t('settings.restoredMsg') +
            (fixedDates > 0 ? ` ${t('vault.datesFixed', { count: fixedDates })}` : '') +
            (skippedRows > 0 ? ` ${t('vault.rowsSkipped', { count: skippedRows })}` : ''),
          t('settings.restoredTitle'),
        );
      } else {
        toast.error(t('settings.invalidBackupMsg'), t('settings.restoreFailedTitle'));
      }
    } catch {
      toast.error(t('settings.parseFailedMsg'), t('settings.parseFailedTitle'));
    }
  };

  // FND-05: Log Out, moved here from ProfileView — same behavior
  // (sign out, keep local data, go home) and same scope copy.
  const handleConfirmLogout = async () => {
    setShowLogoutConfirm(false);
    try {
      await signOut();
    } catch (err) {
      console.warn('Sign out warning:', err);
    }
    logout({ clearLocalData: false });
    toast.info(t('profile.loggedOutMsg'), t('profile.loggedOutTitle'));
    if (onNavigate) onNavigate('home');
  };

  // P2-1: the old logout kept ALL local data with no way to clear it
  // short of full account deletion — on a shared device that is a
  // privacy hole. This variant signs out AND wipes the device:
  // clearAllData (full state + purgeLocalAppData, which removes every
  // ascend_* local key except config/theme/logged-out flag, including
  // the new guide/prompt flags) then logout for the session flag.
  // Cloud data is untouched — the account stays intact.
  const handleConfirmLogoutClear = async () => {
    // B1 (audit, F19 extension): logout+wipe in a follower tab would
    // purge the shared disk copy while the leader's data survives in
    // memory. Take over first; on failure keep the confirm open.
    const willPersist = await ensureDeleteWillPersist();
    if (!willPersist) {
      toast.error(t('toast.deleteNotSaved'), t('toast.titleDeleteNotSaved'));
      return;
    }
    setShowLogoutClearConfirm(false);
    try {
      await signOut();
    } catch (err) {
      console.warn('Sign out warning:', err);
    }
    clearAllData();
    logout({ clearLocalData: false });
    toast.info(t('profile.loggedOutMsg'), t('profile.loggedOutTitle'));
    if (onNavigate) onNavigate('home');
  };

  // FND-06: restoring the archive REPLACES current history — the row
  // and the confirmation both say so before anything is overwritten.
  const handleConfirmRestoreArchived = () => {
    setShowRestoreConfirm(false);
    const ok = restoreArchivedHistory();
    if (ok && getLastImportPhotosPersistFailed()) {
      // REL-11: main data restored, photos/barcodes did not persist.
      toast.error(t('vault.sideRestoreMsg'), t('vault.sideRestoreTitle'));
    } else if (ok) {
      toast.success(t('settings.restoredMsg'), t('settings.restoredTitle'));
    } else {
      toast.error(t('settings.invalidBackupMsg'), t('settings.restoreFailedTitle'));
    }
  };

  // Delete account confirmation
  const handleExecuteDeleteAccount = async () => {
    setIsDeleting(true);
    try {
      const result = await deleteAccount();
      if (result.success) {
        setShowDeleteConfirm(false);
        toast.success(t('settings.accountDeletedMsg'), t('settings.accountDeletedTitle'));
        if (onNavigate) onNavigate('home');
      } else {
        toast.info(result.error || t('settings.localPurgedMsg'), t('settings.dataPurgedTitle'));
        setShowDeleteConfirm(false);
      }
    } catch (err: any) {
      toast.error(localizedUserMessage(t, language, err, 'generic'));
    } finally {
      setIsDeleting(false);
    }
  };

  // AND-11: .page owns safe-area padding (see ProfileView).
  return (
    <div className="page animate-fade-in space-y-5 page-bottom-safe max-w-md mx-auto px-5">

      {/* ── Top Header ────────────────────────────────────────────────────── */}
      <header className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-2">
          {/* Audit phase 5, task 5.1(a): chevron only in modal mode
              (onBack supplied); Settings as a tab root has no screen
              above it. */}
          {onBack && (
            <button
              type="button"
              onClick={handleBack}
              className="p-2 min-h-[44px] min-w-[44px] -ml-1 rounded-xl text-text-muted hover:text-text-primary hover:bg-bg-card border border-border/50 hover:border-accent/40 transition-colors flex items-center justify-center shrink-0 cursor-pointer"
              aria-label={t('common.back')}
            >
              <ChevronLeft className="w-5 h-5 text-accent" />
            </button>
          )}
          <h1 className="text-2xl sm:text-3xl font-bold font-sans text-text-primary tracking-tight">
            {t('settings.title')}
          </h1>
        </div>
      </header>

      {/* ── Section chips: jump links for the long page (sticky, below the You bar) ──
          Live-fix L9: on desktop the row now wraps instead of clipping
          buttons off the right edge; on mobile it still scrolls, with a
          fade mask so the cut-off end reads as scrollable, not broken. */}
      <div
        // AND-11: stick below the (inset-grown) You-tab header.
        style={{ top: 'calc(3.5rem + env(safe-area-inset-top, 0px))' }}
        className="sticky top-14 z-20 bg-bg-primary/95 backdrop-blur py-2 -mx-1 px-1 flex gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible max-sm:[mask-image:linear-gradient(to_right,black_88%,transparent)]"
      >
        {(
          [
            { labelKey: 'settings.accountSecurity', ref: accountSectionRef },
            { labelKey: 'settings.appearancePersonalization', ref: appearanceSectionRef },
            { labelKey: 'settings.trainingPreferences', ref: trainingSectionRef },
            { labelKey: 'settings.dataPrivacyLegal', ref: dataSectionRef },
            { labelKey: 'settings.dataAccount', ref: dataAccountSectionRef },
            { labelKey: 'settings.faqTitle', ref: faqSectionRef },
          ] as const
        ).map((chip) => (
          <button
            key={chip.labelKey}
            type="button"
            onClick={() => scrollToSection(chip.ref)}
            className="shrink-0 px-3 py-1.5 min-h-[44px] inline-flex items-center rounded-full bg-bg-secondary border border-border text-2xs font-bold text-text-secondary hover:text-accent-text hover:border-accent/40 transition-colors cursor-pointer"
          >
            {t(chip.labelKey)}
          </button>
        ))}
      </div>

      {/* ── SECTION 1: ACCOUNT & SECURITY ─────────────────────────────────────── */}
      <div ref={accountSectionRef} className="space-y-2 scroll-mt-28">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.accountSecurity')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.accountHint')}</p>
        <div className="card p-4 sm:p-5 bg-bg-card border border-border rounded-2xl shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <span className="text-sm font-bold text-text-primary font-sans block">
                {user?.email || profile?.name || t('common.guestAthlete')}
              </span>
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    syncLabel.tone === 'ok'
                      ? 'bg-sage'
                      : syncLabel.tone === 'busy'
                      ? 'bg-amber-400'
                      : syncLabel.tone === 'error'
                      ? 'bg-red-500'
                      : 'bg-text-muted'
                  }`}
                />
                <span className="text-2xs font-mono text-text-muted">
                  {user ? t(syncLabel.key) : t('settings.localOnly')}
                  {/* FUNC-84: ISO stamp rendered with its date. */}
                  {user && lastSyncedAt && !Number.isNaN(Date.parse(lastSyncedAt)) && (
                    <> · {t('settings.lastSyncedAt', {
                      when: formatDateTime(Date.parse(lastSyncedAt)),
                    })}</>
                  )}
                </span>
              </div>
            </div>

            {user ? (
              <button
                type="button"
                onClick={handleManualSync}
                disabled={isSyncing}
                className="p-2.5 rounded-xl bg-bg-secondary hover:bg-bg-tertiary border border-border text-text-secondary hover:text-accent-text transition-colors cursor-pointer flex items-center gap-1.5 text-xs font-semibold"
                title={t('settings.syncNow')}
              >
                <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin text-accent' : ''}`} />
                <span>{t('settings.sync')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsAuthModalOpen(true)}
                className="py-1.5 px-3 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim text-accent-on text-xs font-bold transition-all shadow-xs min-h-[44px] cursor-pointer"
              >
                {t('settings.signIn')}
              </button>
            )}
          </div>
        </div>
        {/* Defect 2: rows the server permanently rejected sit in sync
            quarantine (everything else still backs up). Plain words:
            what kind of item + the server's reason. Editing the item
            retries it automatically. */}
        {user && quarantined.length > 0 && (
          <div className="rounded-xl border border-border bg-bg-secondary p-3 space-y-1">
            <p className="text-xs font-semibold text-text-primary">{t('settings.syncQuarantineTitle')}</p>
            {quarantined.map((q) => (
              <p key={`${q.collection}:${q.rowId}`} className="text-xs text-text-muted">
                {t('settings.syncQuarantineItem', {
                  collection: t(SYNC_COLLECTION_LABEL_KEYS[q.collection] ?? 'settings.syncCollectionPrs'),
                  reason: t(SYNC_REASON_LABEL_KEYS[q.errorClass] ?? 'settings.syncReasonUnknown'),
                })}
              </p>
            ))}
          </div>
        )}
        {/* Sign-in methods card (Task 1.3): the offered methods are
            Google and email & password ONLY — no Apple sign-in and
            no email-link/magic-link flow exist in this app, and the
            settings.supportedMethods copy must never claim otherwise.
            App Store Review Guideline 4.8 note: third-party login
            services on iOS must be paired with an equivalent-privacy
            option (e.g. Sign in with Apple). ASCEND ships Android /
            web only today; if an iOS build ever ships with Google
            sign-in, add Sign in with Apple AND update the copy in
            the same change. */}
        <div className="card p-4 sm:p-5 bg-bg-card border border-border rounded-2xl shadow-xs space-y-3">
          <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.accountMethods')}</span>
          {user ? (
            <p className="text-xs text-text-primary">
              {t('settings.signedInWith', {
                method: user.isAnonymous
                  ? t('settings.methodGuest')
                  : user.provider === 'apple'
                    ? t('settings.methodApple')
                    : user.provider === 'google'
                      ? t('settings.methodGoogle')
                      : t('settings.methodEmailPassword'),
              })}
            </p>
          ) : (
            <p className="text-xs text-text-primary">{t('settings.guestMethodNote')}</p>
          )}
          <p className="text-xs text-text-muted leading-relaxed">{t('settings.supportedMethods')}</p>
          {!user && (
            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="py-1.5 px-3 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim text-accent-on text-xs font-bold transition-all shadow-xs min-h-[44px] cursor-pointer"
            >
              {t('settings.signIn')}
            </button>
          )}
        </div>
      </div>

      {/* ── SECTION 2: APPEARANCE & PERSONALIZATION ───────────────────────────── */}
      <div ref={appearanceSectionRef} className="space-y-2 scroll-mt-28">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.appearancePersonalization')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.appearanceHint')}</p>
        <div className="card p-4 sm:p-5 bg-bg-card border border-border rounded-2xl shadow-xs space-y-4">
          {/* Appearance / Theme */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.appearance')}</span>
              <span className="text-2xs font-mono text-text-muted capitalize">
                {themeMode !== 'system' ? (themeMode === 'dark' ? t('settings.themeDark') : t('settings.themeLight')) : t('settings.systemDefault')}
              </span>
            </div>
            {/* P4-I4S: auto-fit rem-floor grid like P3-I4 — 3 cols
                normally, collapses instead of crushing at large text */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-1.5 p-1 rounded-xl bg-bg-secondary border border-border [&>*]:min-w-0">
              <button
                type="button"
                onClick={() => setThemeMode('light')}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 min-h-[44px] cursor-pointer ${
                  themeMode === 'light'
                    ? 'bg-bg-card text-text-primary shadow-xs border border-border'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                <span>{t('settings.themeChalk')}</span>
              </button>
              <button
                type="button"
                onClick={() => setThemeMode('dark')}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 min-h-[44px] cursor-pointer ${
                  themeMode === 'dark'
                    ? 'bg-bg-card text-text-primary shadow-xs border border-border'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>{t('settings.themeGraphite')}</span>
              </button>
              <button
                type="button"
                onClick={() => resetThemeToSystem()}
                className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1 min-h-[44px] cursor-pointer ${
                  themeMode === 'system'
                    ? 'bg-bg-card text-text-primary shadow-xs border border-border'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                <Laptop className="w-3.5 h-3.5" />
                <span>{t('settings.themeSystem')}</span>
              </button>
            </div>
          </div>

          {/* Text size (SIM-P1-08): 10px labels are unreadable for
              older eyes; root scaling covers all rem-based text. */}
          <div className="space-y-2 pt-3 border-t border-border/60">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.textSize')}</span>
              <span className="text-2xs font-mono text-text-muted">
                {uiPreferences.textScale === 'large'
                  ? t('settings.textLarge')
                  : uiPreferences.textScale === 'xlarge'
                  ? t('settings.textXLarge')
                  : t('settings.textNormal')}
              </span>
            </div>
            <p className="text-xs text-text-muted leading-relaxed">
              {t('settings.textSizeHint')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: t('settings.textNormal'), value: 'normal' as const },
                { label: t('settings.textLarge'), value: 'large' as const },
                { label: t('settings.textXLarge'), value: 'xlarge' as const },
              ].map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setUiPreferences({ textScale: opt.value })}
                  className={`px-3 py-2 min-h-[44px] rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    uiPreferences.textScale === opt.value
                      ? 'bg-accent text-accent-on border-accent'
                      : 'bg-bg-secondary text-text-secondary border-border hover:text-text-primary'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="card p-4 sm:p-5 bg-bg-card border border-border rounded-2xl shadow-xs space-y-4">
          {/* Accent theme — six presets + custom hex (personalization-spec §1) */}
          <div className="space-y-2">
            <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.accentTheme')}</span>
            <ThemePicker
              swatches={accentSwatches}
              selectedId={uiPreferences.accentTheme}
              activeHex={activeAccentHex}
              customHex={draftHex}
              customError={customError}
              preview={customPreview}
              previewNote={customPreviewNote}
              onSelectPreset={handleSelectPreset}
              onCustomHexChange={setDraftHex}
              onApplyCustom={handleApplyCustom}
              onCancelCustom={handleCancelCustom}
              onReset={handleResetTheme}
            />
          </div>

          {/* Information density — one key for the whole app */}
          <div className="space-y-2 pt-3 border-t border-border/60">
            <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.density')}</span>
            <p className="text-xs text-text-muted leading-relaxed">{t('settings.densityHint')}</p>
            <SegmentedControl
              ariaLabel={t('settings.density')}
              value={uiPreferences.density}
              options={[
                { value: 'simple', label: t('settings.densitySimple') },
                { value: 'detailed', label: t('settings.densityDetailed') },
              ]}
              onChange={(v) => setUiPreferences({ density: v })}
            />
          </div>

          {/* Dashboard cards — the same Customize Today sheet as Today */}
          <div className="pt-3 border-t border-border/60">
            <button
              type="button"
              onClick={() => setIsCustomizeOpen(true)}
              className="w-full flex items-center justify-between cursor-pointer text-left"
            >
              <div>
                <p className="text-xs font-bold text-text-primary">{t('customize.today')}</p>
                <p className="text-xs text-text-muted">{t('settings.customizeTodayHint')}</p>
              </div>
              <ChevronRight className="w-4 h-4 text-text-muted" />
            </button>
          </div>

        </div>
      </div>

      {/* ── SECTION 3: TRAINING PREFERENCES ───────────────────────────────────── */}
      <div ref={trainingSectionRef} className="space-y-2 scroll-mt-28">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.trainingPreferences')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.trainingHint')}</p>
        <div className="card p-4 sm:p-5 bg-bg-card border border-border rounded-2xl shadow-xs space-y-4">
          {/* Weekly workout target */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.weeklyWorkoutTarget')}</span>
              <span className="text-2xs font-mono text-text-muted">
                {uiPreferences.weeklyTargetDays === null
                  ? t('settings.targetAuto')
                  : uiPreferences.weeklyTargetDays === 0
                  ? t('settings.targetOff')
                  : t('settings.targetDays', { days: uiPreferences.weeklyTargetDays })}
              </span>
            </div>
            <p className="text-xs text-text-muted leading-relaxed">
              {t('settings.weeklyTargetHint')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: t('settings.auto'), value: null as number | null },
                { label: t('settings.off'), value: 0 as number | null },
                { label: '2', value: 2 as number | null },
                { label: '3', value: 3 as number | null },
                { label: '4', value: 4 as number | null },
                { label: '5', value: 5 as number | null },
                { label: '6', value: 6 as number | null },
              ].map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setUiPreferences({ weeklyTargetDays: opt.value })}
                  className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all min-h-[44px] cursor-pointer border ${
                    uiPreferences.weeklyTargetDays === opt.value
                      ? 'bg-accent text-accent-on border-accent'
                      : 'bg-bg-secondary text-text-muted border-border hover:text-text-primary'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Weekly schedule editor */}
          <div className="pt-3 border-t border-border/60">
            <button
              type="button"
              onClick={() => setIsScheduleModalOpen(true)}
              className="w-full flex items-center justify-between cursor-pointer text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                  <Calendar className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-text-primary">{t('settings.weeklySchedule')}</p>
                  <p className="text-xs text-text-muted">{t('settings.weeklyScheduleHint')}</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-text-muted" />
            </button>
          </div>

          {/* Unit Preference */}
          <div className="space-y-2 pt-2 border-t border-border/60">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.units')}</span>
              <span className="text-2xs font-mono text-text-muted uppercase">{profile?.unit === 'kg' ? t('settings.unitKg') : profile?.unit === 'lbs' ? t('settings.unitLbs') : (profile?.unit || 'kg')}</span>
            </div>
            {/* Phase 4 (Task 4.1): Unit System renders through the one
                SegmentedControl; the per-choice toast is preserved in
                onChange. */}
            <SegmentedControl
              ariaLabel={t('settings.units')}
              value={profile?.unit === 'lbs' ? 'lbs' : 'kg'}
              options={[
                { value: 'lbs', label: t('settings.unitsImperial') },
                { value: 'kg', label: t('settings.unitsMetric') },
              ]}
              onChange={(v) => {
                if (v === 'lbs') {
                  if (profile) setProfile({ ...profile, unit: 'lbs' });
                  toast.info(t('settings.unitsImperialMsg'), t('settings.unitsUpdatedTitle'));
                } else {
                  if (profile) setProfile({ ...profile, unit: 'kg' });
                  toast.info(t('settings.unitsMetricMsg'), t('settings.unitsUpdatedTitle'));
                }
              }}
            />
          </div>

          {/* Language */}
          <div className="space-y-2 pt-1">
            <div>
              <span className="text-xs font-bold text-text-primary block">{t('settings.language')}</span>
              <span className="text-xs text-text-muted block mt-0.5">
                {t('settings.languageHint')}
              </span>
            </div>
            <LanguagePicker />
          </div>

          {/* Diet Preference — shared picker, also surfaced on Fuel */}
          <div className="pt-1">
            <DietPreferencePicker />
          </div>

          {/* Workout view mode — NOT the athlete's experience level
              (live-fix L3: this row used to be labeled "Athlete
              Experience"). Open-items J5.1: the view is its own
              persisted preference, DECOUPLED from Today density —
              the old Auto option is gone; a legacy Auto materialized
              to the then-current mode at upgrade (sanitize), so the
              control now always shows a concrete value. */}
          <div className="space-y-2 pt-2 border-t border-border/60">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-text-secondary font-sans">{t('workout.viewMode')}</span>
              <span className="text-2xs font-mono text-text-muted capitalize">{modeLabel(workoutMode)}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-bg-secondary border border-border">
              {(['beginner', 'advanced'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setUiPreferences({ workoutModeOverride: m });
                    // Toast names the control it came from (workout view),
                    // not "experience mode" — same L3 mislabel, same fix.
                    toast.info(`${t('workout.viewMode')}: ${modeLabel(m)}`, t('settings.modeUpdatedTitle'));
                  }}
                  className={`py-1.5 min-h-[44px] rounded-lg text-xs font-bold capitalize transition-all cursor-pointer ${
                    workoutMode === m
                      ? 'bg-bg-card text-text-primary shadow-xs border border-border'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  {modeLabel(m)}
                </button>
              ))}
            </div>
            <p className="text-xs text-text-muted">
              {t('workout.viewIndependentHint')}
            </p>
          </div>

          {/* Notifications — the single home for reminder settings.
              The Today bell stays as a shortcut; this row is where a
              user hunting "notification settings" actually looks. */}
          <div className="pt-3 border-t border-border/60">
            <button
              type="button"
              onClick={() => setIsReminderCenterOpen(true)}
              className="w-full flex items-center justify-between cursor-pointer text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                  <Bell className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-text-primary">{t('home.notificationSettings')}</p>
                  <p className="text-xs text-text-muted">{t('home.notifications')}</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-text-muted" />
            </button>
          </div>

          {/* Gamification toggle */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/60">
            <div>
              <p className="text-xs font-bold text-text-primary">{t('settings.gamification')}</p>
              <p className="text-xs text-text-muted leading-relaxed">{t('settings.gamificationHint')}</p>
            </div>
            <Switch
              ariaLabel={t('settings.toggleGamification')}
              checked={uiPreferences.gamificationEnabled}
              onChange={() => (() => setUiPreferences({ gamificationEnabled: !uiPreferences.gamificationEnabled }))()}
            />
          </div>

          {/* Coach toggle */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/60">
            <div>
              <p className="text-xs font-bold text-text-primary">{t('settings.coach')}</p>
              <p className="text-xs text-text-muted leading-relaxed">{t('settings.coachHint')}</p>
            </div>
            <Switch
              ariaLabel={t('settings.toggleCoach')}
              checked={uiPreferences.coachEnabled}
              onChange={() => (() => setUiPreferences({ coachEnabled: !uiPreferences.coachEnabled }))()}
            />
          </div>

          {/* Habit matrix toggle */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/60">
            <div>
              <p className="text-xs font-bold text-text-primary">{t('settings.habitMatrix')}</p>
              <p className="text-xs text-text-muted leading-relaxed">{t('settings.habitMatrixHint')}</p>
            </div>
            <Switch
              ariaLabel={t('settings.toggleHabitMatrix')}
              checked={uiPreferences.showHabitMatrix}
              onChange={() => (() => setUiPreferences({ showHabitMatrix: !uiPreferences.showHabitMatrix }))()}
            />
          </div>

          {/* Default matrix view — what the homepage matrix opens as.
              The widget's own Weekly/Monthly toggle is session-local
              and does not change this default. */}
          <div className="space-y-2 pt-3 border-t border-border/60">
            <span className="text-xs font-semibold text-text-secondary font-sans">{t('settings.defaultMatrixView')}</span>
            <p className="text-xs text-text-muted leading-relaxed">{t('settings.defaultMatrixViewHint')}</p>
            <SegmentedControl
              ariaLabel={t('settings.defaultMatrixView')}
              value={uiPreferences.defaultMatrixView ?? 'weekly'}
              options={[
                { value: 'weekly', label: t('homeMatrix.weekly') },
                { value: 'monthly', label: t('homeMatrix.monthly') },
              ]}
              onChange={(v) => setUiPreferences({ defaultMatrixView: v as 'weekly' | 'monthly' })}
            />
          </div>

          {/* Muscle volume toggle (Progress) */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/60">
            <div>
              <p className="text-xs font-bold text-text-primary">{t('progress.muscleVolume')}</p>
              <p className="text-xs text-text-muted leading-relaxed">{t('settings.muscleVolumeHint')}</p>
            </div>
            <Switch
              ariaLabel={t('settings.toggleMuscleVolume')}
              checked={uiPreferences.showMuscleVolume !== false}
              onChange={() => (() => setUiPreferences({ showMuscleVolume: uiPreferences.showMuscleVolume === false }))()}
            />
          </div>

        </div>
      </div>

      {/* ── SECTION 4: DATA & PRIVACY ────────────────────────────────────────── */}
      <div ref={dataSectionRef} className="space-y-2 scroll-mt-20">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.dataPrivacyLegal')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.backupLegalHint')}</p>
        <div className="card p-2 sm:p-3 bg-bg-card border border-border rounded-2xl shadow-xs divide-y divide-border/60">
          {/* Export JSON */}
          <button
            type="button"
            onClick={handleExportBackup}
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <Download className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.exportJson')}</p>
                <p className="text-xs text-text-muted">{t('settings.exportJsonHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>

          {/* Export CSV */}
          <button
            type="button"
            onClick={handleExportCsv}
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <FileText className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.exportCsv')}</p>
                <p className="text-xs text-text-muted">{t('settings.exportCsvHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>

          {/* Import JSON */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
            aria-label={t('settings.importAria')}
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <Upload className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.importBackup')}</p>
                <p className="text-xs text-text-muted">{t('settings.importBackupHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleRestoreFile}
            className="hidden"
            aria-label={t('settings.importBackup')}
            aria-hidden="true"
            tabIndex={-1}
          />

          {/* Privacy Policy */}
          <a
            href={legalPageHref('/privacy', API_BASE_URL)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <Shield className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.privacyPolicy')}</p>
                <p className="text-xs text-text-muted">{t('settings.privacyPolicyHint')}</p>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-text-muted" />
          </a>

          {/* Terms of Service */}
          <a
            href={legalPageHref('/terms', API_BASE_URL)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <FileText className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.terms')}</p>
                <p className="text-xs text-text-muted">{t('settings.termsHint')}</p>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-text-muted" />
          </a>

          {/* Health & Safety Disclaimer */}
          <a
            href={legalPageHref('/disclaimer', API_BASE_URL)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 flex items-center justify-center text-amber-800 dark:text-amber-400">
                <AlertCircle className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.disclaimer')}</p>
                <p className="text-xs text-text-muted">{t('settings.disclaimerHint')}</p>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-text-muted" />
          </a>

          {/* Account & Data Deletion portal (web-accessible, Play requirement) */}
          <a
            href={legalPageHref('/delete-account', API_BASE_URL)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('settings.deleteDataWeb')}</p>
                <p className="text-xs text-text-muted">{t('settings.deleteDataWebHint')}</p>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-text-muted" />
          </a>

          {/* The full medical note lives on the Disclaimer page linked
              above — the wall of text here is gone, the meaning stays. */}

          {/* Anonymous Telemetry */}
          <div className="w-full p-3 flex items-center justify-between">
            <div className="space-y-0.5 pr-2">
              <p className="text-xs font-bold text-text-primary">{t('settings.diagnostics')}</p>
              <p className="text-xs text-text-muted">{t('settings.diagnosticsHint')}</p>
            </div>
            {/* P3-I1: shared ui/Switch — switch role, aria-checked,
                44px hit area (was a bare 44×24 button with no state
                announced to TalkBack). P3-M1: setTelemetryConsent
                stops already-loaded GA/Sentry immediately; toast
                copy says a restart fully clears them, and re-enabling
                after a stop this session may need that restart. */}
            <Switch
              checked={telemetryConsent === 'accepted'}
              ariaLabel={t('settings.toggleDiagnostics')}
              onChange={(checked) => {
                const next: 'accepted' | 'declined' = checked ? 'accepted' : 'declined';
                const stoppedEarlier = wasTelemetryStoppedThisSession();
                setTelemetryConsent(next);
                setTelemetryConsentState(next);
                toast.info(
                  next === 'accepted'
                    ? stoppedEarlier
                      ? t('settings.diagnosticsOnRestart')
                      : t('settings.diagnosticsOn')
                    : t('settings.diagnosticsOff'),
                  t('settings.privacyUpdatedTitle')
                );
              }}
            />
          </div>

        </div>
      </div>

      {/* ── SECTION 5: DATA & ACCOUNT ─────────────────────────────────────────
          FND-05: the ONE place for destructive actions. Each row states
          its scope BEFORE any confirmation dialog opens, and each action
          keeps its original behavior — consolidation is one place, not
          removal. The Data Vault's own delete button is gone; its
          delete-confirm flow is reached from the row below. */}
      <div ref={dataAccountSectionRef} className="space-y-2 scroll-mt-28">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.dataAccount')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.dataAccountHint')}</p>
        <div className="card p-2 sm:p-3 bg-bg-card border border-border rounded-2xl shadow-xs divide-y divide-border/60">
          {/* Log Out (moved from ProfileView) */}
          <button
            type="button"
            onClick={() => setShowLogoutConfirm(true)}
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <LogOut className="w-4 h-4 text-accent" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('profile.logOut')}</p>
                <p className="text-xs text-text-muted">{user ? t('profile.logoutMsgUser') : t('profile.logoutMsgGuest')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>

          {/* Sign out & clear this device's data (P2-1) */}
          <button
            type="button"
            onClick={() => setShowLogoutClearConfirm(true)}
            className="w-full p-3 flex items-center justify-between hover:bg-accent/10 rounded-xl transition-colors cursor-pointer text-left text-accent"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center text-accent">
                <LogOut className="w-4 h-4 text-accent" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('profile.logOutClear')}</p>
                <p className="text-xs text-text-muted">{t('profile.logoutClearMsg')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>

          {/* Delete Account (moved from Data, Privacy & Legal) */}
          <button
            type="button"
            onClick={() => setShowDeleteConfirm(true)}
            className="w-full p-3 flex items-center justify-between hover:bg-accent/10 rounded-xl transition-colors cursor-pointer text-left text-accent"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center text-accent">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-accent-text">{t('settings.deleteAccount')}</p>
                <p className="text-xs text-text-muted">{t('settings.deleteAccountHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-accent" />
          </button>

          {/* Delete WebApp Data & Reset (moved from the Data Vault) */}
          <button
            type="button"
            onClick={() => setIsDataVaultOpen(true)}
            className="w-full p-3 flex items-center justify-between hover:bg-rose-500/10 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center text-rose-800 dark:text-rose-300">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-bold text-rose-800 dark:text-rose-300">{t('vault.deleteReset')}</p>
                <p className="text-xs text-text-muted">{t('vault.safeguardBody')}</p>
                {/* Gauntlet UX-19: distinguish this permanent purge from
                    Start fresh (which archives) right at the entry. */}
                <p className="text-xs text-text-muted">{t('vault.deleteResetHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-rose-800 dark:text-rose-300" />
          </button>

          {/* FND-06: restore the Start-fresh archive (only when one exists) */}
          {archivedSummary && (
            <button
              type="button"
              onClick={() => setShowRestoreConfirm(true)}
              className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                  <Download className="w-4 h-4 text-accent" />
                </div>
                <div>
                  <p className="text-xs font-bold text-text-primary">{t('settings.restoreArchived')}</p>
                  <p className="text-xs text-text-muted">
                    {t('settings.restoreArchivedHint', {
                      date: archivedSummary.archivedAt ? archivedSummary.archivedAt.slice(0, 10) : '',
                      sessions: archivedSummary.counts.sessions,
                      meals: archivedSummary.counts.meals,
                      plans: archivedSummary.counts.plans,
                    })}
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-text-muted" />
            </button>
          )}
        </div>
      </div>


      {/* ── SECTION 6: HELP & FAQ ────────────────────────────────────────────
          Simple expand/collapse answers to general questions. The
          Feedback & Support button closes the block, so help and a way
          to ask for more help sit together. */}
      <div ref={faqSectionRef} className="space-y-2 scroll-mt-28">
        <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted px-1">
          {t('settings.faqTitle')}
        </span>
        <p className="text-xs text-text-muted px-1 -mt-1">{t('settings.faqHint')}</p>
        <div className="card p-2 sm:p-3 bg-bg-card border border-border rounded-2xl shadow-xs divide-y divide-border/60">
          {FAQ_ITEMS.map((item, i) => {
            const open = openFaqIndex === i;
            return (
              <div key={item.q} className="p-3">
                <button
                  type="button"
                  onClick={() => setOpenFaqIndex(open ? null : i)}
                  aria-expanded={open}
                  className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <span className="text-xs font-bold text-text-primary">{t(item.q)}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-text-muted shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
                  />
                </button>
                {open && (
                  <div className="pt-2">
                    <p className="text-xs text-text-muted leading-relaxed">
                      {item.q === 'settings.faqQ5'
                        ? t(dataLocationMessageKey(getDataLocationStatus(isPermanentAccount(user))))
                        : t(item.a)}
                    </p>
                    {item.link && (
                      <a
                        // P4-G4L: absolute production URL on native,
                        // relative on web — same as the legal rows.
                        href={legalPageHref(item.link.href, API_BASE_URL)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block mt-1.5 text-xs font-bold text-accent-text underline"
                      >
                        {t(item.link.label)}
                      </a>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Feedback & Support — last row of the FAQ block (same modal
              as Profile's Feedback & Support button, which is untouched). */}
          <button
            type="button"
            onClick={() => setIsFeedbackOpen(true)}
            className="w-full p-3 flex items-center justify-between hover:bg-bg-secondary/60 rounded-xl transition-colors cursor-pointer text-left"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-bg-secondary flex items-center justify-center text-text-muted">
                <MessageCircle className="w-4 h-4 text-accent" />
              </div>
              <div>
                <p className="text-xs font-bold text-text-primary">{t('profile.feedback')}</p>
                <p className="text-xs text-text-muted">{t('profile.feedbackHint')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-text-muted" />
          </button>
        </div>
      </div>

      {isScheduleModalOpen && (
        <WeeklyScheduleModal
          isOpen={isScheduleModalOpen}
          onClose={() => setIsScheduleModalOpen(false)}
          plannedWorkouts={plannedWorkouts}
        />
      )}

      <ReminderCenterModal
        isOpen={isReminderCenterOpen}
        onClose={() => setIsReminderCenterOpen(false)}
      />

      {/* ── Screen 24: Confirmation Modals ──────────────────────────────────── */}
      {/* Log Out Modal (FND-05: scope copy stated on the row AND here) */}
      <ConfirmationModal
        isOpen={showLogoutConfirm}
        onClose={() => setShowLogoutConfirm(false)}
        onConfirm={handleConfirmLogout}
        title={t('profile.logoutTitle')}
        message={user ? t('profile.logoutMsgUser') : t('profile.logoutMsgGuest')}
        confirmText={t('profile.logOut')}
        cancelText={t('common.cancel')}
        variant="default"
        icon="logout"
      />

      {/* Sign out & clear data Modal (P2-1: destructive local wipe) */}
      <ConfirmationModal
        isOpen={showLogoutClearConfirm}
        onClose={() => setShowLogoutClearConfirm(false)}
        onConfirm={handleConfirmLogoutClear}
        title={t('profile.logoutClearTitle')}
        message={t('profile.logoutClearMsg')}
        confirmText={t('profile.logOutClear')}
        cancelText={t('common.cancel')}
        variant="danger"
        icon="logout"
      />

      {/* Restore Archived History Modal (FND-06) */}
      {archivedSummary && (
        <ConfirmationModal
          isOpen={showRestoreConfirm}
          onClose={() => setShowRestoreConfirm(false)}
          onConfirm={handleConfirmRestoreArchived}
          title={t('settings.restoreArchived')}
          message={t('settings.restoreArchivedHint', {
            date: archivedSummary.archivedAt ? archivedSummary.archivedAt.slice(0, 10) : '',
            sessions: archivedSummary.counts.sessions,
            meals: archivedSummary.counts.meals,
            plans: archivedSummary.counts.plans,
          })}
          confirmText={t('settings.restoreArchived')}
          cancelText={t('common.cancel')}
          variant="default"
          icon="alert"
        />
      )}

      {/* REL-11: backup-file overwrite confirmation */}
      {pendingFileRestore && (
        <ConfirmationModal
          isOpen
          onClose={() => setPendingFileRestore(null)}
          onConfirm={handleConfirmFileRestore}
          title={t('vault.restoreConfirmTitle')}
          message={t(
            pendingFileRestore.summary.exportedDate
              ? 'vault.restoreConfirmMsg'
              : 'vault.restoreConfirmMsgNoDate',
            {
              date: pendingFileRestore.summary.exportedDate ?? '',
              workouts: pendingFileRestore.summary.workouts,
              meals: pendingFileRestore.summary.meals,
              prs: pendingFileRestore.summary.prs,
              photos: pendingFileRestore.summary.progressPhotos,
            },
          )}
          confirmText={t('vault.restoreConfirmAction')}
          cancelText={t('common.cancel')}
          variant="warning"
          icon="alert"
        />
      )}

      {/* Data Vault, opened straight at its delete-confirm view (FND-05) */}
      {isDataVaultOpen && (
        <DataVaultModal
          isOpen={isDataVaultOpen}
          onClose={() => setIsDataVaultOpen(false)}
          startAtDeleteConfirm
        />
      )}

      {/* Delete Account Modal */}
      <ConfirmationModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleExecuteDeleteAccount}
        title={t('settings.deleteTitle')}
        message={t('settings.deleteMsg')}
        confirmText={t('settings.deleteAccount')}
        cancelText={t('common.cancel')}
        variant="danger"
        icon="trash"
        requireTypedConfirmation="DELETE"
        isLoading={isDeleting}
      />

      {/* Auth Modal for guest sign-in */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
      />

      <FeedbackModal
        isOpen={isFeedbackOpen}
        onClose={() => setIsFeedbackOpen(false)}
      />

      <CustomizeSheet
        isOpen={isCustomizeOpen}
        onClose={() => setIsCustomizeOpen(false)}
        sections={[
          { id: 'workout-card', title: t('home.todaysWorkout'), locked: true },
          ...resolvedTodayForSheet.map((s) => ({ id: s.id, title: sheetSectionTitles[s.id] ?? s.id })),
        ]}
        shown={{ 'workout-card': true, ...Object.fromEntries(resolvedTodayForSheet.map((s) => [s.id, s.shown])) }}
        onToggle={handleToggleSection}
        onMove={handleMoveSection}
        onReorder={handleReorderSections}
        onRestore={handleRestoreLayout}
      />

    </div>
  );
}
