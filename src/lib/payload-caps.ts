/**
 * payload-caps.ts — P3-H2 (Batch 15), tightened Batch 17 P4-H2:
 * DB payload/row caps, one source of truth for client guards and
 * the SQL migration.
 *
 * The database had bare JSONB/TEXT columns with no size CHECKs and
 * no row-count limits: one free account could fill the shared
 * Supabase DB via PostgREST, and the fail-closed limiter would then
 * take AI/feedback/deletion down fleet-wide. The enforceable half
 * is migration 2026121503_payload_row_caps.sql (owner applies it;
 * rollback beside it). These constants mirror that file — a test
 * pins the SQL numbers to this table so the two cannot drift.
 *
 * Batch 17 arithmetic (the Batch 15 caps allowed >10 GB/account:
 * 20,000 workouts x 320 KB alone was ~6.4 GB). Worst case per
 * account = sum over tables of rowCap x (JSONB byte caps + text
 * char caps x 4 for worst-case UTF-8), plus the single profiles
 * row, plus 128 B/row tuple overhead:
 *   workouts         4,000 x (20,480 + 5,600)  = 104.3 MB
 *   meals            6,000 x (16,384 + 1,600)  = 107.9 MB
 *   planned_workouts   200 x (20,480 + 1,600)  =   4.4 MB
 *   personal_records 2,000 x ( 4,096 + 5,600)  =  19.4 MB
 *   body_metrics     4,000 x ( 4,096 + 4,800)  =  35.6 MB
 *   daily_habits     4,000 x (     0 +   800)  =   3.2 MB
 *   custom_barcodes  1,000 x ( 8,192 +   800)  =   9.0 MB
 *   coach_blocks         5 x (262,144 +  800)  =   1.3 MB
 *   weekly_reviews     200 x (65,536 +   800)  =  13.3 MB
 *   user_state           2 x (2,097,152 + 800) =   4.2 MB
 *   sync_tombstones 20,000 x (     0 + 1,200)  =  24.0 MB
 *   profiles             1 x (  4,096 + 4,195,824) = 4.2 MB
 *     (avatar_url 1M chars x 4 UTF-8 worst case dominates)
 *   tuple overhead ~47,400 rows x 128 B        =   6.1 MB
 *   TOTAL                                      ~ 337 MB
 * under the ~500 MB/account budget. worstCaseAccountBytes()
 * below computes exactly this from the tables; a test pins it
 * under budget so a future cap raise must re-prove the total.
 * Caps remain generous multiples of legitimate payloads (a
 * workout row is a few KB; 4,000 workouts is 11 years daily;
 * 6,000 meals is ~5.5 years at 3/day) — abuse bounds, not
 * athlete bounds. The migration pre-flight aborts if existing
 * data already exceeds a cap, so tightening cannot silently
 * break a real account: the owner sees it before applying.
 */

/** Client-side request-body ceiling (supabase/client.ts guard). */
export const MAX_SUPABASE_REQUEST_BODY_CHARS = 16 * 1024 * 1024;

/**
 * Per-column byte caps (pg_column_size). profiles.goals is a
 * TEXT[] — pg_column_size bounds it the same way (Batch 17:
 * it and planned_workouts.extras were uncapped).
 */
export const JSONB_PAYLOAD_CAPS: Record<string, Record<string, number>> = {
  profiles: { goals: 4096 },
  workouts: { exercises: 16384, extras: 4096 },
  meals: { foods: 16384 },
  planned_workouts: { exercises: 16384, extras: 4096 },
  personal_records: { extras: 4096 },
  body_metrics: { extras: 4096 },
  custom_barcodes: { data: 8192 },
  coach_blocks: { payload: 262144 },
  weekly_reviews: { payload: 65536 },
  user_state: { payload: 2097152 },
};

/** Per-column TEXT length caps in characters (char_length). */
export const TEXT_PAYLOAD_CAPS: Record<string, Record<string, number>> = {
  profiles: {
    name: 200,
    gender: 50,
    unit: 10,
    diet_preference: 50,
    diet_preference_source: 20,
    user_mode: 50,
    avatar_url: 1048576,
  },
  personal_records: { id: 200, exercise: 200, notes: 1000 },
  workouts: { id: 200, name: 200, notes: 1000 },
  meals: { id: 200, name: 200 },
  body_metrics: { id: 200, notes: 1000 },
  daily_habits: { id: 200 },
  planned_workouts: { id: 200, name: 200 },
  custom_barcodes: { id: 200 },
  coach_blocks: { id: 200 },
  weekly_reviews: { id: 200 },
  user_state: { id: 200 },
  sync_tombstones: { record_id: 200, collection: 100 },
};

/** Per-user row-count caps (BEFORE INSERT trigger in the migration). */
export const ROW_CAPS_PER_USER: Record<string, number> = {
  workouts: 4000,
  meals: 6000,
  personal_records: 2000,
  body_metrics: 4000,
  daily_habits: 4000,
  planned_workouts: 200,
  custom_barcodes: 1000,
  coach_blocks: 5,
  weekly_reviews: 200,
  user_state: 2,
  sync_tombstones: 20000,
};

/** Per-account worst-case storage budget the caps must prove. */
export const ACCOUNT_STORAGE_BUDGET_BYTES = 500 * 1024 * 1024;

/**
 * Worst-case bytes one account can store under these caps:
 * rowCap x (byte caps + text char caps x 4 UTF-8 worst case)
 * per table, the single profiles row, +128 B/row overhead.
 */
export function worstCaseAccountBytes(): number {
  const perRowBytes = (table: string): number => {
    const jsonb = Object.values(JSONB_PAYLOAD_CAPS[table] ?? {}).reduce(
      (a, b) => a + b,
      0,
    );
    const text = Object.values(TEXT_PAYLOAD_CAPS[table] ?? {}).reduce(
      (a, b) => a + b * 4,
      0,
    );
    return jsonb + text + 128;
  };
  let total = perRowBytes('profiles'); // exactly one row (PK = user id)
  for (const [table, rowCap] of Object.entries(ROW_CAPS_PER_USER)) {
    total += rowCap * perRowBytes(table);
  }
  return total;
}

/** True when a serialized payload fits its cap (client pre-check). */
export function payloadWithinCap(serialized: string, capBytes: number): boolean {
  return serialized.length <= capBytes;
}
