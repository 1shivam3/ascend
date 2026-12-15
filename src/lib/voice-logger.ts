/**
 * ASCEND Voice Workout Logger (Hinglish + English)
 * 
 * Supports fast, offline, phonetic and regex parsing for gym voice logging:
 * - "bench 80 pe 5, RPE 8"
 * - "80 pe 5" (or STT variants: "80 pay 5", "80 per 5", "80 p 5", "80 ke 5", "80 into 5")
 * - "squat 140 kilo 3 rep rpe 9"
 * - "deadlift 180 pe single"
 * - "100 x 5 rpe 8"
 * - "5 rep 80 kg" (reps first)
 * - "assi pe paanch" / "८० पे ५" (Hindi spoken / Devanagari script)
 * - "bodyweight 10 reps" / "pullups 12 reps"
 * - "eighty two point five pe five" (spoken decimals, P3-A6)
 * - "two plates pe three" / "a plate and a quarter" (plate slang)
 * 
 * Includes multi-model Gemini API fallback for rare conversational gym queries.
 *
 * Recognition backends:
 * - Browser: Web Speech API (unchanged).
 * - Capacitor native app: Android WebView has no Web Speech API, so the
 *   @capacitor-community/speech-recognition plugin drives the OS recognizer
 *   behind the exact same { start, stop, abort } + callback contract.
 *   Permission denial surfaces as onError('not-allowed') and a missing
 *   speech service as onError('unavailable') so UIs can show explicit states.
 */

import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { SpeechRecognitionPlugin } from '@capacitor-community/speech-recognition';
import { convertWeight } from './units';
import { clampWorkoutWeight, clampWorkoutReps } from './workout-engine';
import {
  isActiveSetCompleted,
  type Unit,
  type WorkoutExercise,
  type WorkoutSet,
} from './types';

/** True when running inside the Capacitor native app (not a browser). */
export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export interface VoiceWorkoutResult {
  exerciseName?: string;
  weight: number;
  /**
   * FUNC-15: the unit the weight was SPOKEN in (or the profile default
   * when no unit was spoken). Apply must convert from this unit into
   * the target set's unit — never write `weight` raw. Previously the
   * spoken unit was consumed by the regexes and discarded, so
   * "225 lbs" in a kg profile logged 225 kg.
   */
  unit: Unit;
  reps: number;
  rpe?: number;
  setIndex?: number; // 1-based set number if spoken (e.g. "set 2")
  confidence: 'high' | 'medium' | 'low';
  rawTranscript: string;
  summary: string;
}

// Exercise alias dictionary for automatic matching across all ASCEND exercises
const EXERCISE_ALIASES: Record<string, string[]> = {
  'Bench Press': ['bench', 'bench press', 'flat bench', 'chest press', 'benchpress'],
  'Incline Bench': ['incline', 'incline bench', 'incline press', 'incline dumbbell', 'incline db'],
  'Close Grip Bench': ['close grip', 'close grip bench', 'cgbp'],
  'Squat': ['squat', 'squats', 'back squat'],
  'Front Squat': ['front squat'],
  'Deadlift': ['deadlift', 'dead lift', 'dead', 'deadlifts', 'dl'],
  'Romanian Deadlift': ['rdl', 'romanian deadlift', 'romanian'],
  'Sumo Deadlift': ['sumo', 'sumo deadlift'],
  'Overhead Press': ['ohp', 'overhead press', 'overhead', 'military press', 'shoulder press', 'strict press'],
  'Barbell Row': ['barbell row', 'bent over row', 'pendlay row', 'pendlay'],
  'Dumbbell Row': ['dumbbell row', 'db row', 'single arm row', 'one arm row'],
  'Dumbbell Press': ['dumbbell press', 'db press', 'dumbbell flat press', 'flat db press'],
  'Dumbbell Curl': ['bicep curl', 'bicep', 'biceps', 'curl', 'dumbbell curl', 'curls', 'db curl'],
  'Hammer Curl': ['hammer curl', 'hammer', 'hammers'],
  'Preacher Curl': ['preacher curl', 'preacher'],
  'Lateral Raise': ['lateral raise', 'side raise', 'lateral', 'laterals', 'side delts'],
  'Tricep Pushdown': ['tricep pushdown', 'pushdown', 'rope pushdown', 'tricep extension', 'triceps', 'tricep'],
  'Pull-ups': ['pullup', 'pull up', 'pull-up', 'pullups', 'chin up', 'chinup', 'chinups'],
  'Dips': ['dip', 'dips', 'chest dip', 'tricep dip'],
  'Leg Press': ['leg press', 'legpress'],
  'Leg Extension': ['leg extension', 'quad extension', 'leg extensions'],
  'Leg Curl': ['leg curl', 'hamstring curl', 'hamstring curls', 'leg curls'],
  'Calf Raise': ['calf raise', 'calf raises', 'calves', 'calf'],
  'Lat Pulldown': ['lat pulldown', 'lat pull', 'pulldown', 'pulldowns'],
  'Cable Row': ['cable row', 'seated row', 'seated cable row'],
  'Face Pull': ['face pull', 'facepull', 'face pulls'],
  'Cable Fly': ['cable fly', 'pec fly', 'chest fly', 'fly', 'flys'],
};

