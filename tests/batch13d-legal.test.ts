/**
 * Batch 13D (pre-Play phase-2 legal findings P2-L2 / P2-L3 / P2-A1).
 *
 * P2-L2: privacy §1/§4 must enumerate exactly the user_state slices
 * that sync. The slice list is imported from sync.ts (read-only) so
 * adding a slice without updating the policy fails here.
 * P2-L3: form-check summaries reach AI coach-chat context and the
 * Form Coach model downloads on first use — both disclosed in the
 * policy and the first-use notices (en+hi), video still device-only.
 * P2-A1: PLAY_STORE_COMPLIANCE permissions table = complete merged
 * set, notifications note correct for native.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { USER_STATE_SLICE_KEYS } from '@/lib/supabase/sync';
import { LEGAL_VERSION, LEGAL_LAST_UPDATED } from '@/lib/legal';
import { shouldShowLegalUpdate } from '@/lib/legal-ack';
import { en } from '@/lib/i18n/en';
import { hi } from '@/lib/i18n/hi';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const privacy = read('src/app/privacy/page.tsx');
const compliance = read('PLAY_STORE_COMPLIANCE.md');

/** §1 cloud-sync bullet and §4 Health & Fitness paragraph, isolated. */
const section1Cloud = privacy.slice(
  privacy.indexOf('Optional Cloud Sync'),
  privacy.indexOf('Optional Push Notifications')
);
const section4Health = privacy.slice(
  privacy.indexOf('Health &amp; Fitness'),
  privacy.indexOf('Device &amp; Other Identifiers')
);

/**
 * Plain-language phrase per slice, as written in §1 / §4. A new
 * slice key with no entry here fails the first test until the
 * policy copy (and this map) is updated — that is the point.
 */
const SLICE_PHRASES: Record<string, { s1: string; s4: string }> = {
  macroGoals: { s1: 'macro goals', s4: 'macro goals' },
  weeklySchedule: { s1: 'weekly training schedule', s4: 'weekly training schedule' },
  waterLogs: { s1: 'water logs', s4: 'water, creatine, and gym-attendance logs' },
  creatineLogs: { s1: 'creatine logs', s4: 'water, creatine, and gym-attendance logs' },
  gymLogs: { s1: 'gym-attendance logs', s4: 'water, creatine, and gym-attendance logs' },
  xp: { s1: 'XP state', s4: 'XP and streak state' },
  streak: { s1: 'streak state', s4: 'XP and streak state' },
  challenges: { s1: 'monthly challenges', s4: 'monthly challenges' },
  friendChallenges: { s1: 'friend challenges (including the creator and participant names and scores', s4: 'friend challenges (including entered names and scores)' },
  runProgram: { s1: 'Couch to 5K run-program enrollment', s4: 'Couch to 5K run-program enrollment' },
  dailyCheckins: { s1: 'daily check-ins (sleep, soreness, and energy ratings)', s4: 'daily check-ins' },
  customFoods: { s1: 'custom foods', s4: 'custom and favourite foods' },
  favoriteFoods: { s1: 'favourite foods', s4: 'custom and favourite foods' },
  prTargets: { s1: 'PR targets', s4: 'PR targets' },
  trainingProfile: { s1: 'training profile (goal, experience level', s4: 'training profile (including injuries or limitations you entered)' },
  weeklyReviews: { s1: 'weekly reviews', s4: 'weekly reviews' },
  goals: { s1: 'your selected goals', s4: 'selected goals' },
  coach: { s1: 'coach state (readiness-score history', s4: 'coach state (readiness history' },
};

describe('P2-L2: privacy enumerates exactly the synced user_state slices', () => {
  it('every slice key has a policy phrase (new slices fail until disclosed)', () => {
    expect(USER_STATE_SLICE_KEYS).toHaveLength(18);
    for (const key of USER_STATE_SLICE_KEYS) {
      expect(SLICE_PHRASES[key], `no privacy phrase mapped for slice ${key}`).toBeDefined();
    }
    expect(Object.keys(SLICE_PHRASES)).toHaveLength(USER_STATE_SLICE_KEYS.length);
  });

  it('§1 cloud bullet names all 18 slices + deletion markers', () => {
    expect(section1Cloud).toContain('exactly these 18 items');
    for (const key of USER_STATE_SLICE_KEYS) {
      expect(section1Cloud, `§1 missing ${key}`).toContain(SLICE_PHRASES[key].s1);
    }
    expect(section1Cloud).toContain('injuries or limitations you entered');
    expect(section1Cloud).toContain('deletion markers');
    expect(section1Cloud).toContain('record identifiers with deletion timestamps');
  });

  it('§4 Health & Fitness names all 18 slices + deletion markers', () => {
    expect(section4Health).toContain('the 18 app-state items listed in Section 1');
    for (const key of USER_STATE_SLICE_KEYS) {
      expect(section4Health, `§4 missing ${key}`).toContain(SLICE_PHRASES[key].s4);
    }
    expect(section4Health).toContain('deletion markers (record identifiers with deletion timestamps)');
  });

  it('compliance + README mirror the slice enumeration', () => {
    for (const doc of [compliance, read('README.md')]) {
      expect(doc).toContain('18');
      expect(doc).toContain('friend challenges');
      expect(doc).toContain('training profile');
      expect(doc).toContain('deletion markers');
    }
  });
});

