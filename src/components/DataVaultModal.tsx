'use client';

import React, { useState, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useStore, getStorageWriteFailed, getLastImportNormalizedCount, getLastImportSkippedCount } from '@/lib/store';
import { useToast } from '@/components/ui/Toast';
import { ensureDeleteWillPersist, ensureImportWillPersist } from '@/lib/delete-persist-guard';
import { parseWorkoutCSV } from '@/lib/workout-import';
import { localizedUserMessage } from '@/lib/user-error';
import { getLocalTodayStr, formatDate } from '@/lib/formatters';
import { buildFullBackup, getCustomBarcodes, restoreBackupSideData, summarizeBackupForRestore, MAX_BACKUP_IMPORT_BYTES, backupExceedsImportCap, type BackupRestoreSummary } from '@/lib/storage';
import ConfirmationModal from '@/components/ConfirmationModal';
import { useSupabaseSync } from '@/lib/supabase/useSupabaseSync';
import { dataLocationMessageKey, getDataLocationStatus, isPermanentAccount } from '@/lib/data-location';
import { getLastBackupAt, recordBackupExported } from '@/lib/backup-nudge';
import { useTranslation } from '@/lib/i18n';
import { exportFile } from '@/lib/export-file';
import {
  X,
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  Shield,
  Trash2,
  HardDrive,
  AlertTriangle,
  FolderOpen,
  FileSpreadsheet,
} from 'lucide-react';

interface DataVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * FND-05: open straight at the delete-confirm safeguard view, for the
   * Settings → Data & Account row. The main view no longer carries its
   * own delete button — deletion lives in that one place.
   */
  startAtDeleteConfirm?: boolean;
}