// Hindi Devanagari digit mapping (०-९)
function convertDevanagariDigits(str: string): string {
  const map: Record<string, string> = {
    '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
    '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
  };
  return str.replace(/[०-९]/g, (d) => map[d] || d);
}

// Hindi words (Devanagari) mapped to standard tokens
const HINDI_WORD_REPLACEMENTS: Record<string, string> = {
  // Common gym Hindi connectors
  'पे': 'pe',
  'पर': 'pe',
  'पेय': 'pe',
  'के': 'ke',
  'का': 'ke',
  'में': 'me',
  'से': 'se',
  'किलो': 'kg',
  'केजी': 'kg',
  'पाउंड': 'lbs',
  'रैप': 'rep',
  'रेप': 'rep',
  'रैप्स': 'rep',
  'रेप्स': 'rep',
  'बार': 'rep',
  'दफा': 'rep',
  'सेट': 'set',
  'सिंगल': '1',
  'डबल': '2',
  'ट्रिपल': '3',
  // Hindi numbers (Devanagari script)
  'एक': '1', 'दो': '2', 'तीन': '3', 'चार': '4', 'पांच': '5', 'पाँच': '5',
  'छह': '6', 'छः': '6', 'सात': '7', 'आठ': '8', 'नौ': '9', 'दस': '10',
  'ग्यारह': '11', 'बारह': '12', 'तेरह': '13', 'चौदह': '14', 'पंद्रह': '15',
  'सोलह': '16', 'सत्रह': '17', 'अठारह': '18', 'उन्नीस': '19', 'बीस': '20',
  'पच्चीस': '25', 'तीस': '30', 'पैंतीस': '35', 'चालीस': '40', 'पैंतालीस': '45',
  'पचास': '50', 'साठ': '60', 'सत्तर': '70', 'अस्सी': '80', 'पचासी': '85',
  'नब्बे': '90', 'सौ': '100', 'डेढ़': '1.5', 'ढाई': '2.5',
};

// Phonetic English and Romanized Hindi number replacements
const NUMBER_WORDS: Record<string, string> = {
  // English words
  'zero': '0', 'one': '1', 'two': '2', 'three': '3', 'four': '4',
  'five': '5', 'six': '6', 'seven': '7', 'eight': '8', 'nine': '9',
  'ten': '10', 'eleven': '11', 'twelve': '12', 'thirteen': '13',
  'fourteen': '14', 'fifteen': '15', 'sixteen': '16', 'seventeen': '17',
  'eighteen': '18', 'nineteen': '19', 'twenty': '20', 'twenty five': '25',
  'thirty': '30', 'thirty five': '35', 'forty': '40', 'forty five': '45',
  'fifty': '50', 'fifty five': '55', 'sixty': '60', 'sixty five': '65',
  'seventy': '70', 'seventy five': '75', 'eighty': '80', 'eighty five': '85',
  'ninety': '90', 'ninety five': '95', 'hundred': '100',
  'single': '1', 'double': '2', 'triple': '3',

  // Hindi romanized words
  'ek': '1', 'do': '2', 'teen': '3', 'chaar': '4', 'char': '4',
  'paanch': '5', 'panch': '5', 'chhe': '6', 'che': '6', 'saat': '7', 'sat': '7',
  'aath': '8', 'ath': '8', 'nau': '9', 'das': '10', 'duss': '10',
  'gyarah': '11', 'barah': '12', 'terah': '13', 'chaudah': '14',
  'pandrah': '15', 'solah': '16', 'satrah': '17', 'atharah': '18',
  'unnis': '19', 'bees': '20', 'pachees': '25', 'pachis': '25',
  'tees': '30', 'paintees': '35', 'chaalis': '40', 'chalis': '40',
  'pachaas': '50', 'pachas': '50', 'saath': '60', 'sath': '60',
  'sattar': '70', 'assi': '80', 'nabbe': '90', 'sau': '100',
  'dedh': '1.5', 'dhai': '2.5', 'aadha': '0.5',
};

/**
 * Normalizes numbers and spoken words in transcript, correcting common STT artifacts
 */
