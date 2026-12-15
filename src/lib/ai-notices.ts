/**
 * ai-notices.ts — Task 1.2: first-use AI disclosure, per feature type.
 *
 * The first time a user opens an AI feature, a small banner states
 * plainly what leaves the device for that feature. The "seen" flags
 * live in localStorage only — no account, no server, works offline —
 * and the banner is informational: it never blocks a feature the
 * user explicitly invokes (the scan/chat works identically whether
 * the banner is up or dismissed). The one auto-sending surface,
 * post-workout take, gates its first fetch on acknowledgement
 * (P4-M4) because there is no explicit send action to precede.
 *
 * Feature types covered (the ones that send user content to AI
 * providers):
 *  - 'meal-scan': meal photos/text → Groq first; if Groq is
 *    unavailable, photos fall back to OpenRouter :free vision models
 *    (free-tier hosts may retain submitted data), then Google Gemini
 *    last (LEG-2: copy must match ai-provider.ts stage order).
 *    ASCEND does not store the photo.
 *  - 'coach-chat': chat text + training context → the AI fallback
 *    chain; some free-tier text models may retain submitted text.
 *  - 'meal-text' (P3-G2, Batch 15): typed meal description → the
 *    same text chain for parsing.
 *  - 'voice-logger' (P3-G2): audio → device speech service (may be
 *    server-side, P3-G1); transcript → the text chain for parsing.
 *  - 'post-workout-take' (P3-G2): workout summary/context → the
 *    text chain for the coach's take. P4-M4 (Batch 17): the take
 *    fetch is gated on acknowledging this notice first time —
 *    it used to auto-fetch on modal open, disclosure after send.
 *  - 'label-scan' (P4-G2L, Batch 17): nutrition-label photo from
 *    the barcode scanner's not-in-database path → the same vision
 *    chain as meal-scan. It was the one AI photo path with no
 *    banner, while this list claimed coverage of five.
 * Form Coach needs no AI notice: the video is analyzed on-device
 * and never uploaded. Two disclosed exceptions live in the privacy
 * policy (§1/§2) and the Form Coach privacy line, not here: summary
 * lines join the coach-chat context above when the user chats, and
 * first use downloads the ~28 MB MediaPipe model from ASCEND
 * servers (PoseLandmarkerService MEDIAPIPE_BASE).
 */
import type { StringKey } from './i18n/en';

export type AiFeature =
  | 'meal-scan'
  | 'coach-chat'
  | 'meal-text'
  | 'voice-logger'
  | 'post-workout-take'
  | 'label-scan';

export const AI_NOTICES_KEY = 'ascend_ai_notices_seen_v1';

function readSeen(): Partial<Record<AiFeature, boolean>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AI_NOTICES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      return parsed as Partial<Record<AiFeature, boolean>>;
    }
  } catch {
    // Corrupt storage reads as "not seen" — the banner simply shows.
  }
  return {};
}

export function hasSeenAiNotice(feature: AiFeature): boolean {
  return readSeen()[feature] === true;
}

export function markAiNoticeSeen(feature: AiFeature): void {
  if (typeof window === 'undefined') return;
  try {
    const seen = readSeen();
    seen[feature] = true;
    window.localStorage.setItem(AI_NOTICES_KEY, JSON.stringify(seen));
  } catch {
    // Storage full/blocked: the banner may reappear next time. The
    // feature itself is never affected.
  }
}

const AI_NOTICE_MESSAGE_KEYS: Record<AiFeature, StringKey> = {
  'meal-scan': 'aiNotice.mealScan',
  'coach-chat': 'aiNotice.coachChat',
  'meal-text': 'aiNotice.mealText',
  'voice-logger': 'aiNotice.voiceLogger',
  'post-workout-take': 'aiNotice.postWorkoutTake',
  'label-scan': 'aiNotice.labelScan',
};

/** The disclosure copy for a feature (en + hi via i18n). */
export function aiNoticeMessageKey(feature: AiFeature): StringKey {
  return AI_NOTICE_MESSAGE_KEYS[feature];
}
