/**
 * api-client.ts — single entry point for every /api/* call.
 *
 * Web/PWA: NEXT_PUBLIC_API_BASE_URL is unset, base is '' and calls
 * stay same-origin (Vercel serves pages + API routes together).
 *
 * Native (Capacitor bundled shell): the app origin is
 * https://localhost and there is no server in the bundle, so the
 * native build (scripts/build-native.mjs) bakes
 * NEXT_PUBLIC_API_BASE_URL=https://ascendtonext.vercel.app and every
 * call goes to the production API cross-origin. The API middleware
 * allowlists the native origins for CORS (src/middleware.ts).
 *
 * NEXT_PUBLIC_API_BASE_URL is a public URL, not a secret.
 */

const RAW_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '';

/** Normalized base: no trailing slash. '' means same-origin. */
export const API_BASE_URL = RAW_BASE.replace(/\/+$/, '');

/**
 * Join an API path onto the configured base.
 * `path` must start with '/api/'. Query strings pass through.
 */
export function apiUrl(path: string): string {
  if (!path.startsWith('/')) {
    throw new Error(`apiUrl path must start with "/": ${path}`);
  }
  return `${API_BASE_URL}${path}`;
}

/** fetch() against the API base. Same signature as window.fetch. */
export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(apiUrl(path), init);
}
