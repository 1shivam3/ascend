'use client';

import React, { useState, useEffect, useReducer } from 'react';
import Link from 'next/link';
import {
  Dumbbell,
  ArrowLeft,
  Trash2,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Mail,
  Loader2,
  HardDrive,
  CloudOff,
  KeyRound,
  Send,
  UserCheck,
} from 'lucide-react';
import { apiFetch, API_BASE_URL } from '@/lib/api-client';
import { getSupabase } from '@/lib/supabase/client';
import { parseDeletionUrl } from '@/lib/deletion-url';
import { markLoggedOut, LOGGED_OUT_LATCH_KEY } from '@/lib/logged-out-latch';
import { useStore, PURGE_MARKER_KEY } from '@/lib/store';
import { useCoachChatStore, COACH_CHAT_STORAGE_KEY } from '@/lib/coach-chat-store';
import { cancelMainStorePersist } from '@/lib/debounced-persist';
import { PRESERVED_LOCAL_KEYS, purgeAppCaches } from '@/lib/storage';
import { TAB_LEADER_KEY } from '@/lib/tab-leader';
import { SUPPORT_EMAIL, legalPageHref } from '@/lib/legal';
import { localizedUserMessage } from '@/lib/user-error';
import { useTranslation } from '@/lib/i18n';

import {
  deletionFlowReducer,
  initialDeletionFlow,
  isTerminalStatus,
  type DeletionStatus,
} from '@/lib/deletion-flow';

export type { DeletionStatus } from '@/lib/deletion-flow';

/**
 * P2-F1: complete local wipe after account deletion.
 *
 * The old wipe removed keys while iterating localStorage by
 * index — every removal shifted the next key into the current
 * index, skipping every other ascend_/sb- key (progress photos,
 * archived history, the emergency snapshot that resurrects the
 * profile on boot, sync meta, auth tokens could all survive). It
 * also never cancelled the debounced persist (a write scheduled
 * <2s before deletion recreated ascend_store in full), never
 * reset in-memory state, wrote no purge marker (other tabs kept
 * the deleted user's state and rewrote it), and never purged
 * Cache Storage.
 *
 * This wipe reuses the canonical paths instead:
 *  1. cancelMainStorePersist — no pending debounced write may
 *     land after the wipe;
 *  2. clearAllData — in-memory fresh slate + purgeLocalAppData
 *     (collect-then-remove of every purgeable ascend_* key,
 *     cache purge, leader re-claim) + purge marker so other tabs
 *     converge and stale snapshot timers abort;
 *  3. coach-chat memory + its persisted key (its own store);
 *  4. collect-then-remove sweep for sb-* auth tokens and any
 *     ascend_* key written back during the wipe itself (e.g. the
 *     coach-chat persist) — with exactly three exceptions that
 *     are not user data and must survive for the wipe itself to
 *     hold: the purge marker (other tabs converge on it), the
 *     logged-out latch (blocks silent resurrection), and the
 *     tab-leader record (removing it reopens the B1b vacuum the
 *     re-claim just closed). PRESERVED_LOCAL_KEYS (backend config
 *     + theme) also survive, matching every other purge path;
 *  5. sessionStorage ascend_/sb- sweep, latch set, final persist
 *     cancel in case a subscriber scheduled a write mid-wipe.
 */
export function wipeLocalDataAfterAccountDeletion(): void {
  if (typeof window === 'undefined') return;
  try {
    cancelMainStorePersist();
    useStore.getState().clearAllData();
    try {
      useCoachChatStore.getState().clearCoachChat();
      localStorage.removeItem(COACH_CHAT_STORAGE_KEY);
    } catch {
      // Best-effort: the sweep below still removes the key.
    }
    const keep = new Set<string>([
      ...PRESERVED_LOCAL_KEYS,
      PURGE_MARKER_KEY,
      LOGGED_OUT_LATCH_KEY,
      TAB_LEADER_KEY,
    ]);
    // Collect BEFORE removing — removing while iterating by index
    // is the original P2-F1 skip bug.
    const localKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) localKeys.push(k);
    }
    for (const k of localKeys) {
      if ((k.startsWith('ascend_') || k.startsWith('sb-')) && !keep.has(k)) {
        try {
          localStorage.removeItem(k);
        } catch {
          // Best effort per key; one failure must not stop the rest.
        }
      }
    }
    try {
      const sessionKeys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k) sessionKeys.push(k);
      }
      for (const k of sessionKeys) {
        if (k.startsWith('ascend_') || k.startsWith('sb-')) {
          try {
            sessionStorage.removeItem(k);
          } catch {}
        }
      }
    } catch {
      // sessionStorage unavailable (private mode) — nothing to sweep.
    }
    // clearAllData's purge already fires this; call again so the
    // cache purge is explicit on this path even if that changes.
    void purgeAppCaches();
    markLoggedOut();
    cancelMainStorePersist();
  } catch {
    // Best-effort local wipe: server deletion already reported;
    // a storage failure here must not crash the result screen.
    try {
      markLoggedOut();
    } catch {}
  }
}

