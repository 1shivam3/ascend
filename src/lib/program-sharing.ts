// PERF-7: qrcode loads on first QR generation (share modal only),
// not with every cold start that imports program-sharing.
import { PlannedWorkout, PlannedExercise } from './types';
import { clampWorkoutReps, clampWorkoutWeight } from './workout-engine';

export interface DecodedProgram {
  name: string;
  exercises: PlannedExercise[];
  coachName?: string;
  notes?: string;
  description?: string;
  goalTag?: string;
  intensityMode?: 'rpe' | 'percent';
}

/**
 * FUNC-102: the coach note + description as ONE stored text. Import
 * folds both into plan.description (the note used to be displayed
 * then dropped), so duplicate detection compares the same combined
 * text on both sides.
 */
export function programMetaText(
  notes?: string,
  description?: string,
): string | undefined {
  const parts = [notes, description]
    .map((s) => (s || '').trim())
    .filter((s, i, arr) => s.length > 0 && arr.indexOf(s) === i);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

export interface ProgramSignatureMeta {
  description?: string;
  goalTag?: string;
  intensityMode?: 'rpe' | 'percent';
}

/**
 * Content signature for duplicate detection: re-importing the same
 * shared link must not mint another copy of the same plan every time.
 * FUNC-102: notes/goal/intensity are part of the content — a
 * re-import carrying a new coach note is NOT "already exists".
 */
export function programContentSignature(
  name: string,
  exercises: PlannedExercise[],
  meta?: ProgramSignatureMeta,
): string {
  const exSig = (exercises || [])
    .map(
      (e) =>
        `${(e.name || '').trim().toLowerCase()}|${e.targetSets ?? ''}|${e.targetReps ?? ''}|${e.targetWeight ?? ''}|${e.targetUnit || 'kg'}|${e.targetRpe ?? ''}|${(e.notes || '').trim().toLowerCase()}`
    )
    .join(';;');
  const metaSig = [
    (meta?.description || '').trim().toLowerCase(),
    (meta?.goalTag || '').trim().toLowerCase(),
    meta?.intensityMode || 'rpe',
  ].join('|');
  return `${(name || '').trim().toLowerCase()}::${metaSig}::${exSig}`;
}

export function findDuplicateProgram(
  plans: PlannedWorkout[],
  program: DecodedProgram
): PlannedWorkout | undefined {
  const sig = programContentSignature(program.name, program.exercises, {
    description: programMetaText(program.notes, program.description),
    goalTag: program.goalTag,
    intensityMode: program.intensityMode,
  });
  return (plans || []).find(
    (p) =>
      programContentSignature(p.name, p.exercises, {
        description: p.description,
        goalTag: p.goalTag,
        intensityMode: p.intensityMode,
      }) === sig,
  );
}

/**
 * Base64 Unicode encoding helper that safely handles non-ASCII characters
 */
function toBase64Unicode(str: string): string {
  try {
    return btoa(
      encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, (_, p1) =>
        String.fromCharCode(parseInt(p1, 16))
      )
    );
  } catch {
    return btoa(str);
  }
}

/**
 * Base64 Unicode decoding helper
 */
