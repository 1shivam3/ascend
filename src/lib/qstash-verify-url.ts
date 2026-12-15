/**
 * SEC-11: the URL claim QStash signatures are verified against.
 *
 * receiver.verify() without `url` accepts a valid QStash signature
 * minted for ANY endpoint in the same Upstash account. Pinning the
 * claim to the dispatch endpoint means a signature issued for some
 * other destination cannot authorize a dispatch run here.
 *
 * The value must match the destination the schedule was created
 * with (scripts/qstash-manage.mjs defaults to the canonical
 * production URL). NEXT_PUBLIC_SITE_URL / NEXT_PUBLIC_APP_URL
 * override for a future custom domain — if either is set, the
 * QStash schedule destination must be recreated to match, or
 * verification fails closed (dispatch stops, nothing is sent).
 */
export function dispatchUrlForQStashVerify(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw =
    env.NEXT_PUBLIC_SITE_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || '';
  const origin = raw.replace(/\/+$/, '');
  const base = /^https:\/\/[^/]+$/.test(origin)
    ? origin
    : 'https://ascendtonext.vercel.app';
  return `${base}/api/notifications/dispatch`;
}