export function normalizeVoiceTranscript(text: string): string {
  let norm = text.toLowerCase().trim();

  // 1. Convert Devanagari digits (e.g. ८० -> 80)
  norm = convertDevanagariDigits(norm);

  // 2. Replace Devanagari words
  for (const [w, repl] of Object.entries(HINDI_WORD_REPLACEMENTS)) {
    norm = norm.replace(new RegExp(w, 'g'), ` ${repl} `);
  }

  // 3. Clean punctuation
  norm = norm.replace(/[,;!\?]/g, ' ');
  norm = norm.replace(/[×\*]/g, ' x ');
  // "80-5" or "80/5" -> "80 pe 5"
  norm = norm.replace(/(\d+)\s*[\-\/]\s*(\d+)/g, '$1 pe $2');

  // 4. Units & Reps
  norm = norm.replace(/\b(kilos?|kgs?|kilo)\b/g, 'kg');
  norm = norm.replace(/\b(pounds?|lbs?)\b/g, 'lbs');
  norm = norm.replace(/\b(reps?|repetition|repetitions|baar|bar|dafa|times)\b/g, 'rep');
  norm = norm.replace(/\b(bodyweight|body weight|khali)\b/g, '0kg');

  // 5. Correct common Speech-to-Text mishearings of the Hinglish connector "pe"
  // STT often transcribes "pe" as "pay", "per", "par", "peh", "pie", "pair", "p", "into", "by", "ke"
  norm = norm.replace(/\b(pay|per|par|peh|pie|pair)\b/g, 'pe');
  norm = norm.replace(/\b(into|in to|times|cross|by)\b/g, 'pe');
  norm = norm.replace(/\b(ke|kay|ka|mein|me|mai|se|say|uthaya|mara|lagaya)\b/g, 'pe');
  // "80 p 5" or "80 p5" -> "80 pe 5"
  norm = norm.replace(/(\d+)\s*p\s*(\d+)/gi, (_m, g1, g2) => `${g1} pe ${g2}`);

  // 6. Number words replacement. FUNC-54: compound numbers must be
  // folded BEFORE their parts — the old in-order loop replaced "five"
  // first, so "twenty five" became "20 5" and parsed as 20 kg × 5.
  // Hyphenated compounds ("twenty-five") normalize to spaced first.
  norm = norm.replace(/([a-z])-+([a-z])/g, '$1 $2');
  const ONES: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9,
  };
  const TENS: Record<string, number> = {
    twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  const onesAlt = Object.keys(ONES).join('|');
  const tensAlt = Object.keys(TENS).join('|');
  // "two hundred twenty five" / "one hundred and five" / "hundred"
  norm = norm.replace(
    new RegExp(
      `\\b(?:(${onesAlt})\\s+)?hundred(?:\\s+and)?(?:\\s+(${tensAlt})(?:\\s+(${onesAlt}))?|\\s+(${onesAlt}))?\\b`,
      'gi'
    ),
    (_m, hundreds, tens, tensOnes, ones) =>
      String(
        (hundreds ? ONES[hundreds.toLowerCase()] : 1) * 100 +
          (tens ? TENS[tens.toLowerCase()] : 0) +
          (tensOnes ? ONES[tensOnes.toLowerCase()] : 0) +
          (ones ? ONES[ones.toLowerCase()] : 0)
      )
  );
  // "twenty five" .. "ninety nine" (any tens+ones pair, not just x5)
  norm = norm.replace(
    new RegExp(`\\b(${tensAlt})\\s+(${onesAlt})\\b`, 'gi'),
    (_m, tens, ones) => String(TENS[tens.toLowerCase()] + ONES[ones.toLowerCase()])
  );
  // Longest first so multi-word entries ("twenty five" in the table)
  // can never be partially consumed by a shorter entry.
  for (const [word, val] of Object.entries(NUMBER_WORDS).sort(
    (a, b) => b[0].length - a[0].length
  )) {
    norm = norm.replace(new RegExp(`\\b${word}\\b`, 'gi'), String(val));
  }

  // 6b. P3-A6 spoken decimals: "82 point 5" / "eighty two point
  // five" (words already folded to digits above) -> "82.5";
  // digit-by-digit "82 point 2 5" -> "82.25". The digit run stops
  // at any connector ("82 point 5 pe 5" keeps reps separate).
  // A leading "point five" is 0.5. Runs BEFORE the "80 p 5"
  // connector fold would see it — that fold is digit-p-digit and
  // "point" never matches it, so order vs step 5 is safe.
  norm = norm.replace(
    /\b(\d+)\s+point\s+(\d(?:\s+\d)*)\b/g,
    (_m, whole: string, frac: string) => `${whole}.${frac.replace(/\s+/g, '')}`
  );
  norm = norm.replace(/\bpoint\s+(\d(?:\s+\d)*)\b/g,
    (_m, frac: string) => `0.${frac.replace(/\s+/g, '')}`);

  // 7. Collapse spacing
  norm = norm.replace(/\s+/g, ' ').trim();
  return norm;
}

/**
 * High-speed local regex parser for Hinglish gym logs
 */
