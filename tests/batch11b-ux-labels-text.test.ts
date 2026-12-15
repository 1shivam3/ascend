/**
 * Batch 11b — UX-5 input labels + UX-8 text-size promotion.
 *
 * Source-scan pins (no DOM in this suite):
 *  1. Every <input>/<select>/<textarea> in src carries an accessible
 *     name: aria-label/aria-labelledby, an id matched by a label
 *     htmlFor in the same file, or a wrapping <label>. No file
 *     exclusions (the Batch 11b PERF-owned list shrank to zero when
 *     the remainder pass labelled those files, src/app and
 *     src/features/form-coach included); the sole carve-out is
 *     ui/TextInput, which forwards {...rest} so the name comes from
 *     its callers (pinned separately).
 *  2. Text floor: no sub-11px arbitrary sizes in src, and no
 *     content-bearing <p> left at text-2xs (11px is meta-only: eyebrow/
 *     uppercase labels, badges/chips, timestamps, units, dense counts).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(process.cwd(), 'src');

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

/** Strip block comments so `<select>` mentioned in prose is not a site. */
// Only JSX {/* */} and line-start docblocks: a blanket /* */ strip
// would eat accept="video/*" and the tag carrying it.
const stripComments = (src: string) =>
  src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^\s*\/\*[\s\S]*?\*\//gm, '')
    .replace(/^\s*\/\/.*$/gm, '');

/** JSX opening tags with their spans (brace/quote aware). */
function openingTags(src: string): { start: number; end: number; tag: string; text: string }[] {
  const out: { start: number; end: number; tag: string; text: string }[] = [];
  const re = /<([a-zA-Z][\w.]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 0;
    let quote: string | null = null;
    while (i < src.length) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
      i++;
    }
    out.push({ start: m.index, end: i + 1, tag: m[1], text: src.slice(m.index, i + 1) });
  }
  return out;
}

describe('UX-5: every form control in src has an accessible name', () => {
  it('no unlabelled input/select/textarea anywhere in src (zero exclusions)', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      const htmlFors = new Set(
        [...src.matchAll(/htmlFor=(?:"([^"]+)"|\{`([^`]+)`\}|\{"([^"]+)"\})/g)].flatMap((x) =>
          x.slice(1).filter(Boolean),
        ),
      );
      const labelSpans = [...src.matchAll(/<label\b[\s\S]*?<\/label>/g)].map((x) => [
        x.index,
        x.index + x[0].length,
      ]);
      for (const t of openingTags(src)) {
        if (!['input', 'select', 'textarea'].includes(t.tag)) continue;
        if (file.endsWith('ui/TextInput.tsx')) continue; // forwards {...rest}
        if (/aria-label|aria-labelledby/.test(t.text)) continue;
        const id = t.text.match(/\bid=(?:"([^"]+)"|\{`([^`]+)`\}|\{"([^"]+)"\})/);
        const idVal = id?.slice(1).find(Boolean);
        if (idVal) {
          const prefix = idVal.split('${')[0];
          if ([...htmlFors].some((h) => h === idVal || (prefix && h.startsWith(prefix)))) continue;
        }
        if (labelSpans.some(([s, e]) => s <= t.start && t.start < e)) continue;
        const line = src.slice(0, t.start).split('\n').length;
        offenders.push(`${path.relative(process.cwd(), file)}:${line} <${t.tag}>`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('TextInput callers in src pass aria-label or id', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      for (const t of openingTags(src)) {
        if (t.tag !== 'TextInput') continue;
        if (!/aria-label|aria-labelledby|\bid=/.test(t.text)) {
          const line = src.slice(0, t.start).split('\n').length;
          offenders.push(`${path.relative(process.cwd(), file)}:${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('checkbox/radio rows are whole-row labels at least 44px tall', () => {
    // The rows fixed in Batch 11b; HydrationModal rows were already 44px.
    const rows: [string, string][] = [
      ['src/components/BarcodeScannerModal.tsx', 'min-h-[44px] cursor-pointer select-none'],
      ['src/components/GoalSelectorModal.tsx', 'p-3 min-h-[44px] rounded-xl'],
      ['src/components/ReportAIModal.tsx', 'p-2 min-h-[44px] rounded-lg border'],
      ['src/components/FeedbackModal.tsx', 'p-2.5 min-h-[44px] rounded-xl'],
    ];
    for (const [file, needle] of rows) {
      expect(fs.readFileSync(path.join(process.cwd(), file), 'utf8'), file).toContain(needle);
    }
  });
});

describe('UX-8: 11px is meta-only, nothing below the floor', () => {
  it('no sub-11px arbitrary text sizes in src', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const src = fs.readFileSync(file, 'utf8');
      if (/text-\[0\.(5625|625)rem\]/.test(src)) {
        offenders.push(path.relative(process.cwd(), file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no content paragraph left at text-2xs (eyebrow/uppercase excepted)', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(ROOT)) {
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      for (const t of openingTags(src)) {
        if (t.tag !== 'p' || !t.text.includes('text-2xs')) continue;
        if (/uppercase|section-title/.test(t.text)) continue;
        const line = src.slice(0, t.start).split('\n').length;
        offenders.push(`${path.relative(process.cwd(), file)}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('new UX-5 keys exist in both locales (parity)', () => {
    const en = fs.readFileSync(path.join(process.cwd(), 'src/lib/i18n/en.ts'), 'utf8');
    const hi = fs.readFileSync(path.join(process.cwd(), 'src/lib/i18n/hi.ts'), 'utf8');
    for (const key of ['progress.exerciseSelect', 'train.historySearchPlaceholder', 'prs.weightUnit', 'formCoach.validReps']) {
      expect(en, key).toContain(`'${key}':`);
      expect(hi, key).toContain(`'${key}':`);
    }
  });
});
