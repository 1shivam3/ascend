'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  clearPersistHealthNotice,
  getPersistHealthNotices,
  subscribePersistHealthNotices,
  type PersistHealthNotice,
} from '@/lib/persist-sanitize';
import { getPersistSaveFailed, isMainStoreWriteBlocked } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';

/**
 * P3-C1 + P3-C4 — persist-health banner.
 *
 * Surfaces, in the UI and in plain words, the storage conditions
 * that used to be console.warn-only:
 *  - write-blocked: on-disk data is from a newer app version;
 *    writes are refused so it is not downgraded away. NOT
 *    dismissible while the block stands — every edit this session
 *    would otherwise vanish behind success toasts.
 *  - corrupt-quarantine: unreadable saved data was set aside
 *    verbatim and the app recovered what it could.
 *  - disaster-recovery: an emergency-copy subset was restored
 *    (water/XP/streak/schedule/check-ins/draft are not in it).
 *  - save-failed (polled): the main persist write is failing
 *    (storage full) — shown as soon as a save flush fails, not
 *    only when the user eventually opens the Data Vault.
 *
 * Quarantine/recovery notices are dismissible for the session; the
 * condition re-detects on next boot if it still stands.
 */
export default function PersistHealthBanner() {
  const { t } = useTranslation();
  const [notices, setNotices] = useState<PersistHealthNotice[]>(() =>
    getPersistHealthNotices(),
  );
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    const update = () => setNotices(getPersistHealthNotices());
    update();
    return subscribePersistHealthNotices(update);
  }, []);

  useEffect(() => {
    // The write-failed flag flips inside persist flushes, which do
    // not emit store changes the banner can subscribe to; a light
    // poll keeps the warning save-time-fresh without a new event bus.
    const check = () => setSaveFailed(getPersistSaveFailed());
    check();
    const id = setInterval(check, 1000);
    return () => clearInterval(id);
  }, []);

  const writeBlocked =
    isMainStoreWriteBlocked() ||
    notices.some((n) => n.kind === 'write-blocked');
  const dismissible = notices.filter((n) => n.kind !== 'write-blocked');
  const showSaveFailed = saveFailed && !writeBlocked;

  if (!writeBlocked && !showSaveFailed && dismissible.length === 0) {
    return null;
  }

  const row = (
    key: string,
    message: string,
    onDismiss?: () => void,
  ) => (
    <div
      key={key}
      className="max-w-xl mx-auto flex items-center gap-2.5 px-3 py-2"
    >
      <AlertTriangle className="w-4 h-4 shrink-0" />
      <p className="flex-1 text-xs font-semibold leading-snug">{message}</p>
      {onDismiss && (
        <button
          type="button"
          aria-label={t('persistHealth.dismiss')}
          onClick={onDismiss}
          className="shrink-0 p-2 rounded-lg active:scale-95 transition-transform min-h-[44px] min-w-[44px] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );

  return (
    <div
      role="alert"
      // P4-C1R (Batch 17): deliberately ABOVE modals (z-119 vs
      // modal z-50) — a write-block/save-failure warning must not
      // hide behind a dialog — and inert-exempt like the toast, so
      // the announcement reaches assistive tech and the dismiss
      // button stays tappable while a modal is open. (The inert
      // walk also exempts role="alert" roots; the explicit marker
      // keeps that contract visible at the surface.)
      data-inert-exempt="true"
      className="fixed top-0 inset-x-0 z-[119] bg-rose-600 text-white shadow-lg"
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
    >
      {writeBlocked && row('write-blocked', t('persistHealth.writeBlocked'))}
      {showSaveFailed && row('save-failed', t('persistHealth.saveFailed'))}
      {dismissible.map((n) =>
        row(
          `${n.kind}:${n.name}`,
          t(
            n.kind === 'corrupt-quarantine'
              ? 'persistHealth.quarantine'
              : 'persistHealth.recovered',
          ),
          () => clearPersistHealthNotice(n.kind, n.name),
        ),
      )}
    </div>
  );
}
