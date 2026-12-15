'use client';

/**
 * LegalUpdateBanner — one-time notice when the privacy policy /
 * terms materially change (LEGAL_VERSION bump). Non-blocking by
 * design: dismissing records acknowledgement; ignoring it never
 * locks the user out of their data.
 */
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileText, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { LEGAL_VERSION, legalPageHref } from '@/lib/legal';
import { API_BASE_URL } from '@/lib/api-client';
import {
  hasExistingLocalData,
  readLegalAck,
  shouldShowLegalUpdate,
  writeLegalAck,
} from '@/lib/legal-ack';

export default function LegalUpdateBanner() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (shouldShowLegalUpdate(readLegalAck(), hasExistingLocalData())) {
      const timer = setTimeout(() => setVisible(true), 1500);
      return () => clearTimeout(timer);
    }
  }, []);

  if (!visible) return null;

  const dismiss = () => {
    writeLegalAck();
    setVisible(false);
  };

  return (
    <div
      role="region"
      aria-label={t('legalUpdate.title')}
      className="fixed top-4 left-4 right-4 sm:left-auto sm:right-4 sm:max-w-md z-50 animate-slide-up"
    >
      <div className="bg-bg-secondary/95 backdrop-blur-md border border-border/90 rounded-2xl p-4 shadow-2xl space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-accent">
            <FileText className="w-5 h-5 shrink-0" />
            <span className="font-bold text-xs tracking-wide uppercase font-mono">
              {t('legalUpdate.title')} · v{LEGAL_VERSION}
            </span>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label={t('legalUpdate.dismiss')}
            className="text-text-muted hover:text-text-primary p-1 -mr-1 -mt-1 rounded-lg transition-colors min-h-[44px] min-w-[44px] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">{t('legalUpdate.body')}</p>
        <div className="flex items-center gap-2 pt-1">
          {/* P4-G4L: absolute production URL on native (bundled
              shell has no /privacy route), relative on web. */}
          <Link
            href={legalPageHref('/privacy', API_BASE_URL)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={dismiss}
            className="flex-1 py-2 px-3 rounded-xl bg-accent text-accent-on text-xs font-semibold text-center"
          >
            {t('legalUpdate.read')}
          </Link>
          <button
            type="button"
            onClick={dismiss}
            className="flex-1 py-2 px-3 rounded-xl border border-border bg-bg-elevated text-text-secondary text-xs font-semibold min-h-[44px] cursor-pointer text-center"
          >
            {t('legalUpdate.dismiss')}
          </button>
        </div>
      </div>
    </div>
  );
}