export function parseHinglishWorkoutVoice(
  rawText: string,
  fallbackExerciseName?: string,
  defaultUnit: 'kg' | 'lbs' = 'kg'
): VoiceWorkoutResult | null {
  if (!rawText || !rawText.trim()) return null;

  const normalized = normalizeVoiceTranscript(rawText);

  // 1. Detect Exercise Name if spoken. FUNC-54: LONGEST alias wins —
  // first-alias-wins misidentified variants ("incline bench" matched
  // Bench Press via "bench", "front squat" matched Squat, "hammer
  // curl" matched Dumbbell Curl via "curl", "tricep dip" matched
  // Tricep Pushdown via "tricep"). Ties keep dictionary order.
  let matchedExercise: string | undefined = undefined;
  let matchedAliasLength = 0;
  for (const [canonical, aliases] of Object.entries(EXERCISE_ALIASES)) {
    for (const alias of aliases) {
      if (alias.length <= matchedAliasLength) continue;
      const aliasReg = new RegExp(`\\b${alias}\\b`, 'i');
      if (aliasReg.test(normalized)) {
        matchedExercise = canonical;
        matchedAliasLength = alias.length;
      }
    }
  }

  const effectiveExercise = matchedExercise || fallbackExerciseName;

  // 2. Detect Set Number if spoken (e.g. "set 2", "second set", "pehla set")
  let setIndex: number | undefined = undefined;
  const setMatch = normalized.match(/\b(?:set|st)\s*(\d+)\b/i);
  if (setMatch) {
    setIndex = parseInt(setMatch[1], 10);
    // FUNC-54: "set 0" (or an absurd set number) is not a real set —
    // reject the utterance instead of silently logging it somewhere.
    if (!Number.isInteger(setIndex) || setIndex < 1 || setIndex > 20) return null;
  } else if (/\b(?:pehla|first|1st)\s*set\b/i.test(normalized)) {
    setIndex = 1;
  } else if (/\b(?:doosra|second|2nd)\s*set\b/i.test(normalized)) {
    setIndex = 2;
  } else if (/\b(?:teesra|third|3rd)\s*set\b/i.test(normalized)) {
    setIndex = 3;
  }

  // 3. Detect RPE (e.g. "rpe 8", "rpe 8.5", "rp 8", "rate 8")
  let rpe: number | undefined = undefined;
  const rpeMatch = normalized.match(/\b(?:rpe|rp|rate)\s*(\d+(?:\.\d+)?)\b/i);
  if (rpeMatch) {
    const parsedRpe = parseFloat(rpeMatch[1]);
    if (parsedRpe >= 1 && parsedRpe <= 10) {
      rpe = parsedRpe;
    }
  }

  // Isolate numbers by stripping RPE, set index, and exercise name to avoid interference
  let cleanForNumbers = normalized;
  if (rpeMatch) cleanForNumbers = cleanForNumbers.replace(rpeMatch[0], ' ');
  if (setMatch) cleanForNumbers = cleanForNumbers.replace(setMatch[0], ' ');
  cleanForNumbers = cleanForNumbers.replace(/\b(?:pehla|doosra|teesra|first|second|third|1st|2nd|3rd)\s*set\b/gi, ' ');
  if (matchedExercise) {
    for (const alias of EXERCISE_ALIASES[matchedExercise] || []) {
      cleanForNumbers = cleanForNumbers.replace(new RegExp(`\\b${alias}\\b`, 'gi'), ' ');
    }
  }

  // P3-A6 plate slang: "two plates" = that many plates PER SIDE on
  // the standard bar (lbs: 45 bar + 45s -> 135/225/315; kg: 20 bar
  // + 20s -> 60/100/140). "a plate and a quarter/half" and "two and
  // a half plates" carry the fractional plate. "empty bar" / "just
  // the bar" is the bar alone (normalization folds "bar" -> "rep",
  // so the regex accepts that form). Unit: an explicit spoken kg/lbs wins,
  // else the profile default — the phrase is rewritten to an
  // explicit "<weight><unit>" so every pattern below (and the
  // FUNC-15 spoken-unit capture) sees it unchanged.
  {
    const slangUnit: Unit = /\blbs\b/i.test(cleanForNumbers)
      ? 'lbs'
      : /\bkg\b/i.test(cleanForNumbers)
        ? 'kg'
        : defaultUnit;
    const bar = slangUnit === 'lbs' ? 45 : 20;
    const plate = slangUnit === 'lbs' ? 45 : 20;
    const fracOf = (w?: string) => (w === 'quarter' ? 0.25 : w === 'half' ? 0.5 : 0);
    cleanForNumbers = cleanForNumbers
      .replace(
        /\b(\d+(?:\.\d+)?)\s*(?:and\s+a\s+(quarter|half)\s+)?plates?(?:\s*(?:kg|lbs))?\b/gi,
        (_m, n: string, frac?: string) =>
          `${bar + 2 * plate * (parseFloat(n) + fracOf(frac))}${slangUnit}`
      )
      .replace(
        /\ba\s+plate(?:\s+and\s+a\s+(quarter|half))?(?:\s*(?:kg|lbs))?\b/gi,
        (_m, frac?: string) => `${bar + 2 * plate * (1 + fracOf(frac))}${slangUnit}`
      )
      // P4-A6V (Batch 17): bare forms without the article —
      // "plate and a half" = 1.5 plates/side, "half plate" (also
      // "a half plate") = 0.5 plates/side. Unit-aware like the
      // rest of the slang (lbs 135/90, kg 80/40).
      .replace(
        /\bplate\s+and\s+a\s+(quarter|half)(?:\s*(?:kg|lbs))?\b/gi,
        (_m, frac: string) => `${bar + 2 * plate * (1 + fracOf(frac))}${slangUnit}`
      )
      .replace(
        /\b(?:a\s+)?(quarter|half)\s+plate(?:\s*(?:kg|lbs))?\b/gi,
        (_m, frac: string) => `${bar + 2 * plate * fracOf(frac)}${slangUnit}`
      )
      .replace(/\b(?:empty|just\s+the)\s+(?:bar|rep)(?:\s*(?:kg|lbs))?\b/gi, `${bar}${slangUnit}`);
  }

  let weight: number | null = null;
  let reps: number | null = null;
  // FUNC-15: capture the spoken unit wherever a pattern sees one.
  // Normalization has already folded kilo/kgs/किलो → kg and
  // pound(s)/पाउंड → lbs, so kg|lbs is the whole vocabulary here.
  let spokenUnit: Unit | undefined = undefined;
  const asUnit = (u: string | undefined): Unit | undefined =>
    u ? (u.toLowerCase() as Unit) : undefined;

  // Pattern 1: Weight + Connector (pe, x, for, at) + Reps
  // "80 pe 5", "82.5 pe 5", "100 x 3", "80 for 5", "225 lbs for 5"
  const p1 = cleanForNumbers.match(/(\d+(?:\.\d+)?)\s*(kg|lbs)?\s*(?:pe|x|for|at)\s*(\d+)(?!\.\d)/i);
  if (p1) {
    weight = parseFloat(p1[1]);
    spokenUnit = asUnit(p1[2]);
    reps = parseInt(p1[3], 10);
  }

  // Pattern 2: Reps first, then Weight
  // "5 rep 80 kg", "5 rep 80 pe", "5 rep at 80", "5 rep 225 lbs"
  if (weight === null || reps === null) {
    const p2 = cleanForNumbers.match(/(\d+)\s*rep\s*(?:pe|at|of|for|with)?\s*(\d+(?:\.\d+)?)\s*(kg|lbs)?/i);
    if (p2) {
      reps = parseInt(p2[1], 10);
      weight = parseFloat(p2[2]);
      spokenUnit = asUnit(p2[3]);
    }
  }

  // Pattern 3: "5 at 80" (reps at weight)
  if (weight === null || reps === null) {
    const p3 = cleanForNumbers.match(/(\d+)\s*at\s*(\d+(?:\.\d+)?)\s*(kg|lbs)?/i);
    if (p3) {
      reps = parseInt(p3[1], 10);
      weight = parseFloat(p3[2]);
      spokenUnit = asUnit(p3[3]);
    }
  }

  // Pattern 4: Explicit units: "80 kg 5 rep" or "80 kg 5"
  if (weight === null || reps === null) {
    const p4 = cleanForNumbers.match(/(\d+(?:\.\d+)?)\s*(kg|lbs)\s*(\d+)(?:\s*rep)?/i);
    if (p4) {
      weight = parseFloat(p4[1]);
      spokenUnit = asUnit(p4[2]);
      reps = parseInt(p4[3], 10);
    }
  }

  // Pattern 5: STT heard "80 . 5" (spaced dot) where "pe" was misheard
  // as a decimal dot. FUNC-54: an UNSPACED lone decimal ("82.5") is a
  // weight with no reps spoken — it must NOT become 82 × 5.
  if (weight === null || reps === null) {
    const p5 = cleanForNumbers.match(/(\d+)\s+\.\s+(\d+)/);
    if (p5) {
      const wCand = parseFloat(p5[1]);
      const rCand = parseInt(p5[2], 10);
      // If whole number is typical bar/dumbbell weight (>= 20) and decimal is typical rep count (1 to 20)
      if (wCand >= 20 && rCand >= 1 && rCand <= 20) {
        weight = wCand;
        reps = rCand;
      }
    }
  }

  // Pattern 6: Two standalone numbers (e.g. "80 5", "bench 80 5")
  if (weight === null || reps === null) {
    const nums = cleanForNumbers.match(/\b\d+(?:\.\d+)?\b/g);
    if (nums && nums.length >= 2) {
      const n1 = parseFloat(nums[0]);
      const n2 = parseFloat(nums[1]);
      // Intelligent orientation check:
      // If first number is <= 25 and second is >= 35, they said reps first (e.g. "5 80")
      // FUNC-54: reps must be a whole number — "80 5.5" is not 80 × 5.
      if (n1 <= 25 && n2 >= 35) {
        if (Number.isInteger(n1)) {
          reps = n1;
          weight = n2;
        }
      } else if (Number.isInteger(n2)) {
        weight = n1;
        reps = n2;
      }
    }
  }

  // Pattern 7: Bodyweight with reps e.g. "0kg 10 rep" or "bodyweight 10 reps"
  if ((weight === null || reps === null) && /0kg/i.test(cleanForNumbers)) {
    const rMatch = cleanForNumbers.match(/(\d+)\s*rep/i) || cleanForNumbers.match(/\b\d+\b/);
    if (rMatch) {
      weight = 0;
      reps = parseInt(rMatch[1] || rMatch[0], 10);
    }
  }

  // Patterns 5–7 carry no unit slot; a standalone spoken unit token
  // ("225 5 lbs") still counts as spoken.
  if (spokenUnit === undefined) {
    const unitToken = cleanForNumbers.match(/\b(kg|lbs)\b/i);
    if (unitToken) spokenUnit = asUnit(unitToken[1]);
  }
  const unit: Unit = spokenUnit ?? defaultUnit;

  // Validate results. FUNC-54: upper bounds — the same ceilings manual
  // entry applies (500 kg-equivalent, 100 reps), in the SPOKEN unit so
  // a legit 600 lbs is not clamped as 600 kg. Previously "9999 pe 999"
  // parsed verbatim and only the apply path's clamp saved the log.
  if (weight !== null && reps !== null && Number.isFinite(weight) && Number.isFinite(reps) && weight >= 0 && reps > 0) {
    weight = clampWorkoutWeight(weight, unit);
    reps = clampWorkoutReps(reps);
    if (reps < 1) return null;
    const exLabel = effectiveExercise ? `${effectiveExercise}: ` : '';
    const rpeLabel = rpe ? ` • RPE ${rpe}` : '';
    // FUNC-15: label the SPOKEN unit, not the profile default.
    const summary = `${exLabel}${weight}${unit} × ${reps} reps${rpeLabel}`;

    return {
      exerciseName: effectiveExercise,
      weight,
      unit,
      reps,
      rpe,
      setIndex,
      confidence: 'high',
      rawTranscript: rawText,
      summary,
    };
  }

  return null;
}

