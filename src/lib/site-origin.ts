/**
 * FUNC-99: the canonical public origin for share links.
 *
 * Share URLs must never be built from window.location.origin: in
 * the bundled Android shell that is https://localhost (dead on the
 * recipient's phone) and on a preview deployment it is a
 * throwaway preview host. Pin the production origin, overridable
 * only by the build-time NEXT_PUBLIC_SITE_URL (https only).
 */
const FALLBACK_ORIGIN = 'https://ascendtonext.vercel.app';

function resolveCanonicalOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '');
  if (!raw) return FALLBACK_ORIGIN;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return `${parsed.protocol}//${parsed.host}`;
  } catch {
    // Unparseable override — fall through to canonical.
  }
  return FALLBACK_ORIGIN;
}

export const CANONICAL_SITE_ORIGIN = resolveCanonicalOrigin();
