# Supabase Roles, Privileges & RLS Policy Inventory

Why this file exists (final-release gauntlet, SEC-21): the project's
Row Level Security posture must be reviewable in reviewable SQL, not
only in the live database. Corrected 2026-12-15 (Phase-2 P2-S12):
migration filenames and the table inventory below are verified
against `supabase/migrations/` as it actually exists — the previous
revision cited nonexistent migration files, a phantom table, and
described `user_state` RLS as out-of-band SQL.

This document is the standing inventory. Keep it current: whenever a
migration adds, drops, or changes a policy or a grant, update the
matching section here in the same change.

## Roles

| Role | How the app uses it | Notes |
| --- | --- | --- |
| `anon` | Unauthenticated Supabase Auth / PostgREST traffic only (sign-in, sign-up). | No direct table privileges should be granted; RLS must deny by default. |
| `authenticated` | Signed-in users, via the anon key + user JWT. All per-user data access goes through RLS. | Policies must scope every row to `auth.uid() = user_id` (or the table's owner column). |
| `service_role` | Server-only: cron dispatch, account deletion, rate limiting, coach/multi-account admin. Used only through `SUPABASE_SERVICE_ROLE_KEY` on the server. | **Bypasses RLS entirely.** Never expose the key to the client; never ship it in the bundle or the APK. |
| `postgres` | Dashboard / SQL Editor administration only. | The only path that runs DDL in this project (there is no automated migration runner). |

## Application tables (owner column / RLS posture)

Per-user sync tables (owner-scoped RLS, `auth.uid() = user_id`;
`profiles` keys on `id`):

- `public.profiles` (`id`)
- `public.personal_records` (`user_id`)
- `public.workouts` (`user_id`)
- `public.meals` (`user_id`)
- `public.body_metrics` (`user_id`, `date`) — UNIQUE(`user_id`, `date`)
  enforced by `2026102903_body_metrics_unique_day.sql`.
- `public.daily_habits` (`user_id`)
- `public.planned_workouts` (`user_id`)
- `public.custom_barcodes` (`user_id`)
- `public.coach_blocks` (`user_id`) — coach block proposals.
  Policy (tracked SQL, `2026102701_add_coach_tables_and_plan_extras.sql`):
  "Users can manage own coach blocks"
  (SELECT/INSERT/UPDATE/DELETE, `auth.uid() = user_id`).
  Legacy live-only `owner access` policies are dropped by
  `2026102901_drop_legacy_coach_owner_access.sql`.
- `public.weekly_reviews` (`user_id`) — weekly coach reviews.
  Policy (tracked SQL, `2026102701_add_coach_tables_and_plan_extras.sql`):
  "Users can manage own weekly reviews"
  (SELECT/INSERT/UPDATE/DELETE, `auth.uid() = user_id`).
- `public.sync_tombstones` (`user_id`) — server-stamped deletion
  tombstones for the synced collections
  (`2026110501_sync_tombstones.sql`). Policy: "Users can manage own
  sync tombstones" (SELECT/INSERT/UPDATE/DELETE,
  `auth.uid() = user_id`). Grants: authenticated + service_role
  (account-deletion purge; rows also cascade on auth user deletion).
  TTL pruning is proposed, not applied:
  `2026111301_sync_tombstone_ttl.sql`.
- `public.user_state` (`user_id`) — single-document sync store
  (macro goals, schedule, habits, check-ins, coach payload).
  Tracked in `2026121501_batch4_sync_composite_keys_extras_user_state.sql`
  (table + RLS enable + "Users can manage own user state" policy,
  `auth.uid() = user_id`) — **written, NOT yet applied**; owner
  backup + approval owed. Until it applies, whatever `user_state`
  posture exists live came from out-of-band SQL and is unverified
  from this repo. Note: 2026121501 creates its own policy but does
  not drop unknown permissive policies, so after applying it, run
  `supabase/diagnose_live_schema.sql` and drop any live policy on
  `user_state` that is not the tracked one.

Server-only tables (service_role; no anon/authenticated access):