export type VoiceApplyError =
  | 'invalid-values'
  | 'exercise-not-found'
  | 'set-out-of-range'
  | 'set-completed';

export type VoiceApplyOutcome =
  | { ok: true; exercises: WorkoutExercise[]; exerciseIdx: number; setIdx: number }
  | { ok: false; error: VoiceApplyError };

/**
 * FUNC-15: apply a parsed voice result to the active session.
 * Pure (no mutation of the input) so the safety rules are unit-testable;
 * ActiveWorkoutScreen's handler is a thin wrapper that toasts on !ok.
 *
 * Rules (previously: substring match either direction with silent
 * fallback to the active exercise, completed sets overwritten,
 * out-of-range set index appended, weight written unconverted):
 * - weight must be finite and >= 0; reps an integer in 1..100.
 * - A named exercise must match a session exercise EXACTLY
 *   (trimmed, case-insensitive). No match → error, no write.
 *   No exercise named → the active exercise.
 * - Explicit setIndex must exist; out-of-range → error, no append.
 *   Otherwise the first incomplete, non-skipped WORKING set is
 *   targeted (P2-F8; a pending warm-up only if none).
 * - A completed target set is NEVER overwritten silently → error.
 *   (No confirm dialog is wired here; the caller tells the user to
 *   pick an incomplete set or edit manually.)
 * - Weight is converted from result.unit (spoken) into the target
 *   set's unit (set.unit || userUnit) via convertWeight, then clamped
 *   with the same clampWorkoutWeight manual entry uses.
 * - Only when no setIndex was spoken AND every set is completed or
 *   skipped is a new set appended (the spoken set is extra work);
 *   its weight is converted into userUnit.
 */
