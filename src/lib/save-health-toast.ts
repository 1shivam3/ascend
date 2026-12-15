import { getPersistSaveFailed } from './store';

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
 */
export function warnIfSaveNotPersisted(
  toast: { error: (message: string, title?: string) => void },
  t: (key: 'toast.saveNotPersisted' | 'toast.titleSaveNotPersisted') => string,
): boolean {
  if (!getPersistSaveFailed()) return false;
  toast.error(t('toast.saveNotPersisted'), t('toast.titleSaveNotPersisted'));
  return true;
}
