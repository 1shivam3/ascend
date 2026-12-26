import { fetchWithTimeout, SUPABASE_SERVER_TIMEOUT_MS } from '@/lib/supabase/fetch-timeout';
import { reportServerError } from '@/lib/server-error-report';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { checkRateLimit } from '@/lib/rate-limit';
import { rateLimitResponse, readJsonBodyWithLimit, RequestBodyTooLargeError, requestBodyTooLargeResponse, MalformedJsonBodyError, malformedJsonBodyResponse } from '@/lib/server-security';
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationPreferences } from '@/lib/types';

export const runtime = 'nodejs';
// REL-2 (Batch 8): explicit function duration (short route;
// valid on Vercel Hobby). Owner: confirm plan limit in dashboard.
export const maxDuration = 15;
export const dynamic = 'force-dynamic';

function getSupabaseServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const key = serviceKey || anonKey;

  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    // REL-3 remainder (Batch 8): bounded Supabase requests.
    global: { fetch: fetchWithTimeout(SUPABASE_SERVER_TIMEOUT_MS) },
  });
}

const VALID_DAYS = [0, 1, 2, 3, 4, 5, 6];
const VALID_REPORT_DAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];
const TIME_REGEX = /^([01]?\d|2[0-3]):[0-5]\d$/;

/**
 * P2-S2 (Batch 13): deep copy of the shared defaults. The old shallow
 * spread shared every nested object (waterReminders, quietHours, …)
 * with the module-level DEFAULT_NOTIFICATION_PREFERENCES, so one
 * signed-in user's POST mutated the defaults every later guest GET
 * and validation on that instance inherited — cross-user preference
 * pollution until instance recycle. structuredClone is available on
 * the Node runtime this route pins.
 */
function cloneDefaultPreferences(): NotificationPreferences {
  return structuredClone(DEFAULT_NOTIFICATION_PREFERENCES);
}

/**
 * Validates and sanitizes a raw preferences payload against the NotificationPreferences
 * schema, falling back to defaults for any invalid or missing fields.
 */
function validatePreferences(raw: any): NotificationPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneDefaultPreferences();
  }

  const prefs: NotificationPreferences = cloneDefaultPreferences();

  if (typeof raw.enabled === 'boolean') prefs.enabled = raw.enabled;

  // Water reminders
  if (raw.waterReminders && typeof raw.waterReminders === 'object') {
    if (typeof raw.waterReminders.enabled === 'boolean') {
      prefs.waterReminders.enabled = raw.waterReminders.enabled;
    }
    const interval = Number(raw.waterReminders.intervalHours);
    if ([1, 2, 3].includes(interval)) {
      prefs.waterReminders.intervalHours = interval;
    }
  }

  // Meal reminders
  if (raw.mealReminders && typeof raw.mealReminders === 'object') {
    if (typeof raw.mealReminders.enabled === 'boolean') {
      prefs.mealReminders.enabled = raw.mealReminders.enabled;
    }
    for (const key of ['breakfastTime', 'lunchTime', 'dinnerTime']) {
      const val = raw.mealReminders[key];
      if (typeof val === 'string' && TIME_REGEX.test(val.trim())) {
        // @ts-expect-error key is a known key on mealReminders
        prefs.mealReminders[key] = val.trim();
      }
    }
  }

  // Workout reminders
  if (raw.workoutReminders && typeof raw.workoutReminders === 'object') {
    if (typeof raw.workoutReminders.enabled === 'boolean') {
      prefs.workoutReminders.enabled = raw.workoutReminders.enabled;
    }
    const time = raw.workoutReminders.preferredTime;
    if (typeof time === 'string' && TIME_REGEX.test(time.trim())) {
      prefs.workoutReminders.preferredTime = time.trim();
    }
    const days = raw.workoutReminders.daysOfWeek;
    if (Array.isArray(days)) {
      const validDays = days.filter((d: any) => VALID_DAYS.includes(Number(d)));
      if (validDays.length > 0 && validDays.length <= 7) {
        prefs.workoutReminders.daysOfWeek = validDays.map(Number);
      }
    }
    if (typeof raw.workoutReminders.daysCustomized === 'boolean') {
      prefs.workoutReminders.daysCustomized = raw.workoutReminders.daysCustomized;
    }
  }

  // Weekly report
  if (raw.weeklyReport && typeof raw.weeklyReport === 'object') {
    if (typeof raw.weeklyReport.enabled === 'boolean') {
      prefs.weeklyReport.enabled = raw.weeklyReport.enabled;
    }
    const day = raw.weeklyReport.reportDay;
    if (VALID_REPORT_DAYS.includes(day)) {
      prefs.weeklyReport.reportDay = day;
    }
    const time = raw.weeklyReport.reportTime;
    if (typeof time === 'string' && TIME_REGEX.test(time.trim())) {
      prefs.weeklyReport.reportTime = time.trim();
    }
  }

  // Quiet hours
  if (raw.quietHours && typeof raw.quietHours === 'object') {
    if (typeof raw.quietHours.enabled === 'boolean') {
      prefs.quietHours.enabled = raw.quietHours.enabled;
    }
    const start = raw.quietHours.start;
    const end = raw.quietHours.end;
    if (typeof start === 'string' && TIME_REGEX.test(start.trim())) {
      prefs.quietHours.start = start.trim();
    }
    if (typeof end === 'string' && TIME_REGEX.test(end.trim())) {
      prefs.quietHours.end = end.trim();
    }
  }

  if (typeof raw.lockScreenPrivacy === 'boolean') {
    prefs.lockScreenPrivacy = raw.lockScreenPrivacy;
  }

  return prefs;
}