export function applyVoiceResultToExercises(
  exercises: WorkoutExercise[],
  result: VoiceWorkoutResult,
  opts: { activeExerciseIdx: number; userUnit: Unit }
): VoiceApplyOutcome {
  if (
    !Number.isFinite(result.weight) ||
    result.weight < 0 ||
    (result.unit !== 'kg' && result.unit !== 'lbs') ||
    !Number.isInteger(result.reps) ||
    result.reps < 1 ||
    result.reps > 100
  ) {
    return { ok: false, error: 'invalid-values' };
  }

  let exerciseIdx = opts.activeExerciseIdx;
  const named = result.exerciseName?.trim();
  if (named) {
    const target = named.toLowerCase();
    exerciseIdx = exercises.findIndex((ex) => ex.name.trim().toLowerCase() === target);
    if (exerciseIdx === -1) return { ok: false, error: 'exercise-not-found' };
  }
  const exercise = exercises[exerciseIdx];
  if (!exercise) return { ok: false, error: 'exercise-not-found' };

  const validRpe =
    typeof result.rpe === 'number' && Number.isFinite(result.rpe) && result.rpe >= 1 && result.rpe <= 10
      ? result.rpe
      : undefined;

  let setIdx: number;
  if (result.setIndex !== undefined && result.setIndex !== null) {
    if (
      !Number.isInteger(result.setIndex) ||
      result.setIndex < 1 ||
      result.setIndex > exercise.sets.length
    ) {
      return { ok: false, error: 'set-out-of-range' };
    }
    setIdx = result.setIndex - 1;
    if (isActiveSetCompleted(exercise.sets[setIdx])) {
      return { ok: false, error: 'set-completed' };
    }
  } else {
    // P2-F8: implicit targeting prefers the first incomplete
    // WORKING set — a pending warm-up used to absorb the spoken
    // working weight (and warm-ups are excluded from PR/adherence
    // math, so the log effectively vanished). The warm-up is the
    // fallback only when no working set is incomplete. Explicit
    // setIndex above is unchanged: "set 1" means set 1.
    setIdx = exercise.sets.findIndex(
      (s) => !s.isWarmup && !isActiveSetCompleted(s) && s.status !== 'skipped'
    );
    if (setIdx === -1) {
      setIdx = exercise.sets.findIndex(
        (s) => !isActiveSetCompleted(s) && s.status !== 'skipped'
      );
    }
  }

  let nextSets: WorkoutSet[];
  if (setIdx === -1) {
    // No incomplete set and no explicit index: append the extra set.
    const weight = clampWorkoutWeight(
      convertWeight(result.weight, result.unit, opts.userUnit),
      opts.userUnit
    );
    nextSets = [
      ...exercise.sets,
      {
        weight,
        reps: result.reps,
        unit: opts.userUnit,
        rpe: validRpe,
        completed: true,
        status: 'completed',
        prescribedWeight: weight,
        prescribedReps: result.reps,
        prescribedRpe: validRpe,
        prescribedUnit: opts.userUnit,
      },
    ];
    setIdx = nextSets.length - 1;
  } else {
    const targetSet = exercise.sets[setIdx];
    const targetUnit: Unit = targetSet.unit || opts.userUnit;
    const weight = clampWorkoutWeight(
      convertWeight(result.weight, result.unit, targetUnit),
      targetUnit
    );
    nextSets = exercise.sets.map((s, i) =>
      i === setIdx
        ? {
            ...s,
            weight,
            unit: targetUnit,
            reps: result.reps,
            rpe: validRpe ?? s.rpe,
            completed: true,
            status: 'completed' as const,
          }
        : s
    );
  }

  return {
    ok: true,
    exercises: exercises.map((ex, i) => (i === exerciseIdx ? { ...ex, sets: nextSets } : ex)),
    exerciseIdx,
    setIdx,
  };
}

