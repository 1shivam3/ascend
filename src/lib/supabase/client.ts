import { createClient as createSupabaseClient, SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseCredentials } from './config';
import { fetchWithTimeout, SUPABASE_CLIENT_TIMEOUT_MS } from './fetch-timeout';
import { MAX_SUPABASE_REQUEST_BODY_CHARS } from '../payload-caps';

/** P3-H2: client-side request-body ceiling (see getSupabase). */
export { MAX_SUPABASE_REQUEST_BODY_CHARS };

let clientInstance: SupabaseClient | null = null;
let lastKnownUrl = '';
let lastKnownKey = '';

export function getSupabase(): SupabaseClient | null {
  if (typeof window === 'undefined') return null;

  const { url, anonKey, isConfigured } = getSupabaseCredentials();

  if (!isConfigured) {
    clientInstance = null;
    return null;
  }

  // Reuse existing instance if credentials haven't changed
  if (clientInstance && lastKnownUrl === url && lastKnownKey === anonKey) {
    return clientInstance;
  }

  try {
    clientInstance = createSupabaseClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // P3-H1 (Batch 15): PKCE only, and supabase-js must NOT
        // auto-consume callback material from the URL. Callbacks
        // (?code= web/native) are exchanged explicitly, gated on a
        // fresh sign-in intent (auth-callback.ts / native-auth.ts);
        // implicit #access_token links are stripped and refused.
        // FIXED-NEEDS-DEVICE: native round trip + redirect allowlist.
        flowType: 'pkce',
        detectSessionInUrl: false,
      },
      // REL-3: every request (REST + auth) is time-bounded so a hung
      // connection fails into the sync backoff instead of wedging
      // the engine for the session.
      // P3-H2 client guard: refuse pathological request bodies
      // before they leave the device (a corrupted slice must fail
      // locally, not fill the shared DB). 16 MB sits far above a
      // legitimate 200-row upsert chunk or the user_state document
      // (DB caps in migration 2026121503 are far tighter per row).
      global: {
        fetch: (input, init) => {
          const body = init?.body;
          if (typeof body === 'string' && body.length > MAX_SUPABASE_REQUEST_BODY_CHARS) {
            return Promise.reject(
              new Error('payload_too_large_client_guard'),
            );
          }
          return fetchWithTimeout(SUPABASE_CLIENT_TIMEOUT_MS)(input, init);
        },
      },
    });
    lastKnownUrl = url;
    lastKnownKey = anonKey;
    return clientInstance;
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
    return null;
  }
}
