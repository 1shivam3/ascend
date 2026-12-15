/**
 * payload-caps.ts — P3-H2 (Batch 15): DB payload/row caps, one
 * source of truth for client guards and the SQL migration.
 *
 * The database had bare JSONB/TEXT columns with no size CHECKs and
 * no row-count limits: one free account could fill the shared
 * Supabase DB via PostgREST, and the fail-closed limiter would then
 * take AI/feedback/deletion down fleet-wide. The enforceable half
 * is migration 2026121503_payload_row_caps.sql (owner applies it;
 * rollback beside it). These constants mirror that file — a test
 * pins the SQL numbers to this table so the two cannot drift.
 *
 * Caps are generous multiples of legitimate payloads (a workout
 * row is a few KB; 20k workouts is 50+ years of daily training) —
 * they bound abuse, not athletes.
 */

/** Client-side request-body ceiling (supabase/client.ts guard). */
export const MAX_SUPABASE_REQUEST_BODY_CHARS = 16 * 1024 * 1024;

/** Per-column JSONB size caps in bytes (pg_column_size). */
export const JSONB_PAYLOAD_CAPS: Record<string, Record<string, number>> = {
  workouts: { exercises: 262144, extras: 65536 },
  meals: { foods: 131072 },
  planned_workouts: { exercises: 262144 },
  personal_records: { extras: 65536 },
  body_metrics: { extras: 65536 },
  custom_barcodes: { data: 16384 },
  coach_blocks: { payload: 524288 },
  weekly_reviews: { payload: 262144 },
  user_state: { payload: 4194304 },
};

/** Per-column TEXT length caps in characters (char_length). */
export const TEXT_PAYLOAD_CAPS: Record<string, Record<string, number>> = {
  profiles: { name: 200, gender: 50, unit: 10, diet_preference: 50, user_mode: 50, avatar_url: 8388608 },
  personal_records: { id: 200, exercise: 200, notes: 5000 },
  workouts: { id: 200, name: 500, notes: 5000 },
  meals: { id: 200, name: 500 },
  body_metrics: { id: 200, notes: 5000 },
  daily_habits: { id: 200 },
  planned_workouts: { id: 200, name: 500 },
  custom_barcodes: { id: 200 },
  coach_blocks: { id: 200 },
  weekly_reviews: { id: 200 },
  user_state: { id: 200 },
  sync_tombstones: { record_id: 200, collection: 100 },
};

/** Per-user row-count caps (BEFORE INSERT trigger in the migration). */
export const ROW_CAPS_PER_USER: Record<string, number> = {
  workouts: 20000,
  meals: 30000,
  personal_records: 5000,
  body_metrics: 10000,
  daily_habits: 10000,
  planned_workouts: 1000,
  custom_barcodes: 5000,
  coach_blocks: 100,
  weekly_reviews: 1000,
  user_state: 5,
  sync_tombstones: 50000,
};

/** True when a serialized payload fits its cap (client pre-check). */
export function payloadWithinCap(serialized: string, capBytes: number): boolean {
  return serialized.length <= capBytes;
}