/**
 * FUNC-16: session guard for the voice modal's async work.
 *
 * - Generation: begin() starts a new listening session, invalidate()
 *   ends one (modal close). Async work captures the generation before
 *   awaiting and must bail if isCurrent(gen) is false afterwards, so a
 *   late AI response can never set state / auto-apply after close or
 *   into a newer session.
 * - Dedupe: tryProcess() returns true once per cleaned transcript per
 *   session, so the silence timer and recognizer onEnd cannot both
 *   process (and double-apply / double-fetch) the same utterance.
 *   begin()/resetProcessed() re-arm it for the next utterance.
 */
export class VoiceSessionGuard {
  private generation = 0;
  private lastProcessed: string | null = null;

  begin(): number {
    this.generation += 1;
    this.lastProcessed = null;
    return this.generation;
  }

  invalidate(): void {
    this.generation += 1;
  }

  current(): number {
    return this.generation;
  }

  isCurrent(gen: number): boolean {
    return gen === this.generation;
  }

  resetProcessed(): void {
    this.lastProcessed = null;
  }

  tryProcess(transcript: string): boolean {
    const cleaned = transcript.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!cleaned || cleaned === this.lastProcessed) return false;
    this.lastProcessed = cleaned;
    return true;
  }
}

/**
 * Checks whether speech recognition can be attempted on this platform.
 * In the native app the OS recognizer is used, so support is assumed here —
 * a missing speech service or denied permission is reported explicitly via
 * the recognizer's onError ('unavailable' / 'not-allowed') when starting.
 */
export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return true;
  return Boolean(
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition
  );
}

type SpeechRecognizerCallbacks = {
  onResult: (transcript: string, isFinal: boolean) => void;
  onError: (error: string) => void;
  onEnd: () => void;
  lang?: string;
};

/**
 * Native (Capacitor) recognizer backed by @capacitor-community/speech-recognition.
 * Exposes the same { start, stop, abort } surface as the Web Speech object.
 *
 * P3-G1 (Batch 15): the plugin (v7) exposes NO offline/on-device
 * option — UtteranceOptions is language/maxResults/prompt/popup/
 * partialResults only, and its Android side uses the standard
 * SpeechRecognizer.createSpeechRecognizer (usually Google's speech
 * service, server-side unless an offline pack is installed), never
 * createOnDeviceSpeechRecognizer / EXTRA_PREFER_OFFLINE. Copy must
 * therefore say audio MAY go to the speech service; do not restore
 * an on-device claim without a plugin fork that forces it.
 *
 * Plugin quirks handled here (verified against the v7 Android source):
 * - start() rejects unless RECORD_AUDIO is already granted, so permissions
 *   are checked/requested first.
 * - With partialResults=true the start() promise resolves immediately and the
 *   FINAL transcript also arrives through the 'partialResults' event — after
 *   'listeningState: stopped' fires (onEndOfSpeech precedes onResults), so
 *   finalization waits a short grace period for that trailing event.
 * - Recognition errors emit no events at all, so an isListening() watchdog
 *   finalizes the session if the OS recognizer dies silently.
 */
