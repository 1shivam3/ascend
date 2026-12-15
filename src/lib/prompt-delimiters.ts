/**
 * Prompt delimiter isolation (Phase-2 P2-S4).
 *
 * AI routes wrap untrusted user text in XML-ish context tags
 * (<athlete_context>, <user_context>, ...) and instruct the model to
 * treat the contents as passive data. That isolation only holds if the
 * wrapped text cannot close the tag early and continue as apparent
 * instructions. scan-meal stripped </user_context> from userNotes
 * (SEC-8); the same class was open on coach, coach-chat, parse-meal,
 * and scan-meal's hiddenIngredients. This is the shared stripper.
 *
 * It removes opening AND closing forms, with optional whitespace and
 * attributes, case-insensitively, and repeats until stable so nested
 * constructions (<<user_context>user_context>) cannot reassemble a
 * tag after one pass. Non-string input yields '' so callers can use
 * it as a type guard at the same time (P2-S7).
 */

const DELIMITER_TAG =
  /<\s*\/?\s*(?:athlete_context|user_command|user_context|user_substitution|user_meal_query|user_transcript|hidden_ingredients)\b[^>]*>/gi;

export function stripPromptDelimiters(value: unknown): string {
  if (typeof value !== 'string') return '';
  let out = value;
  // Repeat until stable: removing an inner tag can join the halves of
  // an outer one (<<user_context>user_context> -> <user_context>).
  for (;;) {
    const next = out.replace(DELIMITER_TAG, '');
    if (next === out) return out;
    out = next;
  }
}

/**
 * JSON-stringify a structured payload for prompt interpolation with
 * delimiter tags stripped from every string inside it. Removing the
 * tag substring inside a JSON string value cannot break JSON syntax
 * (the tag contains no quote/backslash), so the result stays valid.
 */
export function promptJson(value: unknown): string {
  return stripPromptDelimiters(JSON.stringify(value ?? {}));
}