describe('P2-L3: form-check summaries + model download disclosed', () => {
  it('privacy §1 no longer claims results simply stay in local storage', () => {
    expect(privacy).not.toContain(
      'Only the measured results (rep counts and joint angles) are kept'
    );
    expect(privacy).toContain('summary lines from your recent form checks are included');
    expect(privacy).toContain('one-line form-check summary may appear in your weekly review');
    expect(privacy).toContain('downloads its analysis model (about 28 MB)');
    expect(privacy).toContain('the video is never uploaded');
  });

  it('privacy §2 AI context list includes form-check summaries', () => {
    const section2 = privacy.slice(
      privacy.indexOf('2. Generative Athletic Intelligence'),
      privacy.indexOf('3. Device Hardware Permissions')
    );
    expect(section2).toContain('form-check summaries if you have them');
    expect(section2).toContain('summary lines from your recent form checks');
    expect(section2).toContain('never the video');
  });

  it('Guest Mode traffic sentence covers the model download', () => {
    expect(privacy).toContain('one-time Form Coach analysis-model download');
  });

  it('first-use notices disclose it in en+hi (parity)', () => {
    expect(en['aiNotice.coachChat']).toContain('form-check summaries');
    expect(en['aiNotice.coachChat']).toContain('never the video');
    expect(hi['aiNotice.coachChat']).toContain('फ़ॉर्म-चेक सारांश');
    expect(en['formCoach.privacyLine']).toContain('about 28 MB');
    expect(en['formCoach.privacyLine']).toContain('summaries are included in its context');
    expect(hi['formCoach.privacyLine']).toContain('28 MB');
    expect(hi['formCoach.privacyLine']).toContain('AI कोच चैट');
    expect(en['formCoach.privacyLead']).not.toContain('100%');
    expect(hi['formCoach.privacyLead']).not.toContain('100%');
  });
});

describe('P2-A1: compliance permissions table is the complete merged set', () => {
  const MERGED = [
    'INTERNET',
    'CAMERA',
    'RECORD_AUDIO',
    'MODIFY_AUDIO_SETTINGS',
    'POST_NOTIFICATIONS',
    'RECEIVE_BOOT_COMPLETED',
    'WAKE_LOCK',
    'VIBRATE',
  ];

  it('all 8 merged permissions have rows', () => {
    for (const perm of MERGED) {
      expect(compliance, `missing permission row ${perm}`).toContain(`| \`${perm}\` |`);
    }
  });

  it('every permission declared in the app manifest is in the table', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    const declared = [...manifest.matchAll(/uses-permission android:name="android\.permission\.([A-Z_]+)"/g)]
      .map((m) => m[1])
      .filter((p) => !p.includes('EXACT_ALARM')); // stripped via tools:node="remove"
    expect(declared.length).toBeGreaterThan(0);
    for (const perm of declared) {
      expect(MERGED).toContain(perm);
      expect(compliance).toContain(`| \`${perm}\` |`);
    }
    expect(manifest).toContain('SCHEDULE_EXACT_ALARM" tools:node="remove"');
    expect(compliance).toContain('No Health Connect or exact-alarm declaration owed');
  });

  it('notifications note is correct for native (plugin, not WebView)', () => {
    expect(compliance).not.toContain('runtime prompt handled by the WebView');
    expect(compliance).toContain('requested by the native plugin from the Reminder Center flow');
    expect(compliance).toContain('RECORD_AUDIO');
    // P3-G1 (Batch 15): on-device claim was false — device speech
    // service (usually Google's) transcribes, may be server-side.
    expect(compliance).toContain('transcribed by the device speech service');
    expect(compliance).not.toContain('transcribed on-device');
  });
});

describe('legal version bump (material copy change)', () => {
  it('2.18, dated, and the re-consent banner fires for older-version users', () => {
    // Batch 15 P3-G1/P3-M2 bumped 2.15 -> 2.16 (voice truth +
    // export completeness); banner body now leads with that.
    expect(LEGAL_VERSION).toBe('2.18') // Speed Insights disclosure bump (2026-12-26);
    expect(LEGAL_LAST_UPDATED).toBe('December 26, 2026');
    expect(shouldShowLegalUpdate('2.15', true)).toBe(true);
    expect(shouldShowLegalUpdate(LEGAL_VERSION, true)).toBe(false);
    expect(en['legalUpdate.body']).toContain('Speed Insights');
    expect(hi['legalUpdate.body']).toContain('Speed Insights');
  });
});