export interface DeleteAccountViewProps {
  initialStatus?: DeletionStatus;
  initialStatusDetails?: string | null;
  initialErrorMessage?: string | null;
  initialSessionUser?: { email: string; accessToken: string } | null;
  initialEmail?: string;
  initialVerificationToken?: string;
}

export function DeleteAccountView(props: DeleteAccountViewProps) {
  const { t, language } = useTranslation();
  const [email, setEmail] = useState<string>(props.initialEmail || '');
  const [verificationToken, setVerificationToken] = useState<string>(props.initialVerificationToken || '');
  const [confirmText, setConfirmText] = useState<string>('');
  // §34: status + session + messages are ONE machine
  // (lib/deletion-flow). The session check is an arm of the
  // state, not a parallel pair of session variables.
  const [flow, dispatch] = useReducer(
    deletionFlowReducer,
    undefined as void,
    () =>
      initialDeletionFlow({
        status: props.initialStatus,
        errorMessage: props.initialErrorMessage,
        statusDetails: props.initialStatusDetails,
        sessionUser: props.initialSessionUser,
      }),
  );
  const status = flow.status;
  const errorMessage = flow.errorMessage;
  const statusDetails = flow.statusDetails;
  const sessionUser =
    flow.session.kind === 'signed-in' ? flow.session : null;

  // 1. Detect existing Supabase session & URL query parameters on mount
  useEffect(() => {
    let mounted = true;

    async function checkAuthAndUrl() {
      // Check for token in the URL fragment ONLY (#token=...&email=...).
      // URI fragments are never transmitted to server/edge hosting logs,
      // ensuring zero hosting log leakage. Gauntlet SEC-06: the old
      // query-string fallback (?token=...&email=...) defeated this design
      // — query strings ARE sent to the server and land in access logs —
      // so it is removed outright. Links carry the token in the
      // fragment (see deletion-mailer); query links simply do not work.
      if (typeof window !== 'undefined') {
        const { token: urlToken, email: urlEmail } = parseDeletionUrl(window.location.href);

        if (urlEmail) {
          setEmail(urlEmail.trim().toLowerCase());
        }
        if (urlToken) {
          setVerificationToken(urlToken.trim());
        }

        // Immediately scrub sensitive token from browser address bar, hash, and history to prevent leakage
        if ((urlToken || urlEmail || window.location.hash) && window.history?.replaceState) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      }

      // Check for active Supabase session
      let resolvedUser: { email: string; accessToken: string } | null = null;
      try {
        const supabase = getSupabase();
        if (supabase) {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.user && session.access_token) {
            resolvedUser = {
              email: session.user.email || '',
              accessToken: session.access_token,
            };
          }
        }
      } catch {
        // Non-blocking — resolves as signed-out below.
      } finally {
        if (mounted) {
          dispatch({ type: 'session-resolved', user: resolvedUser });
          if (resolvedUser?.email) {
            setEmail(resolvedUser.email);
          }
        }
      }
    }

    checkAuthAndUrl();
    return () => {
      mounted = false;
    };
  }, []);

  // 2. Request a time-limited single-use verification link/token
  const handleRequestToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      // §34: validation goes through the machine now, so the
      // message actually renders (before, it was set on a state
      // the error panel never read without status 'error').
      dispatch({ type: 'invalid', message: t('del.emailRequired') });
      return;
    }

    dispatch({ type: 'request-token' });

    try {
      const res = await apiFetch('/api/auth/delete-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'request_verification',
          email: email.trim().toLowerCase(),
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        dispatch({
          type: 'token-sent',
          details: data?.message || t('del.linkSent'),
        });
        if (data.debugToken) {
          setVerificationToken(data.debugToken);
        }
      } else {
        dispatch({
          type: 'request-failed',
          message: data?.message || t('del.linkFail'),
        });
      }
    } catch (err: any) {
      // QA4-016: sanitize — raw fetch errors don't belong in the UI.
      dispatch({
        type: 'request-failed',
        message: localizedUserMessage(t, language, err, 'generic'),
      });
    }
  };

  // 3. Submit account deletion
  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      dispatch({ type: 'invalid', message: t('del.emailReq2') });
      return;
    }

    if (confirmText.trim().toUpperCase() !== 'DELETE') {
      dispatch({ type: 'invalid', message: t('del.typeDeleteError') });
      return;
    }

    // Require either a signed-in session OR a verification token
    if (!sessionUser && !verificationToken.trim()) {
      dispatch({ type: 'invalid', message: t('del.tokenRequired') });
      return;
    }

    dispatch({ type: 'delete' });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (sessionUser?.accessToken) {
        headers['Authorization'] = `Bearer ${sessionUser.accessToken}`;
      }

      const res = await apiFetch('/api/auth/delete-account', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          token: verificationToken.trim() || undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));

      // Requirement 5: Accurately report complete, partial, and failed deletion
      if (res.status === 200 && data.cloudDeleted === true) {
        dispatch({
          type: 'delete-complete',
          details: data?.message || t('del.purgedMsg'),
        });
        wipeLocalData();
      } else if (
        res.status === 200 &&
        data.cloudDeleted === false &&
        data.message?.includes('Cloud deletion skipped')
      ) {
        dispatch({
          type: 'delete-skipped',
          details: data.message || t('del.skippedMsg'),
        });
        wipeLocalData();
      } else if (res.status === 207 || (data.cloudDeleted === false && data.authPurged)) {
        dispatch({
          type: 'delete-partial',
          details:
            data?.message ||
            `Partial deletion: Your login credentials and authentication account were purged, but some database records could not be fully cleared. Please contact ${SUPPORT_EMAIL} for manual verification.`,
        });
        wipeLocalData();
      } else {
        dispatch({
          type: 'delete-failed',
          message: data?.message || t('del.failMsg'),
        });
      }
    } catch (err: any) {
      // QA4-016: sanitize raw errors; keep the support path in the copy.
      dispatch({
        type: 'delete-failed',
        message: `${localizedUserMessage(t, language, err, 'generic')} If it keeps happening, contact ${SUPPORT_EMAIL} for manual processing.`,
      });
    }
  };

  /** Wipes client-side cache and tokens upon deletion (P2-F1). */
  const wipeLocalData = wipeLocalDataAfterAccountDeletion;

  return (
    <main
      id="main-content"
      className="min-h-screen bg-bg-primary text-text-primary px-4 py-8 max-w-xl mx-auto space-y-6"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/60 pb-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 group transition-transform active:scale-95"
        >
          <div className="size-8 rounded-lg bg-bg-secondary border border-border flex items-center justify-center text-accent">
            <Dumbbell className="size-4" />
          </div>
          <span className="text-lg font-black tracking-tight font-mono text-text-primary group-hover:text-accent-text transition-colors">
            ASCEND
          </span>
        </Link>

        <Link
          href="/"
          className="btn-secondary py-1.5 px-3 text-xs font-mono flex items-center gap-1.5"
        >
          <ArrowLeft className="size-3.5" />
          <span>{t('del.dashboard')}</span>
        </Link>
      </div>

      {/* Page Title */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-danger">
          <Trash2 className="size-6" />
          <h1 className="text-xl sm:text-2xl font-black font-mono tracking-tight">
            {t('del.title')}
          </h1>
        </div>
        <p className="text-xs text-text-muted font-mono">
          {t('del.compliance')}
        </p>
      </div>

      {/* Transparency Guarantee Card */}
      <div className="p-4 rounded-xl bg-danger/10 border border-danger/30 text-xs font-mono space-y-2">
        <div className="flex items-center gap-2 font-bold text-sm text-danger">
          <ShieldAlert className="size-4" />
          <span>{t('del.policyTitle')}</span>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">
          {t('del.policyBody')}
        </p>
      </div>

      {/* What is deleted breakdown */}
      <div className="space-y-3 font-mono text-xs">
        <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
          <CloudOff className="size-4 text-accent" />
          {t('del.destroyedTitle')}
        </h2>
        <div className="p-3.5 rounded-xl bg-bg-secondary border border-border/70 space-y-2 text-xs text-text-secondary">
          <ul className="list-disc list-inside space-y-1.5">
            <li>
              <strong>{t('del.identityLead')}</strong> {t('del.identityBody')}
            </li>
            <li>
              <strong>{t('del.strengthLead')}</strong> {t('del.strengthBody')}
            </li>
            <li>
              <strong>{t('del.workoutLead')}</strong> {t('del.workoutBody')}
            </li>
            <li>
              <strong>{t('del.nutritionLead')}</strong> {t('del.nutritionBody')}
            </li>
            <li>
              <strong>{t('del.notifLead')}</strong> {t('del.notifBody')}
            </li>
            <li>
              <strong>{t('del.cacheLead')}</strong> {t('del.cacheBodyA')}{' '}
              <code className="text-text-primary bg-bg-primary px-1 py-0.5 rounded">localStorage</code>{' '}
              {t('del.cacheBodyB')}
            </li>
          </ul>
        </div>
      </div>

      {/* Method 1: In-App Instructions */}
      <div className="space-y-3 font-mono text-xs">
        <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
          <HardDrive className="size-4 text-accent" />
          {t('del.method1Title')}
        </h2>
        <div className="p-3.5 rounded-xl bg-bg-secondary border border-border/70 space-y-2 text-xs text-text-secondary">
          <p className="font-semibold text-text-primary">{t('del.method1Intro')}</p>
          <ol className="list-decimal list-inside space-y-1.5 pl-1">
            <li>
              {t('del.step1')}
            </li>
            <li>
              {t('del.step2')}
            </li>
            <li>
              {t('del.step3')}
            </li>
            <li>
              {t('del.step4')}
            </li>
          </ol>
        </div>
      </div>

      {/* Method 2: Web Deletion Portal */}
      <div className="space-y-3 font-mono text-xs">
        <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
          <Mail className="size-4 text-danger" />
          {t('del.method2Title')}
        </h2>
        <div className="p-4 rounded-xl bg-bg-secondary border border-border/70 space-y-4">
          <p className="text-xs text-text-secondary leading-relaxed">
            {t('del.method2Intro')}
          </p>

          {/* ACTIVE SESSION BADGE */}
          {flow.session.kind === 'signed-in' && sessionUser && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-400 text-xs flex items-center gap-2">
              <UserCheck className="size-4 shrink-0" />
              <span>
                {t('del.authedAs', { email: sessionUser.email })}
              </span>
            </div>
          )}

          {/* OUTCOME REPORTING (Requirement 5) */}
          {status === 'complete' && (
            <div
              data-testid="status-complete"
              className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-400 space-y-2"
            >
              <div className="flex items-center gap-2 font-bold text-xs">
                <CheckCircle2 className="size-4 shrink-0" />
                <span>{t('del.purgedTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed opacity-90">{statusDetails}</p>
              <div className="pt-2">
                <Link
                  href="/"
                  className="btn-primary inline-flex items-center gap-2 py-1.5 px-3 text-2xs font-mono"
                >
                  <ArrowLeft className="size-3" />
                  <span>{t('del.returnHome')}</span>
                </Link>
              </div>
            </div>
          )}

          {status === 'partial' && (
            <div
              data-testid="status-partial"
              className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-400 space-y-2"
            >
              <div className="flex items-center gap-2 font-bold text-xs">
                <AlertTriangle className="size-4 shrink-0" />
                <span>{t('del.partialTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed opacity-90">{statusDetails}</p>
              <div className="pt-1">
                <button
                  type="button"
                  data-testid="retry-cleanup-btn"
                  onClick={handleDeleteAccount}
                  className="btn-secondary py-1.5 px-3 text-xs font-mono font-bold"
                >
                  {t('del.resumeCleanup')}
                </button>
              </div>
              <p className="text-xs text-text-muted">
                {t('del.partialContactA')}{' '}
                <a href={`mailto:${SUPPORT_EMAIL}`} rel="noreferrer" className="underline font-mono">
                  {SUPPORT_EMAIL}
                </a>
                .
              </p>
            </div>
          )}

          {status === 'skipped' && (
            <div
              data-testid="status-skipped"
              className="p-3.5 rounded-lg bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-400 space-y-2"
            >
              <div className="flex items-center gap-2 font-bold text-xs">
                <CloudOff className="size-4 shrink-0" />
                <span>{t('del.skippedTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed opacity-90">{statusDetails}</p>
            </div>
          )}

          {!isTerminalStatus(status) && (
            <>
              {/* STEP 1: Request Verification Link (if not signed in and no token) */}
              {!sessionUser && !verificationToken && (
                <div className="p-3.5 rounded-lg bg-bg-primary border border-border space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-accent-text">
                    <KeyRound className="size-3.5" />
                    <span>{t('del.step1Title')}</span>
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    {t('del.step1Body')}
                  </p>
                  <form onSubmit={handleRequestToken} className="space-y-2.5">
                    <div>
                      <label
                        htmlFor="request-email"
                        className="block text-2xs uppercase tracking-wider font-bold text-text-muted mb-1"
                      >
                        {t('del.registeredEmail')}
                      </label>
                      <input
                        id="request-email"
                        type="email"
                        required
                        placeholder="athlete@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        disabled={status === 'requesting_token'}
                        className="w-full bg-bg-secondary border border-border rounded-lg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={status === 'requesting_token' || !email.trim()}
                      className="btn-secondary w-full py-2 px-3 text-xs font-mono font-bold flex items-center justify-center gap-2"
                    >
                      {status === 'requesting_token' ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" />
                          <span>{t('del.sendingLink')}</span>
                        </>
                      ) : (
                        <>
                          <Send className="size-3.5" />
                          <span>{t('del.sendLink')}</span>
                        </>
                      )}
                    </button>
                  </form>
                  {status === 'token_requested' && (
                    <div
                      data-testid="token-requested-banner"
                      className="p-2.5 rounded-lg bg-accent/10 border border-accent/30 text-accent-text text-xs"
                    >
                      {statusDetails}
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: Confirm Deletion */}
              <form onSubmit={handleDeleteAccount} className="space-y-3 pt-1">
                <div>
                  <label
                    htmlFor="deletion-email"
                    className="block text-2xs uppercase tracking-wider font-bold text-text-muted mb-1"
                  >
                    {t('del.accountEmail')}
                  </label>
                  <input
                    id="deletion-email"
                    type="email"
                    required
                    placeholder="athlete@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={status === 'deleting' || !!sessionUser}
                    className="w-full bg-bg-primary border border-border rounded-lg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-danger font-mono disabled:text-text-muted"
                  />
                </div>

                {!sessionUser && (
                  <div>
                    <label
                      htmlFor="deletion-token"
                      className="block text-2xs uppercase tracking-wider font-bold text-text-muted mb-1"
                    >
                      {t('del.tokenLabel')}
                    </label>
                    <input
                      id="deletion-token"
                      type="text"
                      placeholder="del_eyJ..."
                      value={verificationToken}
                      onChange={(e) => setVerificationToken(e.target.value)}
                      disabled={status === 'deleting'}
                      className="w-full bg-bg-primary border border-border rounded-lg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-danger font-mono disabled:text-text-muted"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="deletion-confirm"
                    className="block text-2xs uppercase tracking-wider font-bold text-text-muted mb-1"
                  >
                    {t('del.typeDelete')}
                  </label>
                  <input
                    id="deletion-confirm"
                    type="text"
                    required
                    placeholder="DELETE"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    disabled={status === 'deleting'}
                    className="w-full bg-bg-primary border border-border rounded-lg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-danger font-mono disabled:text-text-muted tracking-wider"
                  />
                </div>

                {status === 'error' && errorMessage && (
                  <div
                    data-testid="deletion-error"
                    className="p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2"
                  >
                    <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                    <span className="flex-1">{errorMessage}</span>
                    {/* §34: the explicit reset transition out of
                        'error' — back to the form, message cleared. */}
                    <button
                      type="button"
                      data-testid="deletion-error-reset"
                      onClick={() => dispatch({ type: 'reset' })}
                      className="shrink-0 font-bold underline underline-offset-2 cursor-pointer"
                    >
                      {t('perm.tryAgain')}
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={
                    status === 'deleting' ||
                    !email.trim() ||
                    confirmText.trim().toUpperCase() !== 'DELETE' ||
                    (!sessionUser && !verificationToken.trim())
                  }
                  className="btn-danger w-full py-2.5 px-4 text-xs font-mono font-bold flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  {status === 'deleting' ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      <span>{t('del.purging')}</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="size-3.5" />
                      <span>{t('del.deleteButton')}</span>
                    </>
                  )}
                </button>
              </form>
            </>
          )}

          <p className="text-xs text-text-muted">
            {t('del.manualHelpA')}{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="text-accent-text underline font-mono">
              {SUPPORT_EMAIL}
            </a>
            {t('del.manualHelpB')}
          </p>
        </div>
      </div>

      {/* Footer Links */}
      <div className="pt-4 border-t border-border/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
        {/* P4-G4L: absolute production URL on native, relative on web. */}
        <Link href={legalPageHref('/privacy', API_BASE_URL)} className="text-xs font-mono text-accent-text hover:underline">
          {t('del.viewPolicy')}
        </Link>
        <Link
          href="/"
          className="btn-primary inline-flex items-center justify-center gap-2 py-2 px-5 text-xs font-bold font-mono"
        >
          <ArrowLeft className="size-3.5" />
          <span>{t('del.backDashboard')}</span>
        </Link>
      </div>
    </main>
  );
}