function fromBase64Unicode(str: string): string {
  try {
    return decodeURIComponent(
      Array.prototype.map
        .call(atob(str), (c: string) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
  } catch {
    return atob(str);
  }
}

/**
 * Encodes a PlannedWorkout into a compact URL-safe hash string
 */
export function encodeProgramForSharing(
  plan: PlannedWorkout,
  coachName?: string,
  notes?: string,
  opts?: { includeDescription?: boolean }
): string {
  const payload = {
    v: 1, // schema version
    n: plan.name,
    c: coachName || undefined,
    nt: notes || undefined,
    // Plan-level context used to be silently dropped in transit.
    // FUNC-66: the share modal seeds its note field FROM the
    // description, so once the sender edits (or clears) that field
    // the description must not ride along separately — clearing the
    // note used to leave the same text encoded as `d`. Callers that
    // seeded the note pass includeDescription:false once touched.
    d: opts?.includeDescription === false ? undefined : plan.description || undefined,
    g: plan.goalTag || undefined,
    im: plan.intensityMode === 'percent' ? 'percent' : undefined,
    ex: plan.exercises.map((e) => ({
      n: e.name,
      s: e.targetSets,
      r: e.targetReps,
      w: e.targetWeight,
      u: e.targetUnit || 'kg',
      rpe: e.targetRpe || undefined,
      nt: e.notes || undefined,
    })),
  };

  const jsonStr = JSON.stringify(payload);
  const base64 = toBase64Unicode(jsonStr);
  // URL-safe replacement
  const urlSafe = base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `v1_${urlSafe}`;
}

/**
 * Decodes a URL-safe hash string back into program data
 */
export function decodeProgramFromHash(hashString: string): DecodedProgram | null {
  try {
    let clean = hashString.trim();
    if (clean.startsWith('#')) clean = clean.slice(1);
    if (clean.startsWith('plan=')) clean = clean.slice(5);
    if (clean.startsWith('v1_')) clean = clean.slice(3);

    // Max raw hash length check to prevent memory exhaustion
    if (clean.length > 50000) return null;

    // Revert URL-safe replacements
    let b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }

    const jsonStr = fromBase64Unicode(b64);
    const parsed = JSON.parse(jsonStr);

    // FUNC-67: a corrupt/truncated/future link must fail loudly at
    // the caller, never import a hollow program. Require the exact
    // schema version this build writes, a non-blank name, and at
    // least one exercise.
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.v !== 1 ||
      typeof parsed.n !== 'string' ||
      !parsed.n.trim() ||
      !Array.isArray(parsed.ex) ||
      parsed.ex.length === 0 ||
      Object.prototype.hasOwnProperty.call(parsed, '__proto__')
    ) {
      return null;
    }

    // Bound exercises array to maximum 50 items
    const rawExercises = parsed.ex.slice(0, 50);

    const exercises: PlannedExercise[] = rawExercises.map((item: any) => {
      const sets = parseInt(String(item?.s), 10);
      const reps = parseInt(String(item?.r), 10);
      const targetUnit = item?.u === 'lbs' ? 'lbs' : 'kg';
      // P4-C2P (Batch 17): clamp at the import boundary with the
      // SAME caps persist-sanitize applies (500 kg / 1102.3 lbs
      // unit-aware, 100 reps) — a share link carrying 1000 kg /
      // 200 reps used to import verbatim, then silently rewrite
      // to 500/100 on reload. What the import preview shows is
      // now exactly what will be stored.
      const weight =
        typeof item?.w === 'number' && Number.isFinite(item.w)
          ? clampWorkoutWeight(item.w, targetUnit)
          : undefined;

      return {
        name: String(item?.n || '').slice(0, 100).trim(),
        targetSets: !isNaN(sets) ? Math.min(30, Math.max(1, sets)) : 3,
        targetReps: !isNaN(reps) ? Math.max(1, clampWorkoutReps(reps)) : 8,
        targetWeight: weight,
        targetUnit,
        targetRpe:
          typeof item?.rpe === 'number' && !isNaN(item.rpe)
            ? Math.min(10, Math.max(1, item.rpe))
            : undefined,
        notes: item?.nt ? String(item.nt).slice(0, 200).trim() : undefined,
      };
    }).filter((e: PlannedExercise) => e.name.length > 0);

    if (exercises.length === 0) return null;

    return {
      name: String(parsed.n).slice(0, 100).trim(),
      coachName: parsed.c ? String(parsed.c).slice(0, 100).trim() : undefined,
      notes: parsed.nt ? String(parsed.nt).slice(0, 500).trim() : undefined,
      description: parsed.d ? String(parsed.d).slice(0, 500).trim() : undefined,
      goalTag: parsed.g ? String(parsed.g).slice(0, 50).trim() : undefined,
      intensityMode: parsed.im === 'percent' ? ('percent' as const) : undefined,
      exercises,
    };
  } catch (err) {
    console.error('Failed to decode program from hash:', err);
    return null;
  }
}

/**
 * Generates an SVG or PNG data URL for a QR Code
 */
export async function generateProgramQRCode(shareUrl: string): Promise<string> {
  try {
    const { default: QRCode } = await import('qrcode');
    const dataUrl = await QRCode.toDataURL(shareUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 320,
      color: {
        dark: '#0a0a0a',
        light: '#ffffff',
      },
    });
    return dataUrl;
  } catch (err) {
    console.error('Failed to generate QR Code:', err);
    throw err;
  }
}

/**
 * Formats a clean WhatsApp invitation message with ASCII/emoji markers
 */
export function formatWhatsAppShareText(
  plan: PlannedWorkout,
  shareUrl: string,
  coachName?: string,
  notes?: string
): string {
  const coachHeader = coachName ? `Coach ${coachName} shared a program with you:\n\n` : '';
  const notesLine = notes ? `📝 ${notes}\n\n` : '';
  const exList = plan.exercises
    .slice(0, 8)
    .map((e) => {
      const weightLabel = e.targetWeight ? ` @ ${e.targetWeight}${e.targetUnit || 'kg'}` : '';
      const rpeLabel = e.targetRpe ? ` (RPE ${e.targetRpe})` : '';
      return `• *${e.name}*: ${e.targetSets} sets × ${e.targetReps} reps${weightLabel}${rpeLabel}`;
    })
    .join('\n');

  const moreLabel = plan.exercises.length > 8 ? `\n...and ${plan.exercises.length - 8} more exercises` : '';

  return (
    `🏋️ *ASCEND Workout Routine: ${plan.name}*\n` +
    coachHeader +
    notesLine +
    `${exList}${moreLabel}\n\n` +
    `📲 *Open & Import 1-Tap (Free & 100% Offline):*\n` +
    `${shareUrl}\n\n` +
    `_Track your sets, 1RM strength standards, and DOTS scores on ASCEND._`
  );
}
