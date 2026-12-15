/**
 * redact.ts — secret scrubbing shared by client and server error
 * paths (Batch 8, REL-5). Extracted from server-security.ts so
 * client error reporting does not pull server credential getters
 * into the browser bundle. server-security re-exports this for
 * existing importers.
 */

/**
 * Redacts any potential API keys, tokens, or credentials from
 * error strings or logs.
 */
export function redactSecrets(message: string): string {
  if (!message) return '';
  return message
    .replace(/AIzaSy[A-Za-z0-9_-]{33}/g, '[REDACTED_API_KEY]')
    .replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED_API_KEY]')
    .replace(/sk-or-[A-Za-z0-9_-]+/g, '[REDACTED_API_KEY]')
    .replace(/re_[A-Za-z0-9_-]+/g, '[REDACTED_API_KEY]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, '[REDACTED_JWT]')
    .replace(/((?:api_?key|key|token|secret|password)\s*[:=]\s*)["']?[A-Za-z0-9_.-]+["']?/gi, '$1[REDACTED]')
    .replace(/del_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]')
    .replace(/bearer\s+[A-Za-z0-9_.-]+/gi, 'Bearer [REDACTED]');
}

/** Scrub + cap an error message for reporting/logging. */
export function scrubErrorMessage(error: unknown, maxLength = 300): string {
  const raw =
    error instanceof Error ? error.message : String(error ?? 'Unknown error');
  return redactSecrets(raw).slice(0, maxLength);
}