function createNativeSpeechRecognizer(callbacks: SpeechRecognizerCallbacks) {
  let plugin: SpeechRecognitionPlugin | null = null;
  let handles: PluginListenerHandle[] = [];
  let latest = '';
  let ended = false;
  let aborted = false;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let finalizeTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = async () => {
    if (watchdog) {
      clearInterval(watchdog);
      watchdog = null;
    }
    if (finalizeTimer) {
      clearTimeout(finalizeTimer);
      finalizeTimer = null;
    }
    const toRemove = handles;
    handles = [];
    for (const h of toRemove) {
      try {
        await h.remove();
      } catch {}
    }
  };

  const finalize = (graceMs = 0) => {
    if (ended || aborted) return;
    const run = async () => {
      if (ended || aborted) return;
      ended = true;
      const text = latest.trim();
      await cleanup();
      if (text) {
        callbacks.onResult(text, true);
      }
      callbacks.onEnd();
    };
    if (graceMs > 0) {
      if (finalizeTimer) clearTimeout(finalizeTimer);
      finalizeTimer = setTimeout(() => {
        void run();
      }, graceMs);
    } else {
      void run();
    }
  };

  const fail = async (error: 'not-allowed' | 'unavailable') => {
    if (ended || aborted) return;
    ended = true;
    await cleanup();
    callbacks.onError(error);
    callbacks.onEnd();
  };

  const start = async () => {
    try {
      const mod = await import('@capacitor-community/speech-recognition');
      plugin = mod.SpeechRecognition;
    } catch {
      await fail('unavailable');
      return;
    }
    if (aborted) return;

    try {
      // The plugin's start() hard-rejects without a granted permission,
      // so run the permission flow explicitly first.
      let perm = await plugin.checkPermissions();
      if (perm.speechRecognition !== 'granted') {
        perm = await plugin.requestPermissions();
      }
      if (perm.speechRecognition !== 'granted') {
        await fail('not-allowed');
        return;
      }

      const avail = await plugin.available();
      if (!avail.available) {
        await fail('unavailable');
        return;
      }
      if (aborted) return;

      handles.push(
        await plugin.addListener('partialResults', (data) => {
          const text = (data.matches || []).filter(Boolean).join(' ').trim();
          if (text) {
            latest = text;
            if (!ended && !aborted) {
              callbacks.onResult(text, false);
            }
          }
        })
      );
      handles.push(
        await plugin.addListener('listeningState', (data) => {
          if (data.status === 'stopped') {
            // Final transcript event trails this one — give it a grace window.
            finalize(400);
          }
        })
      );

      await plugin.start({
        language: callbacks.lang || 'en-IN',
        maxResults: 3,
        partialResults: true,
        popup: false,
      });

      // Errors inside the OS recognizer emit no plugin events; poll instead.
      watchdog = setInterval(() => {
        if (ended || aborted || !plugin) return;
        void plugin
          .isListening()
          .then(({ listening }) => {
            if (!listening) finalize(300);
          })
          .catch(() => {});
      }, 700);
    } catch {
      await fail('unavailable');
    }
  };

  return {
    start: () => {
      void start();
    },
    stop: () => {
      if (plugin) {
        void plugin.stop().catch(() => {});
      }
    },
    abort: () => {
      aborted = true;
      void cleanup();
      if (plugin) {
        void plugin.stop().catch(() => {});
      }
    },
  };
}

/**
 * Creates a continuous speech recognizer with Indian English or Hindi.
 * Native app → OS recognizer via the Capacitor plugin; browser → Web Speech.
 * Both expose { start, stop, abort } and the same callback contract.
 */
export function createSpeechRecognizer(callbacks: SpeechRecognizerCallbacks) {
  if (typeof window === 'undefined') return null;

  if (Capacitor.isNativePlatform()) {
    return createNativeSpeechRecognizer(callbacks);
  }

  const SpeechRecognition =
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition;

  if (!SpeechRecognition) return null;

  const recognition = new SpeechRecognition();
  // 'en-IN' (Indian English) handles Hinglish words like "pe", "mara", "sau", "kilo" best
  recognition.lang = callbacks.lang || 'en-IN';
  recognition.continuous = true; // KEEP LISTENING so phrases aren't cut off prematurely!
  recognition.interimResults = true;
  recognition.maxAlternatives = 3;

  recognition.onresult = (event: any) => {
    let fullTranscript = '';
    let hasFinal = false;

    // Accumulate the entire transcript across all result segments
    for (let i = 0; i < event.results.length; ++i) {
      const item = event.results[i];
      if (item && item[0]) {
        fullTranscript += item[0].transcript + ' ';
        if (item.isFinal) {
          hasFinal = true;
        }
      }
    }

    const clean = fullTranscript.trim();
    if (clean) {
      callbacks.onResult(clean, hasFinal);
    }
  };

  recognition.onerror = (event: any) => {
    // 'no-speech' is a normal browser event during natural pauses
    if (event.error === 'no-speech') return;
    callbacks.onError(event.error || 'Speech recognition error');
  };

  recognition.onend = () => {
    callbacks.onEnd();
  };

  return recognition;
}