- `public.push_subscriptions` (`user_id` nullable for guest subs) —
  written via API routes using the service role. Modifying an
  existing row requires the per-subscription delete token
  (`2026101806_add_push_subscription_delete_token.sql`) or the owner
  session (P2-S6).
- `public.notification_preferences` (`user_id`) — per-user reminder
  preferences; API routes use the service role.
- `public.notification_deliveries` (`user_id` nullable) —
  idempotency ledger for push dispatch; `idempotency_key` is UNIQUE.
  Service role only.
- `public.consumed_deletion_nonces` — single-use deletion-token
  nonce ledger (`20261016_create_consumed_deletion_nonces.sql`),
  including partial-recovery state. Service role only. (There is no
  `account_deletion_requests` table; an earlier revision of this
  file invented one.)
- `public.api_rate_limits` — distributed rate-limiter counters
  (`20261017_create_rate_limiter.sql`, hardened by
  `2026101801_harden_api_rate_limits.sql`: RLS on, direct access
  revoked from PUBLIC/anon/authenticated, RPC
  `ascend_check_rate_limit` executable by service_role only).
  Expired-row pruning is proposed, not applied:
  `2026121502_rate_limit_prune.sql` (P2-S10).
- `public.user_feedback` — feedback submissions
  (`20261012_create_user_feedback.sql`,
  `2026101804_harden_user_feedback_policy.sql`); insert via API
  route (service role), no client read path.

## Migration application order

Migrations live in `supabase/migrations/` and are applied MANUALLY
from the Supabase SQL Editor (no migration runner is wired up).
Apply in filename order. The full tracked set:

1. `20261012_create_user_feedback.sql`
2. `20261014_create_notification_tables.sql`
3. `20261015_create_notification_deliveries.sql`
4. `20261016_create_consumed_deletion_nonces.sql`
5. `20261017_create_rate_limiter.sql`
6. `2026101801_harden_api_rate_limits.sql`
7. `2026101802_create_core_tables.sql`
8. `2026101803_harden_security_definers_and_subscriptions.sql`
9. `2026101804_harden_user_feedback_policy.sql`
10. `2026101805_enforce_least_privilege_grants.sql`
11. `2026101806_add_push_subscription_delete_token.sql`
12. `2026102701_add_coach_tables_and_plan_extras.sql`
13. `2026102801_add_body_metric_measurements.sql`
14. `2026102901_drop_legacy_coach_owner_access.sql`
15. `2026102902_profiles_avatar_url.sql`
16. `2026102903_body_metrics_unique_day.sql`
17. `2026110501_sync_tombstones.sql`
18. `2026111301_sync_tombstone_ttl.sql` — proposed, NOT applied.
19. `2026121501_batch4_sync_composite_keys_extras_user_state.sql` —
    written, NOT applied (owner backup + approval owed).
    Rollback: `rollbacks/2026121501_batch4_sync_composite_keys_extras_user_state_rollback.sql`.
20. `2026121502_rate_limit_prune.sql` — proposed, NOT applied
    (P2-S10). Rollback: `rollbacks/2026121502_rate_limit_prune_rollback.sql`.

Which of 1–17 are live is a dashboard fact, not a repo fact: verify
with `supabase/diagnose_live_schema.sql` before assuming.

## Out-of-band SQL (must not stay tribal knowledge)

- `supabase/schema.sql` — full-schema reference/bootstrap script.
- `supabase/reconcile_existing_database.sql` — one-off reconciliation
  for the pre-migration live database. Historical; do not re-run
  without reading it first.
- `supabase/seed.sql` — seed data.
- There is no `rls_policy.sql` in this repo. Any policy that exists
  live but not in a tracked migration above is drift: capture it in
  a migration or drop it (see the `user_state` note).

## Review checklist (run before any release)

1. Every table above has RLS ENABLED (Dashboard → Authentication →
   Policies, or `pg_policies` — `diagnose_live_schema.sql` §5/§6).
2. No permissive policy on an application table grants access beyond
   `auth.uid() = user_id` rows. Any `USING (true)` policy on user
   data is a release blocker (that was R8).
3. `service_role` key appears only in server environment variables,
   never in client code, `.env.local` committed files, or the APK.
4. New tables/policies/grants are added to this inventory in the
   same change that creates them.
