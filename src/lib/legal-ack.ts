/**
 * legal-ack.ts — material legal-change notice (Batch 7).
 *
 * LEGAL_VERSION 2.14 materially corrected the privacy policy (AI
 * data-sharing disclosure, provider order, synced-field lists).
 * Returning users get a one-time, dismissible, NON-BLOCKING banner
 * pointing at the updated policy — it never gates access to their
 * data or features. Dismissal records the acknowledged version;
 * the next material bump re-prompts exactly once.
 */
import { LEGAL_VERSION } from './legal';

export const LEGAL_ACK_KEY = 'ascend_legal_ack_version';

/** Show the notice only to returning users (existing local data)
 * who have not acknowledged the current legal version. */
export function shouldShowLegalUpdate(
  ackedVersion: string | null,
  hasExistingData: boolean,
  currentVersion: string = LEGAL_VERSION
): boolean {
  return hasExistingData && ackedVersion !== currentVersion;
}

export function readLegalAck(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(LEGAL_ACK_KEY);
  } catch {
    return null;
  }
}

export function writeLegalAck(version: string = LEGAL_VERSION): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LEGAL_ACK_KEY, version);
  } catch {
    // Storage blocked: banner may reappear; never block the app.
  }
}

export function hasExistingLocalData(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('ascend_store') !== null;
  } catch {
    return false;
  }
}
