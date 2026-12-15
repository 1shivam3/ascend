/**
 * Strict client-IP parsing + canonicalization (Phase-2 P2-S5).
 *
 * The old check (/^[0-9a-fA-F:.]+$/, <=45 chars) accepted non-IPs
 * ('....', ':::', '1.2.3.4.5', '999.999.999.999') and treated every
 * textual form of one IPv6 address (::1 vs 0:0:0:0:0:0:0:1, leading
 * zeros, case) as a distinct rate-limit bucket. This module is the
 * single implementation shared by lib/rate-limit.ts (Node) and
 * src/middleware.ts (Edge) — it must stay dependency-free and use no
 * Node APIs so the Edge bundle can import it.
 *
 * Canonical form: IPv4 as dotted decimal without leading zeros;
 * IPv4-mapped IPv6 (::ffff:a.b.c.d and the hex form) folds to the
 * IPv4 form so one client gets one bucket; other IPv6 in RFC 5952
 * style (lowercase, no leading zeros, longest zero run >= 2 groups
 * compressed with '::', first run wins on ties).
 */

function parseIpv4(value: string): number[] | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function formatIpv4(octets: number[]): string {
  return octets.join('.');
}

function parseIpv6Groups(value: string): number[] | null {
  if (value.includes('%')) return null; // zone ids are not bucket keys
  let rest = value;

  // Embedded IPv4 tail (::ffff:1.2.3.4) counts as two groups.
  // Rewrite it textually to those two hex groups and parse normally:
  // '::1.2.3.4' -> '::102:304' (valid), while ':::1.2.3.4' ->
  // ':::102:304' still fails group validation below.
  if (rest.includes('.')) {
    const lastColon = rest.lastIndexOf(':');
    if (lastColon < 0) return null;
    const octets = parseIpv4(rest.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    rest = `${rest.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = rest.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const groups: number[] = [];
    for (const part of side.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      groups.push(parseInt(part, 16));
    }
    return groups;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseSide(halves[0]);
  const right = parseSide(halves[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  // '::' must compress at least one group.
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function formatIpv6(groups: number[]): string {
  // IPv4-mapped (::ffff:0:0/96) folds to dotted IPv4.
  if (
    groups.slice(0, 5).every((g) => g === 0) &&
    groups[5] === 0xffff
  ) {
    return formatIpv4([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }

  // Longest run of >= 2 zero groups (first on ties) becomes '::'.
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  let runLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (runStart < 0) runStart = i;
      runLen += 1;
      if (runLen > bestLen) {
        bestStart = runStart;
        bestLen = runLen;
      }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }

  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLen).join(':');
  return `${left}::${right}`;
}

/**
 * Parse + canonicalize one IP literal. Returns null for anything that
 * is not a strict IPv4/IPv6 address — callers bucket nulls together
 * ('unknown' / loopback) rather than minting a bucket per garbage
 * string. Surrounding [brackets] (some proxies emit them for IPv6)
 * are accepted and removed.
 */
export function canonicalizeIp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1).trim();
  }
  if (!value || value.length > 45) return null;

  if (!value.includes(':')) {
    const octets = parseIpv4(value);
    return octets ? formatIpv4(octets) : null;
  }
  const groups = parseIpv6Groups(value);
  return groups ? formatIpv6(groups) : null;
}

/**
 * Extract the canonical client IP from proxy headers.
 *
 * Trust model (unchanged, P1-2): only headers the hosting edge
 * writes are trusted — x-vercel-forwarded-for first (Vercel's own
 * copy of the client IP, P2-S5), then the first x-forwarded-for
 * entry. cf-connecting-ip / x-real-ip are NOT set by Vercel's edge,
 * so any client could send them and rotate buckets at will; they
 * stay ignored. A present-but-unparseable trusted header falls
 * through to the next trusted header, then to `fallback` (one shared
 * bucket — a limit, never a bypass, and never a crash).
 */
export function clientIpFromHeaders(
  headers: { get(name: string): string | null },
  fallback: string,
): string {
  for (const name of ['x-vercel-forwarded-for', 'x-forwarded-for']) {
    const header = headers.get(name);
    if (!header) continue;
    const first = header.split(',')[0];
    const canonical = canonicalizeIp(first);
    if (canonical) return canonical;
  }
  return fallback;
}
