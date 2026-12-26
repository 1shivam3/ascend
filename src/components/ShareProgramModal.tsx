"use client";

import React, { useState, useEffect, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { PlannedWorkout } from '@/lib/types';
import { useStore } from '@/lib/store';
import {
  encodeProgramForSharing,
  generateProgramQRCode,
  formatWhatsAppShareText,
} from '@/lib/program-sharing';
import { X, Copy, Check, QrCode, Share2, MessageCircle, ExternalLink } from 'lucide-react';
import { useToast } from './ui/Toast';
import { CANONICAL_SITE_ORIGIN } from '@/lib/site-origin';
import { useTranslation } from '@/lib/i18n';

interface ShareProgramModalProps {
  plan: PlannedWorkout | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function ShareProgramModal({ plan, isOpen, onClose }: ShareProgramModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const profile = useStore((state) => state.profile);
  const { t } = useTranslation();
  const toast = useToast();

  const [coachName, setCoachName] = useState('');
  const [notes, setNotes] = useState('');
  // FUNC-66: touched flags — the note seeds from plan.description, so
  // once edited/cleared the description must stop riding along; the
  // coach name seeds from the profile on open (not once at mount,
  // when the profile may not have hydrated / may be another account).
  const [coachTouched, setCoachTouched] = useState(false);
  const [notesTouched, setNotesTouched] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<'whatsapp' | 'qrcode'>('whatsapp');
  // FUNC-65: sequence token — a slow QR generation for an earlier
  // keystroke must never overwrite the QR for the current link.
  const qrSeqRef = useRef(0);

  // Seed coach name + note whenever the modal opens for a plan.
  useEffect(() => {
    if (isOpen && plan) {
      setCoachName(profile?.name || '');
      setCoachTouched(false);
      setNotes(plan.description || '');
      setNotesTouched(false);
    }
    // profile?.name is read at open time only; a later hydration is
    // handled by the untouched-seed effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, plan]);

  // Profile hydrating after open: seed the coach name only while the
  // sender has not typed their own.
  useEffect(() => {
    if (isOpen && !coachTouched && profile?.name) setCoachName(profile.name);
  }, [isOpen, coachTouched, profile?.name]);

  useEffect(() => {
    if (!plan || !isOpen) return;
    const seq = ++qrSeqRef.current;
    // Clear before regenerating: never show a stale QR beside a
    // newer link, and never sit on "generating" after a failure.
    setQrCodeDataUrl(null);
    setQrError(false);

    try {
      const hash = encodeProgramForSharing(
        plan,
        coachName.trim() || undefined,
        notes.trim() || undefined,
        { includeDescription: !notesTouched }
      );
      // FUNC-99: canonical origin — the page origin is
      // https://localhost in the bundled shell (dead link).
      const fullUrl = `${CANONICAL_SITE_ORIGIN}/#plan=${hash}`;
      setShareUrl(fullUrl);

      // QR capacity is ~2-3 KB; an oversized program link still
      // works as a link, it just cannot be a QR code — say so
      // instead of failing silently behind the old QR.
      if (fullUrl.length > 2000) {
        setQrError(true);
        return;
      }
      generateProgramQRCode(fullUrl)
        .then((url) => {
          if (qrSeqRef.current === seq) setQrCodeDataUrl(url);
        })
        .catch((err) => {
          console.error('Failed to generate QR Code:', err);
          if (qrSeqRef.current === seq) setQrError(true);
        });
    } catch (err) {
      console.error('Failed to generate share link:', err);
      if (qrSeqRef.current === seq) {
        setShareUrl('');
        setQrError(true);
      }
    }
  }, [plan, isOpen, coachName, notes, notesTouched]);

  if (!isOpen || !plan) return null;

  const handleCopyLink = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        toast.success(t('share.copiedMsg'), t('share.copiedTitle'));
        setTimeout(() => setCopied(false), 2500);
      }
    } catch {
      toast.error(t('share.copyFailMsg'), t('share.copyFailTitle'));
    }
  };

  const handleOpenWhatsApp = () => {
    const text = formatWhatsAppShareText(plan, shareUrl, coachName.trim() || undefined, notes.trim() || undefined);
    const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div ref={modalRef} {...dialogProps} className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content max-w-md w-full p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/70 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
              <Share2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-base text-text-primary leading-tight">
                {t('share.title')}
              </h3>
              <p className="text-xs text-text-muted font-mono">{t('share.subtitle')}</p>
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

        {/* Program Preview Card */}
        <div className="p-3 rounded-xl bg-bg-secondary border border-border/70 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-text-primary">{plan.name}</span>
            <span className="text-2xs font-mono font-bold text-accent-text bg-accent/15 px-2 py-0.5 rounded-md">
              {t('share.exercises', { count: plan.exercises.length })}
            </span>
          </div>
          <div className="text-xs text-text-secondary font-mono space-y-0.5 max-h-24 overflow-y-auto pr-1">
            {plan.exercises.map((ex, i) => (
              <div key={i} className="break-words">
                • {ex.name}: {ex.targetSets} × {ex.targetReps}
                {ex.targetWeight ? ` @ ${ex.targetWeight}${ex.targetUnit || 'kg'}` : ''}
              </div>
            ))}
          </div>
        </div>

        {/* Coach / Sender Name Input */}
        <div>
          <label htmlFor="share-by" className="text-2xs font-bold text-text-muted uppercase block mb-1 font-mono">
            {t('share.sharedBy')}
          </label>
          <input
            id="share-by"
            type="text"
            value={coachName}
            onChange={(e) => { setCoachName(e.target.value); setCoachTouched(true); }}
            maxLength={100}
            placeholder={t('share.coachPlaceholder')}
            className="w-full text-xs font-semibold px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary outline-none focus:border-accent"
          />
        </div>

        {/* Note for the receiver — travels inside the share link */}
        <div>
          <label htmlFor="share-note" className="text-2xs font-bold text-text-muted uppercase block mb-1 font-mono">
            {t('share.noteLabel')}
          </label>
          <input
            id="share-note"
            type="text"
            value={notes}
            onChange={(e) => { setNotes(e.target.value); setNotesTouched(true); }}
            maxLength={500}
            placeholder={t('share.notePlaceholder')}
            className="w-full text-xs font-semibold px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary outline-none focus:border-accent"
          />
        </div>

        {/* Tab Selection: WhatsApp vs QR Code */}
        <div className="grid grid-cols-2 gap-2 p-1 bg-bg-secondary rounded-xl border border-border/60">
          <button
            type="button"
            onClick={() => setActiveTab('whatsapp')}
            className={`py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
              activeTab === 'whatsapp'
                ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-400 border border-emerald-500/40 shadow-xs'
                : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>{t('share.whatsappTab')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('qrcode')}
            className={`py-1.5 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
              activeTab === 'qrcode'
                ? 'bg-accent/20 text-accent-text border border-accent/40 shadow-xs'
                : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>{t('share.qrTab')}</span>
          </button>
        </div>

        {/* Tab 1: WhatsApp & Direct Link */}
        {activeTab === 'whatsapp' ? (
          <div className="space-y-3 pt-1">
            <button
              type="button"
              onClick={handleOpenWhatsApp}
              className="w-full py-2.5 min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-black font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-md active:scale-[0.98]"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{t('share.sendWhatsapp')}</span>
            </button>

            <div className="space-y-1.5">
              <label htmlFor="share-url" className="text-2xs font-mono uppercase font-bold text-text-muted block">
                {t('share.directLink')}
              </label>
              <div className="flex items-center gap-1.5 bg-bg-secondary p-1.5 rounded-xl border border-border/70">
                <input
                  id="share-url"
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="bg-transparent text-xs font-mono text-text-secondary flex-1 px-1 outline-none truncate"
                />
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="px-2.5 py-1 rounded-lg bg-bg-card hover:bg-accent/20 text-text-primary hover:text-accent-text text-xs font-bold font-mono flex items-center gap-1 transition-all border border-border/50 shrink-0"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-800 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? t('share.copied') : t('share.copy')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* Tab 2: QR Code for in-gym scanning */
          <div className="flex flex-col items-center justify-center py-2 space-y-3">
            {qrCodeDataUrl ? (
              <div className="p-3 bg-white rounded-2xl shadow-md border-4 border-accent/30">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrCodeDataUrl}
                  alt={t('share.qrAlt')}
                  width={224}
                  height={224}
                  decoding="async"
                  className="w-56 h-56 rounded-lg block"
                />
              </div>
            ) : (
              <div className="w-56 h-56 rounded-2xl bg-bg-secondary flex items-center justify-center text-text-muted text-xs font-mono text-center px-4">
                {qrError ? t('share.qrTooLarge') : t('share.generatingQr')}
              </div>
            )}
            <p className="text-xs text-text-muted text-center font-mono max-w-xs">
              {t('share.qrHint')}
            </p>
          </div>
        )}

        {/* Footer */}
        <div className="pt-2 border-t border-border/50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary py-1.5 px-4 text-xs font-mono"
          >
            {t('common.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