export async function POST(req: Request) {
  const rateLimit = await checkRateLimit(req, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    keyPrefix: 'push-prefs',
  });

  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit.resetMs);
  }

  try {
    // B2 (audit, F-04 extension): capped body read — preferences are a
    // small object, so 64 KB is generous; malformed bodies still fall
    // back to {} exactly as the old req.json().catch() did.
    let body: any = {};
    try {
      body = await readJsonBodyWithLimit(req, 64 * 1024);
    } catch (err) {
      if (err instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse();
      if (err instanceof MalformedJsonBodyError) return malformedJsonBodyResponse();
      body = {};
    }
    const supabase = getSupabaseServerClient();

    // Validate and sanitize the preferences body before storage
    const preferences = validatePreferences(body);

    if (!supabase) {
      // No server store configured: explicitly labeled local mode — the
      // client keeps preferences in localStorage. Nothing is persisted
      // server-side and the response says so.
      return NextResponse.json({
        success: true,
        offlineMode: true,
        preferences,
      });
    }

    let userId: string | null = null;
    const authHeader = req.headers.get('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.substring(7).trim();
      const { data: { user } } = await supabase.auth.getUser(token);
      if (user) {
        userId = user.id;
      }
    }

    // Honest writes (QA4-036): preferences are keyed by user_id, so an
    // unauthenticated POST cannot persist anything. Previously it returned
    // {"success":true} while silently discarding the write. Now it returns
    // 401; the legitimate clients are local-first and treat this sync as
    // best-effort, so guest UX is unaffected (their prefs live on-device).
    if (!userId) {
      return NextResponse.json(
        { error: 'UNAUTHORIZED', message: 'Sign in is required to save notification preferences to the server' },
        { status: 401 }
      );
    }

    const { error } = await supabase.from('notification_preferences').upsert(
      {
        user_id: userId,
        preferences,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
    if (error) {
      // SEC-6: detail in server logs only, generic client message.
      reportServerError(req, '/api/notifications/preferences', new Error(`Notification preferences save: ${error.message}`));
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not save notification preferences.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, preferences });
  } catch (err: any) {
    reportServerError(req, '/api/notifications/preferences', err instanceof Error ? err : new Error('Notification preferences failed'));
    return NextResponse.json(
      { error: 'PREFERENCES_ERROR', message: 'Could not save notification preferences.' },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  // Gauntlet SEC-18: this GET previously had no rate limit at all.
  // Same 30/min/IP budget shape as the POST path.
  const rateLimit = await checkRateLimit(req, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    keyPrefix: 'push-prefs-get',
  });
  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit.resetMs);
  }

  // P2-S2: every defaults return is a deep copy, never the shared
  // module object itself.
  try {
    const supabase = getSupabaseServerClient();
    if (!supabase) {
      return NextResponse.json({ preferences: cloneDefaultPreferences() });
    }

    let userId: string | null = null;
    const authHeader = req.headers.get('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.substring(7).trim();
      const { data: { user } } = await supabase.auth.getUser(token);
      if (user) {
        userId = user.id;
      }
    }

    if (!userId) {
      return NextResponse.json({ preferences: cloneDefaultPreferences() });
    }

    const { data, error } = await supabase
      .from('notification_preferences')
      .select('preferences')
      .eq('user_id', userId)
      .single();

    if (error || !data) {
      return NextResponse.json({ preferences: cloneDefaultPreferences() });
    }

    return NextResponse.json({ preferences: data.preferences });
  } catch {
    return NextResponse.json({ preferences: cloneDefaultPreferences() });
  }
}
