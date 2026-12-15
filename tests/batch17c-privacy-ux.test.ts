/**
 * Batch 17 cluster C — Phase-3 persona round-2 privacy/UX findings:
 *  P4-M2A archive-restore drops coach-chat/Form Coach (MEDIUM)
 *  P4-G2L barcode label-scan photo to AI without disclosure (MEDIUM)
 *  LOWs: empty-chat restore resurrection + export-all scope,
 *  GA cookie survives revoke/wipe, post-workout auto-fetch before
 *  disclosure, revoke-before-loader race, inert silences live
 *  regions, persist banner over modal, legal-link leftovers,
 *  Data Safety table contradictions. (Settings theme grid was
 *  cluster B — pinned present here, not re-implemented.)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildFullBackup,
  restoreBackupSideData,
  purgeLocalAppData,
  COACH_CHAT_EXPORT_KEY,
  FORM_SESSIONS_EXPORT_KEY,
  AI_REPORTS_EXPORT_KEY,
} from '../src/lib/storage';
import { useStore } from '../src/lib/store';
import { useCoachChatStore } from '../src/lib/coach-chat-store';
import { aiNoticeMessageKey } from '../src/lib/ai-notices';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';
import {
  clearGaCookies,
  gaCookieClearStrings,
  setTelemetryConsent,
  telemetryConsentAcceptedSnippet,
  TELEMETRY_CONSENT_KEY,
} from '../src/lib/telemetry';
import { legalPageHref } from '../src/lib/legal';
import {
  applyModalBackgroundInert,
  type InertibleElement,
} from '../src/lib/use-modal-a11y';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
  };
}

let storage: ReturnType<typeof memoryStorage>;

function installDom() {
  storage = memoryStorage();
  (globalThis as any).window = globalThis;
  (globalThis as any).localStorage = storage;
  (globalThis as any).location = {
    hostname: 'ascendtonext.vercel.app',
    pathname: '/settings',
    origin: 'https://ascendtonext.vercel.app',
  };
  (globalThis as any).dispatchEvent = () => true;
}

function seedStore() {
  useStore.setState({
    profile: { id: 'u-17c', name: 'Meera' },
    workouts: [{ id: 'w1', date: '2026-12-01', exercises: [] }],
    meals: [],
    plannedWorkouts: [],
    prs: [],
    bodyMetrics: [],
    prTargets: {},
    macroGoals: null,
    progressPhotos: [],
  } as never);
}

function setDiskChat(contents: string[]) {
  storage.setItem(
    COACH_CHAT_EXPORT_KEY,
    JSON.stringify({
      state: {
        messages: contents.map((content, i) => ({
          id: `m${i}`,
          role: i % 2 ? 'assistant' : 'user',
          content,
        })),
        dailyLeft: 3,
        dailyLeftDate: '2026-12-15',
      },
      version: 1,
    }),
  );
}

function diskChatContents(): string[] {
  const raw = storage.getItem(COACH_CHAT_EXPORT_KEY);
  if (!raw) return [];
  return JSON.parse(raw).state.messages.map((m: any) => m.content);
}

beforeEach(() => {
  installDom();
  seedStore();
  useCoachChatStore.setState({ messages: [], dailyLeft: null, dailyLeftDate: null });
});

afterEach(() => {
  delete (globalThis as any).window;
  delete (globalThis as any).localStorage;
  delete (globalThis as any).location;
  delete (globalThis as any).document;
});

// ─── P4-M2A: archive-restore restores coach chat + Form Coach ───────────────

describe('P4-M2A archive-restore', () => {
  it('archive creation includes chat/form/reports; restore replaces current with archived', () => {
    setDiskChat(['archived question', 'archived answer']);
    storage.setItem(
      FORM_SESSIONS_EXPORT_KEY,
      JSON.stringify([{ id: 'fs-archived', exercise: 'Squat' }]),
    );
    storage.setItem(
      AI_REPORTS_EXPORT_KEY,
      JSON.stringify([{ id: 'rep-archived', reason: 'other' }]),
    );

    expect(useStore.getState().archiveRetainedHistory()).toBe(true);
    const archived = JSON.parse(storage.getItem('ascend_archived_history')!)
      .archives[0];
    expect(archived.coachChat.messages).toHaveLength(2);
    expect(archived.formCoachSessions).toHaveLength(1);
    expect(archived.aiReports).toHaveLength(1);

    // Current device state moves on after the archive.
    setDiskChat(['current question']);
    useCoachChatStore.setState({
      messages: [{ id: 'c1', role: 'user', content: 'current question' }] as never,
    });
    storage.setItem(FORM_SESSIONS_EXPORT_KEY, JSON.stringify([{ id: 'fs-current' }]));
    storage.setItem(AI_REPORTS_EXPORT_KEY, JSON.stringify([{ id: 'rep-current' }]));

    expect(useStore.getState().restoreArchivedHistory()).toBe(true);
    expect(diskChatContents()).toEqual(['archived question', 'archived answer']);
    // In-memory thread synced too — no resurrection on next persist.
    expect(useCoachChatStore.getState().messages.map((m) => m.content)).toEqual([
      'archived question',
      'archived answer',
    ]);
    expect(JSON.parse(storage.getItem(FORM_SESSIONS_EXPORT_KEY)!)).toEqual([
      { id: 'fs-archived', exercise: 'Squat' },
    ]);
    expect(JSON.parse(storage.getItem(AI_REPORTS_EXPORT_KEY)!)).toEqual([
      { id: 'rep-archived', reason: 'other' },
    ]);
  });

  it('empty archived chat replaces current (no resurrection)', () => {
    setDiskChat([]);
    storage.setItem(FORM_SESSIONS_EXPORT_KEY, '[]');
    expect(useStore.getState().archiveRetainedHistory()).toBe(true);
    const archived = JSON.parse(storage.getItem('ascend_archived_history')!)
      .archives[0];
    // Explicit empty slices are in the archive, not omitted.
    expect(archived.coachChat).toEqual({ messages: [] });
    expect(archived.formCoachSessions).toEqual([]);

    setDiskChat(['deleted-then-restored?']);
    storage.setItem(FORM_SESSIONS_EXPORT_KEY, JSON.stringify([{ id: 'fs-x' }]));
    expect(useStore.getState().restoreArchivedHistory()).toBe(true);
    expect(diskChatContents()).toEqual([]);
    expect(useCoachChatStore.getState().messages).toEqual([]);
    expect(JSON.parse(storage.getItem(FORM_SESSIONS_EXPORT_KEY)!)).toEqual([]);
  });
});

// ─── LOW: empty-slice export/restore + export-all scope ─────────────────────

describe('empty backup slices + export scope', () => {
  it('buildFullBackup always carries explicit coach/form/report slices', () => {
    const backup = buildFullBackup({ profile: { id: 'x' } } as never);
    expect(backup.coachChat).toEqual({ messages: [] });
    expect(backup.formCoachSessions).toEqual([]);
    expect(backup.aiReports).toEqual([]);
  });

  it('restore replaces when key present even if empty; absent key keeps current', () => {
    setDiskChat(['keep me']);
    storage.setItem(FORM_SESSIONS_EXPORT_KEY, JSON.stringify([{ id: 'fs-keep' }]));
    storage.setItem(AI_REPORTS_EXPORT_KEY, JSON.stringify([{ id: 'rep-keep' }]));

    // Absent keys (old backup): current data untouched.
    expect(restoreBackupSideData({})).toBe(true);
    expect(diskChatContents()).toEqual(['keep me']);

    // Present-but-empty keys: replace with empty.
    expect(
      restoreBackupSideData({
        coachChat: { messages: [] },
        formCoachSessions: [],
        aiReports: [],
      }),
    ).toBe(true);
    expect(diskChatContents()).toEqual([]);
    expect(JSON.parse(storage.getItem(FORM_SESSIONS_EXPORT_KEY)!)).toEqual([]);
    expect(JSON.parse(storage.getItem(AI_REPORTS_EXPORT_KEY)!)).toEqual([]);
  });

  it('AI-report log round-trips through export + restore, sanitized', () => {
    storage.setItem(
      AI_REPORTS_EXPORT_KEY,
      JSON.stringify([{ id: 'rep-1', reason: 'unsafe_exercise', token: 'secret' }]),
    );
    const backup = buildFullBackup({ profile: { id: 'x' } } as never);
    expect(backup.aiReports).toHaveLength(1);
    expect(JSON.stringify(backup.aiReports)).not.toContain('secret');

    storage.setItem(AI_REPORTS_EXPORT_KEY, '[]');
    expect(restoreBackupSideData({ aiReports: backup.aiReports })).toBe(true);
    expect(JSON.parse(storage.getItem(AI_REPORTS_EXPORT_KEY)!)[0].id).toBe('rep-1');
  });

  it('export copy states exact scope incl. archived-generation exclusion (en+hi+privacy)', () => {
    expect(en['settings.exportJsonHint']).toContain('Archived Start-fresh generations');
    expect(en['settings.exportJsonHint']).toContain('not in the file');
    expect(en['settings.exportJsonHint']).toContain('AI-report log');
    expect(hi['settings.exportJsonHint']).toContain('Start-fresh');
    expect(hi['settings.exportJsonHint']).toContain('AI-रिपोर्ट लॉग');
    const privacy = read('src/app/privacy/page.tsx');
    expect(privacy).not.toContain('export all of your local data');
    expect(privacy).toContain('Archived Start-fresh generations are not in the backup file');
    expect(privacy).toContain('AI-report log');
  });
});

// ─── P4-G2L: label-scan disclosure ──────────────────────────────────────────

describe('P4-G2L label-scan AI notice', () => {
  it('label-scan is a covered AiFeature with en+hi copy', () => {
    expect(aiNoticeMessageKey('label-scan')).toBe('aiNotice.labelScan');
    expect(en['aiNotice.labelScan']).toContain('Groq');
    expect(en['aiNotice.labelScan']).toContain('OpenRouter');
    expect(hi['aiNotice.labelScan']).toContain('Groq');
    expect(hi['aiNotice.labelScan']).not.toBe(en['aiNotice.labelScan']);
    const notices = read('src/lib/ai-notices.ts');
    expect(notices).toContain("'label-scan'");
  });

  it('banner renders on the label-scan surface before the scan button', () => {
    const src = read('src/components/BarcodeScannerModal.tsx');
    const banner = src.indexOf('<AiNoticeBanner feature="label-scan" />');
    const scanButton = src.indexOf('labelInputRef.current?.click()');
    expect(banner).toBeGreaterThan(-1);
    expect(scanButton).toBeGreaterThan(banner);
  });
});

// ─── LOW: GA cookies on revoke / wipe ───────────────────────────────────────

describe('GA cookie clearing', () => {
  it('builds expiry strings for _ga/_gid/_gat variants across domain/path variants', () => {
    const strings = gaCookieClearStrings(
      '_ga=GA1.1.123; _ga_ABC123=GS1.1.456; _gid=GA1.1.789; _gat=1; session=keep',
      'ascendtonext.vercel.app',
      '/settings/data',
    );
    const names = new Set(strings.map((s) => s.split('=')[0]));
    expect(names).toEqual(new Set(['_ga', '_ga_ABC123', '_gid', '_gat']));
    expect(strings.some((s) => s.startsWith('_ga=;') && s.includes('path=/;'))).toBe(true);
    expect(strings.some((s) => s.includes('domain=.ascendtonext.vercel.app'))).toBe(true);
    expect(strings.some((s) => s.includes('domain=.vercel.app'))).toBe(true);
    expect(strings.some((s) => s.includes('path=/settings'))).toBe(true);
    expect(strings.every((s) => s.includes('max-age=0'))).toBe(true);
    expect(gaCookieClearStrings('session=keep', 'example.com', '/')).toEqual([]);
  });

  function fakeDocument(cookie: string) {
    const assigned: string[] = [];
    const doc: any = { assigned };
    Object.defineProperty(doc, 'cookie', {
      get: () => cookie,
      set: (v: string) => assigned.push(v),
    });
    (globalThis as any).document = doc;
    return assigned;
  }

  it('revoke (declined) expires GA cookies', () => {
    const assigned = fakeDocument('_ga=GA1.1.123; _gid=GA1.1.789');
    storage.setItem(TELEMETRY_CONSENT_KEY, 'accepted');
    setTelemetryConsent('declined');
    expect(assigned.some((s) => s.startsWith('_ga=;'))).toBe(true);
    expect(assigned.some((s) => s.startsWith('_gid=;'))).toBe(true);
  });

  it('deletion wipe (purgeLocalAppData) expires GA cookies', () => {
    const assigned = fakeDocument('_ga=GA1.1.123; _gat_gtag=1');
    storage.setItem('ascend_store', '{}');
    purgeLocalAppData();
    expect(assigned.some((s) => s.startsWith('_ga=;'))).toBe(true);
    expect(assigned.some((s) => s.startsWith('_gat_gtag=;'))).toBe(true);
    expect(storage.getItem('ascend_store')).toBeNull();
  });

  it('clearGaCookies is a guarded no-op without a document', () => {
    delete (globalThis as any).document;
    expect(clearGaCookies()).toEqual([]);
  });
});

// ─── LOW: post-workout gate + revoke-before-loader race ─────────────────────

describe('post-workout disclosure gate', () => {
  it('fetch is gated on acknowledgement; returning users pass via hasSeen', () => {
    const src = read('src/components/PostWorkoutTakeModal.tsx');
    expect(src).toContain("hasSeenAiNotice('post-workout-take')");
    expect(src).toContain('noticeAcknowledged');
    expect(src).toContain('onAcknowledge={() => setNoticeAcknowledged(true)}');
    // The gate check precedes the fetch call in the effect.
    expect(src.indexOf('!noticeAcknowledged')).toBeLessThan(
      src.indexOf('fetchPostWorkoutTake('),
    );
    const banner = read('src/components/AiNoticeBanner.tsx');
    expect(banner).toContain('onAcknowledge?.()');
  });
});

describe('revoke-before-loader race', () => {
  it('consent snippet evaluates against live storage', () => {
    const snippet = telemetryConsentAcceptedSnippet();
    expect(snippet).toContain(TELEMETRY_CONSENT_KEY);
    storage.setItem(TELEMETRY_CONSENT_KEY, 'declined');
    // eslint-disable-next-line no-eval
    expect(eval(snippet)).toBe(false);
    storage.setItem(TELEMETRY_CONSENT_KEY, 'accepted');
    // eslint-disable-next-line no-eval
    expect(eval(snippet)).toBe(true);
    storage.removeItem(TELEMETRY_CONSENT_KEY);
    // eslint-disable-next-line no-eval
    expect(eval(snippet)).toBe(false);
  });

  it('every loader in TelemetryProvider re-checks consent before initializing', () => {
    const src = read('src/components/TelemetryProvider.tsx');
    // GA + Clarity + Sentry loaders each embed the snippet guard.
    expect(src.match(/telemetryConsentAcceptedSnippet\(\)/g)).toHaveLength(3);
    // No bare external loader src remains (Sentry/gtag auto-init).
    expect(src).not.toContain('src={sentryUrl}');
    expect(src).not.toMatch(/<Script\s+src=/);
  });
});

// ─── LOW: inert live regions + persist banner ───────────────────────────────

type FakeEl = InertibleElement & {
  name: string;
  attrs: Map<string, string>;
  children: FakeEl[];
  parentElement: FakeEl | null;
  inert: boolean;
};

function fakeEl(name: string, tagName = 'DIV'): FakeEl {
  const el: FakeEl = {
    name,
    tagName,
    attrs: new Map(),
    children: [],
    parentElement: null,
    inert: false,
    getAttribute: (n) => (el.attrs.has(n) ? (el.attrs.get(n) as string) : null),
    setAttribute: (n, v) => void el.attrs.set(n, v),
    removeAttribute: (n) => void el.attrs.delete(n),
    hasAttribute: (n) => el.attrs.has(n),
  };
  return el;
}

function append(parent: FakeEl, ...kids: FakeEl[]): FakeEl {
  for (const kid of kids) {
    kid.parentElement = parent;
    parent.children.push(kid);
  }
  return parent;
}

describe('inert walk live-region exemption', () => {
  it('rest-timer/offline live regions stay live; background around them locks', () => {
    const body = fakeEl('body', 'BODY');
    const main = fakeEl('main');
    const restWrap = fakeEl('restWrap');
    const restLive = fakeEl('restLive', 'SPAN');
    restLive.attrs.set('aria-live', 'polite');
    const restButton = fakeEl('restButton', 'BUTTON');
    append(restWrap, restLive, restButton);
    const offline = fakeEl('offline', 'ASIDE');
    offline.attrs.set('role', 'status');
    offline.attrs.set('aria-live', 'polite');
    const pageButton = fakeEl('pageButton', 'BUTTON');
    append(main, restWrap, offline, pageButton);
    const modal = fakeEl('modal');
    append(body, main, modal);
    modal.ownerDocument = { body };

    const release = applyModalBackgroundInert(modal);
    // Live regions + their ancestors: never inert/aria-hidden.
    for (const el of [main, restWrap, restLive, offline]) {
      expect(el.inert, el.name).toBe(false);
      expect(el.attrs.has('aria-hidden'), el.name).toBe(false);
    }
    // Everything else in the background: locked.
    for (const el of [restButton, pageButton]) {
      expect(el.inert, el.name).toBe(true);
      expect(el.attrs.get('aria-hidden'), el.name).toBe('true');
    }
    release();
    expect(pageButton.inert).toBe(false);
    expect(pageButton.attrs.has('aria-hidden')).toBe(false);
  });

  it('persist banner (role=alert) is exempt; surface pins z-above-modal + exempt marker', () => {
    const body = fakeEl('body', 'BODY');
    const banner = fakeEl('banner');
    banner.attrs.set('role', 'alert');
    banner.attrs.set('data-inert-exempt', 'true');
    const dismiss = fakeEl('dismiss', 'BUTTON');
    append(banner, dismiss);
    const main = fakeEl('main');
    const modal = fakeEl('modal');
    append(body, banner, main, modal);
    modal.ownerDocument = { body };

    const release = applyModalBackgroundInert(modal);
    expect(banner.inert).toBe(false);
    expect(banner.attrs.has('aria-hidden')).toBe(false);
    expect(dismiss.inert).toBe(false);
    expect(main.inert).toBe(true);
    release();

    const src = read('src/components/ui/PersistHealthBanner.tsx');
    expect(src).toContain('data-inert-exempt="true"');
    expect(src).toContain('z-[119]');
    expect(src).toContain('role="alert"');
  });
});

// ─── LOW: legal links + Data Safety + theme grid (B) ────────────────────────

describe('legal-link leftovers', () => {
  it('FAQ, LegalUpdateBanner, DeleteAccountView use legalPageHref', () => {
    const settings = read('src/components/SettingsView.tsx');
    expect(settings).toContain('legalPageHref(item.link.href, API_BASE_URL)');
    for (const file of [
      'src/components/LegalUpdateBanner.tsx',
      'src/components/DeleteAccountView.tsx',
    ]) {
      const src = read(file);
      expect(src, file).toContain("legalPageHref('/privacy', API_BASE_URL)");
      expect(src, file).not.toContain('href="/privacy"');
    }
    // Web stays relative; native (API base baked) goes absolute.
    expect(legalPageHref('/privacy', '')).toBe('/privacy');
    expect(legalPageHref('/privacy', 'https://ascendtonext.vercel.app')).toBe(
      'https://ascendtonext.vercel.app/privacy',
    );
  });
});

describe('Data Safety table consistency', () => {
  it('Name/Email/Other info Shared answers match Resend + AI-context admissions', () => {
    const doc = read('PLAY_STORE_COMPLIANCE.md');
    const row = (prefix: string) =>
      doc.split('\n').find((l) => l.startsWith(`| ${prefix}`)) ?? '';
    expect(row('Name (Personal info)')).toContain('| Yes —');
    expect(row('Name (Personal info)')).toContain('Resend');
    expect(row('Name (Personal info)')).toContain('never sent to AI providers');
    expect(row('Email address (Personal info)')).toContain('| Yes —');
    expect(row('Email address (Personal info)')).toContain('Resend');
    expect(row('Other info (Personal info)')).toContain('| Yes —');
    expect(row('Other info (Personal info)')).toContain('AI training context');
    expect(row('Feedback messages')).toContain('| Yes —');
    // Paste-in guidance tells the owner to select Shared=Yes for them.
    expect(doc).toContain('answer **Shared = Yes**');
    expect(doc).toContain('Do not paste');
  });
});

describe('Settings theme grid (cluster B, pinned present)', () => {
  it('auto-fit grid replaces fixed grid-cols-3 in Settings theme picker', () => {
    const src = read('src/components/SettingsView.tsx');
    expect(src).toContain('grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))]');
  });
});