export default function DataVaultModal({ isOpen, onClose, startAtDeleteConfirm }: DataVaultModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const profile = useStore((state) => state.profile);
  const prs = useStore((state) => state.prs);
  const workouts = useStore((state) => state.workouts);
  const meals = useStore((state) => state.meals);
  const bodyMetrics = useStore((state) => state.bodyMetrics || []);
  const prTargets = useStore((state) => state.prTargets);
  const macroGoals = useStore((state) => state.macroGoals);
  const plannedWorkouts = useStore((state) => state.plannedWorkouts || []);
  const favoriteFoods = useStore((state) => state.favoriteFoods || []);
  const theme = useStore((state) => state.theme);
  const importAllData = useStore((state) => state.importAllData);
  const clearAllData = useStore((state) => state.clearAllData);
  const addWorkout = useStore((state) => state.addWorkout);
  const addPR = useStore((state) => state.addPR);

  const { t, language } = useTranslation();
  const toast = useToast();
  // Task 2.4: last-downloaded-backup timestamp (this device), shown
  // under the vault counts; refreshed in-place after an export here.
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(() => getLastBackupAt());
  // Task 1.2: the privacy line under the vault is COMPUTED from the
  // real auth state — the old hardcoded "100% on your device" claim
  // was false for every signed-in user (sync uploads their rows).
  const { user: syncUser } = useSupabaseSync();
  const dataLocationKey = dataLocationMessageKey(
    getDataLocationStatus(isPermanentAccount(syncUser))
  );

  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  // REL-11: parsed backup awaiting overwrite confirmation.
  const [pendingRestore, setPendingRestore] = useState<{
    parsed: any;
    summary: BackupRestoreSummary;
  } | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(!!startAtDeleteConfirm);
  const [showFileAccessPrompt, setShowFileAccessPrompt] = useState(false);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  // ONE canonical backup builder (storage.ts) — this modal used to hand-
  // roll an 11-field payload under the same filename, silently dropping
  // the schedule, training profile, UI prefs, hydration/creatine logs,
  // custom barcodes and every progress photo.
  const generateBackupPayload = () => {
    const state = useStore.getState();
    return buildFullBackup(state as unknown as Record<string, any>, {
      customBarcodes: getCustomBarcodes(),
      progressPhotos: state.progressPhotos || [],
    });
  };

  // 1-Tap Data Export. Async: on native this opens the share sheet
  // and resolves only after the user completes it (AND-8). Returns
  // true only on real success — callers that delete data afterwards
  // MUST await this.
  const handleExportBackup = async (): Promise<boolean> => {
    try {
      const backupData = generateBackupPayload();
      const jsonStr = JSON.stringify(backupData, null, 2);
      // Gauntlet DI-10: local date for the filename (toISOString is
      // UTC — near midnight IST the file was stamped with yesterday).
      const dateStr = getLocalTodayStr();
      const res = await exportFile({
        filename: `ascend_backup_${dateStr}.json`,
        data: jsonStr,
        mimeType: 'application/json',
      });
      if (!res.ok) {
        if (!res.cancelled) {
          toast.error(t('vault.exportFailToast'), t('vault.exportError'));
          setMessage({ text: t('vault.exportFailMsg'), type: 'error' });
        }
        return false;
      }
      // Task 2.4: remember the download — drives the vault's
      // last-backup line and stands the guest nudges down.
      recordBackupExported();
      setLastBackupAt(Date.now());

      // Save an emergency snapshot in localStorage in case user re-installs or clears main store.
      // Isolated try/catch: a quota failure here must not turn a successful
      // download into an "Export Error" — the file the user just saved IS
      // the backup; the snapshot is only a convenience mirror.
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('ascend_emergency_snapshot', JSON.stringify(backupData));
        } catch {
          /* storage full — the downloaded backup file still succeeded */
        }
      }

      toast.success(
        t('vault.exportedToast', { prs: prs.length, workouts: workouts.length }),
        t('vault.backupDownloaded')
      );
      // FUNC-73: warn when the file just exported is over the one
      // import cap — it could not be restored anywhere.
      if (backupExceedsImportCap(jsonStr)) {
        toast.info(t('vault.exportTooLargeMsg'), t('vault.exportTooLargeTitle'));
      }
      setMessage({
        text: t('vault.exportedMsg', { prs: prs.length, workouts: workouts.length }),
        type: 'success',
      });
      setTimeout(() => setMessage(null), 4000);
      return true;
    } catch {
      toast.error(t('vault.exportFailToast'), t('vault.exportError'));
      setMessage({ text: t('vault.exportFailMsg'), type: 'error' });
      return false;
    }
  };

  // Initiate file selection with explicit access request
  const handleRequestFileAccess = () => {
    setShowFileAccessPrompt(true);
  };

  const handleConfirmFileAccess = () => {
    setShowFileAccessPrompt(false);
    fileInputRef.current?.click();
  };

  // 1-Tap Data Restore from file
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // FUNC-73: one shared cap for every import path.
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
        // REL-11: confirm the overwrite (backup date + counts +
        // undo existence) before anything is replaced.
        setPendingRestore({ parsed, summary: summarizeBackupForRestore(parsed) });
      } catch {
        toast.error(t('vault.parseToast'), t('vault.parseTitle'));
        setMessage({ text: t('vault.parseMsg'), type: 'error' });
        setTimeout(() => setMessage(null), 5000);
      } finally {
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      toast.error(t('vault.accessToast'), t('vault.accessTitle'));
    };
    reader.readAsText(file);
  };

  // REL-11: the confirmed restore (overwrite dialog accepted).
  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    const { parsed } = pendingRestore;
    setPendingRestore(null);
    try {
      // FUNC-74: follower-tab import must take over first, or the
      // success toast lies (persist suppressed, leader overwrites).
      if (!(await ensureImportWillPersist())) {
        toast.error(t('vault.importNotSavedMsg'), t('vault.importNotSavedTitle'));
        return;
      }
      const success = importAllData(parsed);
      if (success) {
        // FUNC-28: custom barcodes + progress photos live outside
        // the store blob — without this the vault restore silently
        // dropped them under a success toast (Settings already did).
        // This write is also the authoritative photos-persist check
        // for this path (REL-11).
        if (!restoreBackupSideData(parsed)) {
          toast.error(t('vault.sideRestoreMsg'), t('vault.sideRestoreTitle'));
          setMessage({ text: t('vault.sideRestoreMsg'), type: 'error' });
          return;
        }
        toast.success(t('vault.restoredToast'), t('vault.dataRestored'));
        // Gauntlet DI-07: tell the user when import had to fix dates.
        const fixedDates = getLastImportNormalizedCount();
        const skippedRows = getLastImportSkippedCount();
        setMessage({
          text:
            t('vault.restoredMsg') +
            (fixedDates > 0 ? ` ${t('vault.datesFixed', { count: fixedDates })}` : '') +
            (skippedRows > 0 ? ` ${t('vault.rowsSkipped', { count: skippedRows })}` : ''),
          type: 'success',
        });
      } else {
        toast.error(t('vault.invalidToast'), t('vault.invalidTitle'));
        setMessage({ text: t('vault.invalidMsg'), type: 'error' });
      }
    } catch {
      toast.error(t('vault.parseToast'), t('vault.parseTitle'));
      setMessage({ text: t('vault.parseMsg'), type: 'error' });
    } finally {
      setTimeout(() => setMessage(null), 5000);
    }
  };

  // CSV Workout History Import (Strong, Hevy, FitNotes, Generic)
  const handleCSVFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // F12 (audit): pre-read cap, mirroring the JSON handler above —
    // without it a multi-hundred-MB CSV was fully read into memory
    // before any size check ran.
    if (file.size > MAX_BACKUP_IMPORT_BYTES) {
      toast.error(t('vault.tooLargeMsg'), t('vault.tooLargeTitle'));
      if (csvFileInputRef.current) csvFileInputRef.current.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        if (!(await ensureImportWillPersist())) {
          toast.error(t('vault.importNotSavedMsg'), t('vault.importNotSavedTitle'));
          return;
        }
        const text = event.target?.result as string;
        const result = parseWorkoutCSV(text, { fallbackUnit: profile?.unit || 'kg' });

        result.workouts.forEach((w) => {
          addWorkout(w);
        });

        result.newPRs.forEach((pr) => {
          addPR(pr);
        });

        toast.success(
          t('vault.csvToast', { workouts: result.workoutsImported, prs: result.newPRsCount }),
          t('vault.historyImported')
        );
        setMessage({
          text:
            t('vault.csvMsg', { workouts: result.workoutsImported, sets: result.totalSets, prs: result.newPRsCount }) +
            // Gauntlet DI-07: report normalized CSV dates too.
            (result.datesNormalized > 0 ? ` ${t('vault.datesFixed', { count: result.datesNormalized })}` : ''),
          type: 'success',
        });
      } catch (err: any) {
        // QA4-016: route through the central sanitizer — parser errors
        // can embed file internals that don't belong in the UI.
        const safe = localizedUserMessage(t, language, err, 'generic');
        toast.error(safe, t('vault.csvFailTitle'));
        setMessage({ text: safe, type: 'error' });
      } finally {
        if (csvFileInputRef.current) csvFileInputRef.current.value = '';
        setTimeout(() => setMessage(null), 5000);
      }
    };
    reader.onerror = () => {
      toast.error(t('vault.readInterrupted'), t('vault.importError'));
    };
    reader.readAsText(file);
  };

  // Download backup then delete
  const handleDeleteWithBackup = async () => {
    // B1 (audit, F19 extension): a reset in a follower tab purges the
    // shared on-disk blob (purgeLocalAppData bypasses the persist
    // guard) while the leader's data survives in memory — a fake
    // success, plus a data-loss window if the leader closes unwritten.
    // Take over first so the reset applies as leader; on failure keep
    // the modal open so the user can retry.
    const willPersist = await ensureDeleteWillPersist();
    if (!willPersist) {
      toast.error(t('toast.deleteNotSaved'), t('toast.titleDeleteNotSaved'));
      return;
    }
    // Await the backup: on native the share sheet must complete
    // before anything is deleted. Previously this was fire-and-forget
    // with a 500ms timer — on Android the blob download silently
    // no-opped and the data was deleted anyway (AND-8 data loss).
    const backedUp = await handleExportBackup();
    if (!backedUp) return;
    clearAllData();
    setShowDeleteConfirm(false);
    toast.info(t('vault.resetToast'), t('vault.dataCleared'));
    onClose();
  };

  // Delete without backup
  const handleDeleteWithoutBackup = async () => {
    // B1 (audit, F19 extension): same follower-tab guard as the
    // with-backup reset — see handleDeleteWithBackup.
    const willPersist = await ensureDeleteWillPersist();
    if (!willPersist) {
      toast.error(t('toast.deleteNotSaved'), t('toast.titleDeleteNotSaved'));
      return;
    }
    if (typeof window !== 'undefined') {
      localStorage.removeItem('ascend_emergency_snapshot');
    }
    clearAllData();
    setShowDeleteConfirm(false);
    toast.error(t('vault.purgedToast'), t('vault.appReset'));
    onClose();
  };

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content p-5 space-y-4 max-w-md w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/60 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
              <HardDrive className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-bold text-base text-text-primary leading-tight">{t('vault.title')}</h2>
              <p className="text-xs text-text-muted font-mono">{t('vault.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors"
            aria-label={t('vault.closeAria')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Message Banner */}
        {message && (
          <div
            className={`p-3 rounded-xl flex items-center gap-2 text-xs font-mono animate-fade-in ${
              message.type === 'success'
                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-400 border border-emerald-500/30'
                : 'bg-rose-500/10 text-rose-800 dark:text-rose-300 border border-rose-500/30'
            }`}
          >
            {message.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}

        {/* Storage-health warning (QA4A-004): a persist write to device
            storage has failed (quota) and not yet recovered — say so
            honestly, here where the remedy (Download Backup) lives,
            instead of letting changes silently stop surviving restarts. */}
        {getStorageWriteFailed() && (
          <div className="p-3 rounded-xl flex items-center gap-2 text-xs font-mono bg-amber-500/10 text-amber-800 dark:text-amber-400 border border-amber-500/30">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              Device storage is full — your latest changes could not be saved on this device and may not
              survive an app restart. Download a backup now to keep them safe, and free up space (for
              example by deleting older progress photos).
            </span>
          </div>
        )}

        {/* File Access Permission Prompt */}
        {showFileAccessPrompt ? (
          <div className="p-4 rounded-xl bg-accent/10 border border-accent/30 space-y-3 animate-fade-in font-mono">
            <div className="flex items-center gap-2 text-accent">
              <FolderOpen className="w-5 h-5 flex-shrink-0" />
              <h4 className="font-bold text-xs uppercase tracking-wider">
                {t('vault.allowAccess')}
              </h4>
            </div>
            <p className="text-xs text-text-secondary leading-relaxed">
              {t('vault.accessBody')}
            </p>
            <p className="text-xs text-text-muted bg-bg-secondary/70 p-2 rounded border border-border/60 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-accent shrink-0" />
              <span><strong>{t('vault.privacyNotice')}</strong> {t('vault.privacyBody')}</span>
            </p>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={handleConfirmFileAccess}
                className="btn-primary flex-1 py-2 text-xs font-bold"
              >
                {t('vault.allowChoose')}
              </button>
              <button
                type="button"
                onClick={() => setShowFileAccessPrompt(false)}
                className="btn-secondary py-2 px-3 text-xs"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : showDeleteConfirm ? (
          /* Delete Confirmation Safeguard Sheet */
          <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-3 animate-fade-in">
            <div className="flex items-center gap-2 text-rose-800 dark:text-rose-300">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <h4 className="font-bold text-sm">{t('vault.safeguardTitle')}</h4>
            </div>
            <p className="text-xs text-text-secondary leading-relaxed font-mono">
              {t('vault.safeguardBody')}
            </p>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleDeleteWithBackup}
                className="w-full py-2.5 min-h-[44px] px-3 rounded-lg bg-accent text-accent-on font-bold text-xs flex items-center justify-center gap-2 hover:bg-accent-dim hover:text-accent-on-dim active:scale-98 transition-all shadow-sm font-mono"
              >
                <Download className="w-4 h-4" />
                <span>{t('vault.downloadDelete')}</span>
              </button>

              <button
                type="button"
                onClick={handleDeleteWithoutBackup}
                className="w-full py-2 px-3 rounded-lg bg-rose-500/20 text-rose-800 dark:text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 font-semibold text-xs flex items-center justify-center gap-1.5 transition-all font-mono"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('vault.deleteNoBackup')}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="w-full py-1.5 text-xs text-text-muted hover:text-text-primary transition-colors text-center font-mono"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Backup & Restore Controls */}
            <div className="space-y-2">
              <span className="text-2xs font-mono uppercase text-text-muted font-bold block">
                {t('vault.sectionBackup')}
              </span>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl bg-bg-secondary hover:bg-bg-elevated border border-border text-center transition-all active:scale-[0.98]"
                >
                  <Download className="w-5 h-5 text-accent" />
                  <span className="text-xs font-semibold text-text-primary">{t('vault.downloadBackup')}</span>
                  <span className="text-2xs text-text-muted font-mono">{t('vault.saveJson')}</span>
                </button>

                <button
                  type="button"
                  onClick={handleRequestFileAccess}
                  className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl bg-bg-secondary hover:bg-bg-elevated border border-border text-center transition-all active:scale-[0.98]"
                >
                  <Upload className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
                  <span className="text-xs font-semibold text-text-primary">{t('vault.restoreBackup')}</span>
                  <span className="text-2xs text-text-muted font-mono">{t('vault.uploadJson')}</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                aria-label={t('vault.restoreBackup')}
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                className="hidden"
              />

              {/* SEC-14: plaintext-export warning at the export site. */}
              <p className="text-xs text-amber-800/90 dark:text-amber-400/90 leading-relaxed pt-1">
                {t('vault.plaintextWarning')}
              </p>
              <p className="text-xs text-text-muted text-center pt-1 font-mono">
                {t('vault.counts', { prs: prs.length, workouts: workouts.length, metrics: bodyMetrics.length })}
              </p>
              <p className="text-xs text-text-muted text-center font-mono">
                {lastBackupAt !== null
                  ? t('vault.lastBackup', {
                      date: formatDate(
                        getLocalTodayStr(new Date(lastBackupAt)),
                        language === 'hi' ? 'hi-IN' : 'en-US'
                      ),
                    })
                  : t('vault.noBackupYet')}
              </p>
            </div>

            {/* CSV Workout Importer (Strong / Hevy / FitNotes) */}
            <div className="space-y-2 p-3.5 rounded-xl bg-bg-secondary/70 border border-border/70">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                  <span className="text-2xs font-mono uppercase font-bold text-text-primary">
                    {t('vault.csvTitle')}
                  </span>
                </div>
                <span className="text-2xs px-2 py-0.5 rounded-full bg-accent/10 text-accent-text font-semibold font-mono">
                  Strong / Hevy / FitNotes
                </span>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed">
                {t('vault.csvDesc')}
              </p>
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                className="btn-secondary w-full py-2 px-3 text-xs font-semibold flex items-center justify-center gap-2 hover:border-emerald-500/40 hover:text-emerald-800 dark:hover:text-emerald-400"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400" />
                <span>{t('vault.uploadCsv')}</span>
              </button>
              <input
                ref={csvFileInputRef}
                aria-label={t('vault.uploadCsv')}
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={handleCSVFileChange}
                className="hidden"
              />
            </div>

            {/* Privacy status — computed, never hardcoded (Task 1.2) */}
            <div className="flex items-center gap-2 p-3 rounded-xl bg-bg-secondary/40 border border-border/40 text-xs text-text-muted font-mono">
              <Shield className="w-4 h-4 text-emerald-800 dark:text-emerald-400 flex-shrink-0" />
              <span>{t(dataLocationKey)}</span>
            </div>

            {/* FND-05: no delete button here anymore — deletion lives
                in Settings → Data & Account, which opens this modal
                straight at the safeguard view above. */}
          </>
        )}

        <button
          type="button"
          onClick={onClose}
          className="btn-primary w-full text-center font-semibold text-sm"
        >
          {t('common.done')}
        </button>
      </div>

      {/* REL-11: overwrite confirmation with backup date + counts.
          stopPropagation: backdrop-cancel must not also close the vault. */}
      {pendingRestore && (
        <div onClick={(e) => e.stopPropagation()}>
        <ConfirmationModal
          isOpen
          onClose={() => setPendingRestore(null)}
          onConfirm={handleConfirmRestore}
          title={t('vault.restoreConfirmTitle')}
          message={t(
            pendingRestore.summary.exportedDate
              ? 'vault.restoreConfirmMsg'
              : 'vault.restoreConfirmMsgNoDate',
            {
              date: pendingRestore.summary.exportedDate ?? '',
              workouts: pendingRestore.summary.workouts,
              meals: pendingRestore.summary.meals,
              prs: pendingRestore.summary.prs,
              photos: pendingRestore.summary.progressPhotos,
            },
          )}
          confirmText={t('vault.restoreConfirmAction')}
          cancelText={t('common.cancel')}
          variant="warning"
          icon="alert"
        />
        </div>
      )}
    </div>
  );
}
