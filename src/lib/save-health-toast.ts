import { flushMainStorePersist, getPersistSaveFailed } from './store';

/**
 * P3-C4: save-time storage-health warning for meal/workout saves.
 *
 * addMeal/addWorkout flush the debounced persist synchronously, so
 * by the time a save handler toasts success the outcome is known.
 * If the main blob write failed (quota) or is refused
 * (future-version block), the success toast alone would be a lie:
 * the entry lives only in memory. Call this right after the
 * success toast; it adds an honest error toast when — and only
 * when — the save did not persist. Returns whether it warned.
 *
 * P4-C4T (Batch 17): flush first, so surfaces whose store action
 * does not flush itself (copy-day, PR, body-metric, plan,
 * custom-food saves) read the real outcome instead of a stale
 * debounce-pending flag. Flushing is idempotent — meal/workout
 * saves already flushed inside the store action.
 */
export function warnIfSaveNotPersisted(
  toast: { error: (message: string, title?: string) => void },
  t: (key: 'toast.saveNotPersisted' | 'toast.titleSaveNotPersisted') => string,
): boolean {
  flushMainStorePersist();
  if (!getPersistSaveFailed()) return false;
  toast.error(t('toast.saveNotPersisted'), t('toast.titleSaveNotPersisted'));
  return true;
}
