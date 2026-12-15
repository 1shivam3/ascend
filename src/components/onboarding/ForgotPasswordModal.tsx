'use client';

import React, { useState, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { X, Mail, CheckCircle2, Loader2, AlertCircle } from 'lucide-react';
import { syncEngine } from '@/lib/supabase/sync';
import { useTranslation } from '@/lib/i18n';
import { writeSignInIntent } from '@/lib/auth-callback';

interface ForgotPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialEmail?: string;
}

export default function ForgotPasswordModal({
  isOpen,
  onClose,
  initialEmail = '',
}: ForgotPasswordModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const { dialogProps } = useModalA11y(modalRef, isOpen, onClose);
  const [email, setEmail] = useState(initialEmail);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !email.includes('@')) {
      setError(t('auth.validEmail'));
      return;
    }

    setLoading(true);
    // P3-H1: the recovery-link callback is honoured only with a
    // fresh sign-in intent recorded at flow start.
    writeSignInIntent();
    const res = await syncEngine.resetPasswordForEmail(email.trim());
    setLoading(false);

    if (res.error) {
      setError(res.error);
    } else {
      setSent(true);
    }
  };

  return (
    <div ref={modalRef} {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in">
      <div className="w-full max-w-sm rounded-2xl bg-bg-card border border-border p-6 shadow-2xl text-text-primary space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <h3 className="text-base font-bold text-text-primary">{t('auth.resetTitle')}</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full hover:bg-bg-primary flex items-center justify-center text-text-muted hover:text-text-primary transition-colors cursor-pointer"
            aria-label={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {sent ? (
          <div className="py-4 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-800 dark:text-emerald-400 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h4 className="text-sm font-bold text-text-primary">{t('auth.checkInbox')}</h4>
            <p className="text-xs text-text-muted leading-relaxed">
              {t('auth.resetSent', { email })}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-3 w-full py-2.5 min-h-[44px] px-4 rounded-xl bg-accent text-accent-on font-semibold text-xs hover:bg-accent-dim hover:text-accent-on-dim transition cursor-pointer"
            >
              {t('common.done')}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {/* noValidate (R16): JS validation only, no native bubbles. */}
            <p className="text-xs text-text-muted leading-relaxed">
              {t('auth.resetIntro')}
            </p>

            {error && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label htmlFor="reset-email" className="block text-xs font-semibold text-text-primary mb-1.5">
                {t('auth.emailAddress')}
              </label>
              <div className="relative">
                <input
                  id="reset-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  required
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-bg-card border border-border focus:border-accent focus:ring-1 focus:ring-accent text-xs text-text-primary outline-none transition"
                />
                <Mail className="w-4 h-4 text-text-muted absolute left-3 top-3 pointer-events-none" />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="w-1/2 py-2.5 min-h-[44px] rounded-xl border border-border text-xs font-semibold text-text-muted hover:bg-bg-primary transition cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={loading}
                className="w-1/2 py-2.5 min-h-[44px] rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim text-xs font-semibold text-accent-on transition flex items-center justify-center gap-1.5 cursor-pointer disabled:bg-bg-secondary disabled:text-text-muted disabled:border-border disabled:shadow-none disabled:opacity-100"
              >
                {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('auth.sendLink')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
