'use client';

import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Loader2, AlertCircle } from 'lucide-react';
import { syncEngine } from '@/lib/supabase/sync';
import { useToast } from '@/components/ui/Toast';
import SocialAuthButtons from './SocialAuthButtons';
import { useTranslation } from '@/lib/i18n';
import { validateAuthField, type AuthFormField } from '@/lib/auth-flow';
import { writeSignInIntent } from '@/lib/auth-callback';

interface CreateAccountScreenProps {
  onBack: () => void;
  onSuccess: (name: string, email: string) => void;
  onNavigateToLogin: () => void;
}

export default function CreateAccountScreen({
  onBack,
  onSuccess,
  onNavigateToLogin,
}: CreateAccountScreenProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // QA-hardening R16: inline per-field validation (blur + submit)
  // replaces the native browser bubbles — the form is noValidate and
  // errors render under each field with role="alert". The top banner
  // remains for generic server failures only (F-10).
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<AuthFormField, string>>
  >({});

  const checkField = (field: AuthFormField): boolean => {
    const key = validateAuthField('signup', field, {
      name: fullName,
      email,
      password,
    });
    setFieldErrors((prev) => ({ ...prev, [field]: key ? t(key) : undefined }));
    return !key;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();

    // Validate every field at once so all inline errors show together.
    const nameOk = checkField('name');
    const emailOk = checkField('email');
    const passwordOk = checkField('password');
    if (!nameOk || !emailOk || !passwordOk) {
      return;
    }

    setLoading(true);
    try {
      // P3-H1: email-confirmation callback needs a fresh intent.
      writeSignInIntent();
      const res = await syncEngine.signUpWithPassword(trimmedEmail, password, trimmedName);
      setLoading(false);

      if (res.error) {
        // F-10 (audit): generic copy, never the raw provider error
        // (user enumeration) — same rationale as LoginScreen.
        setError(t('auth.createFailed'));
        toast.error(t('auth.createFailed'), t('auth.signUpFailed'));
      } else {
        if (res.requiresEmailVerification) {
          toast.info(
            t('auth.verifyMsg'),
            t('auth.verifyTitle')
          );
        } else {
          toast.success(t('auth.createdMsg'), t('auth.welcomeTitle'));
        }
        onSuccess(trimmedName, trimmedEmail);
      }
    } catch (err: any) {
      setLoading(false);
      // F-10: generic copy even here — never a raw thrown message.
      setError(t('auth.createFailed'));
    }
  };

  return (
    <div className="min-h-screen w-full bg-bg-primary text-text-primary flex flex-col justify-between p-6 sm:p-8 animate-fade-in">
      {/* Top Navigation Row */}
      <div className="w-full max-w-md mx-auto pt-2 flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          aria-label={t('auth.goBack')}
          className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-full bg-bg-card border border-border flex items-center justify-center text-text-primary hover:bg-bg-primary active:scale-95 transition-all shadow-2xs cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5 text-text-primary" />
        </button>
        <span className="text-xs font-semibold tracking-wider text-text-muted uppercase">
          ASCEND
        </span>
        <div className="w-10 h-10" aria-hidden="true" />
      </div>

      {/* Main Elevated Form Card */}
      <div className="w-full max-w-md mx-auto my-auto py-4">
        {/* QA-hardening R16: the same ASCEND logo mark the Login
            screen carries (audit phase 5, task 5.1(l)) — a brand
            asset with fixed colors, added above the card so both
            auth screens open identically. */}
        {/* PERF-12: 128px variants (displayed at 64px). P2-P6: the
            full-size PNG fallback (72 KB) is gone — WebP + 128px PNG
            cover every WebView/browser this ships to. */}
        <picture className="block">
          <source srcSet="/ascend-logo-128.webp" type="image/webp" />
          <img
            src="/ascend-logo-128.png"
            alt="ASCEND"
            width={64}
            height={64}
            className="w-16 h-16 mx-auto mb-5 rounded-2xl shadow-sm"
          />
        </picture>
        <div className="bg-bg-card rounded-2xl p-6 sm:p-8 border border-border shadow-xs space-y-6">
          {/* Header */}
          <div className="text-left space-y-1">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-text-primary tracking-tight">
              {t('auth.createTitle')}
            </h1>
            <p className="text-sm text-text-muted">
              {t('auth.createSubtitle')}
            </p>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2.5 animate-shake">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="leading-snug">{error}</span>
            </div>
          )}

          {/* Form — noValidate (R16): inline errors, never native bubbles. */}
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {/* Full Name */}
            <div>
              <label htmlFor="create-full-name" className="block text-xs font-semibold text-text-primary mb-1.5">
                {t('auth.fullName')}
              </label>
              <input
                id="create-full-name"
                type="text"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                onBlur={() => checkField('name')}
                placeholder={t('auth.namePlaceholder')}
                aria-invalid={fieldErrors.name ? true : undefined}
                aria-describedby={fieldErrors.name ? 'create-name-error' : undefined}
                className="w-full px-4 py-3 rounded-xl bg-bg-card border border-border focus:border-accent focus:ring-1 focus:ring-accent text-sm text-text-primary placeholder:text-text-muted/60 outline-none transition"
              />
              {fieldErrors.name && (
                <p id="create-name-error" role="alert" className="mt-1.5 text-xs text-red-800 dark:text-red-300">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* Email */}
            <div>
              <label htmlFor="create-email" className="block text-xs font-semibold text-text-primary mb-1.5">
                {t('auth.email')}
              </label>
              <input
                id="create-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => checkField('email')}
                placeholder="you@email.com"
                aria-invalid={fieldErrors.email ? true : undefined}
                aria-describedby={fieldErrors.email ? 'create-email-error' : undefined}
                className="w-full px-4 py-3 rounded-xl bg-bg-card border border-border focus:border-accent focus:ring-1 focus:ring-accent text-sm text-text-primary placeholder:text-text-muted/60 outline-none transition"
              />
              {fieldErrors.email && (
                <p id="create-email-error" role="alert" className="mt-1.5 text-xs text-red-800 dark:text-red-300">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            {/* Password */}
            <div>
              <label htmlFor="create-password" className="block text-xs font-semibold text-text-primary mb-1.5">
                {t('auth.password')}
              </label>
              <div className="relative">
                <input
                  id="create-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={() => checkField('password')}
                  placeholder="At least 8 characters"
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby={fieldErrors.password ? 'create-password-error' : undefined}
                  className="w-full pl-4 pr-11 py-3 rounded-xl bg-bg-card border border-border focus:border-accent focus:ring-1 focus:ring-accent text-sm text-text-primary placeholder:text-text-muted/60 outline-none transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center cursor-pointer transition"
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {/* Password rule shown before submit, not only after
                  failure; on error the alert replaces the hint (R16). */}
              {fieldErrors.password ? (
                <p id="create-password-error" role="alert" className="mt-1.5 text-xs text-red-800 dark:text-red-300">
                  {fieldErrors.password}
                </p>
              ) : (
                <p className="mt-1.5 text-xs text-text-muted">{t('auth.passwordLength')}</p>
              )}
            </div>

            {/* Primary Action Button */}
            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 px-6 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim active:scale-[0.99] text-accent-on font-semibold text-sm transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:bg-bg-secondary disabled:text-text-muted disabled:border-border disabled:shadow-none disabled:opacity-100"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span>{t('auth.creating')}</span>
                </>
              ) : (
                t('auth.createTitle')
              )}
            </button>
          </form>

          {/* Social Auth (Google) */}
          <SocialAuthButtons />

          {/* Footer Link */}
          <div className="pt-2 text-center">
            <p className="text-xs text-text-muted">
              {t('auth.alreadyHave')}{' '}
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="font-semibold text-accent hover:underline cursor-pointer"
              >
                {t('auth.logIn')}
              </button>
            </p>
          </div>
        </div>
      </div>

      {/* Bottom spacer for balance */}
      <div className="w-full max-w-md mx-auto pb-2" aria-hidden="true" />
    </div>
  );
}
