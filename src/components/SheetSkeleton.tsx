'use client';

import { useTranslation } from '@/lib/i18n';

/**
 * P2-U5: shared loading fallback for lazy (next/dynamic) modals.
 *
 * Modal chunks render nothing until they arrive, so a first open on
 * slow 4G (web) looked like a dead tap. This mirrors the sheet
 * chrome (sheet-skeleton-overlay/-content share the modal sheet
 * declarations in globals.css; distinct classes because this is a
 * transient non-interactive placeholder, not a modal — no focus
 * trap/back-handler registration) with static skeleton rows
 * (motion spec bans pulse/shimmer) so the
 * tap visibly lands. Native chunks are bundled, so this is rarely
 * seen there.
 *
 * IMPORTANT: only use as `loading:` for modals that mount when
 * opened (conditional render). next/dynamic shows the loading
 * fallback whenever the component is mounted and its chunk is not
 * yet loaded — including while closed — so an always-mounted closed
 * modal would paint this overlay over the page on load. Call sites
 * gate mounting on their open state for exactly this reason.
 */
export default function SheetSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="sheet-skeleton-overlay" role="status" aria-label={t('common.loading')}>
      <div aria-hidden className="sheet-skeleton-content p-5 space-y-4 select-none">
        <div className="h-5 w-40 bg-bg-secondary rounded-md" />
        <div className="space-y-2.5">
          <div className="h-12 w-full bg-bg-secondary/80 rounded-xl" />
          <div className="h-12 w-full bg-bg-secondary/70 rounded-xl" />
          <div className="h-12 w-full bg-bg-secondary/60 rounded-xl" />
        </div>
        <div className="h-12 w-full bg-bg-secondary/90 rounded-xl" />
      </div>
    </div>
  );
}
