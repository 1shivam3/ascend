-- ==============================================================================
-- BATCH 4 SYNC ENGINE (pre-Play audit 2026-12-14): FUNC-1 + FUNC-4 + FUNC-8
-- Migration: 2026121501_batch4_sync_composite_keys_extras_user_state
--
-- ⚠️  NEVER AUTO-APPLIED. The owner runs this manually in the Supabase
-- SQL Editor AFTER taking a backup (Dashboard → Database → Backups,
-- or pg_dump), per docs/RELEASE.md §7. The client shipped in Batch 4
-- tolerates BOTH schemas (conflict-target fallback, bare-variant
-- retries, missing-table tolerance), so deploy order is: ship the
-- client first, then run this migration — or the reverse. Either
-- order works; neither breaks sync.
--
-- WHAT THIS DOES
-- 1. FUNC-1 (BLOCKER): row-table primary keys become (user_id, id).
--    Deterministic template ids (plan_push_day, builtin_upper_a)
--    collided on the global `id` PK: the first account to sync
--    claimed them and every later account's plan upsert was
--    rejected/quarantined forever. Verified live 2026-12-14: PK is
--    (id) alone on planned_workouts/workouts/meals/personal_records/
--    body_metrics/custom_barcodes/daily_habits/weekly_reviews/
--    coach_blocks.
-- 2. FUNC-4: `extras` jsonb on workouts/personal_records/
--    body_metrics for column-less fields (pain/hold flags, run
--    attribution, PR baseline/type, metric source) that sync used
--    to strip and then overwrite locally.
-- 3. FUNC-8: profiles.date_of_birth + profiles.user_mode, and the
--    user_state singleton document (macroGoals, weeklySchedule,
--    logs, XP/streak/challenges, check-ins, foods, PR targets,
--    training profile, weekly reviews, goals, coach) so signed-in
--    restore is complete on a new device.
--
-- SAFETY
-- - Pre-flight assertions abort the whole transaction if the data
--   shape is not what the conversion assumes (duplicate
--   (user_id, id) pairs, NULL user_id/id). Under the current global
--   PK, duplicate (user_id, id) is impossible — the assert proves
--   it instead of assuming it.
-- - One transaction: either everything lands or nothing does.
-- - No data is rewritten; only constraints/columns/table are added.
-- - body_metrics keeps UNIQUE(user_id, date) (2026102903) untouched.
-- - Rollback: 2026121501_..._rollback.sql beside this file. NOTE:
--   rollback restores the global PK and will FAIL if two users have
--   since created rows with the same id (exactly the state FUNC-1
--   fixes) — its pre-flight assert says so loudly instead of
--   corrupting anything.
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 0. PRE-FLIGHT ASSERTIONS
-- ------------------------------------------------------------------------------
do $$
declare
  t text;
  dup_count bigint;
  null_count bigint;
begin
  foreach t in array array[
    'planned_workouts', 'workouts', 'meals', 'personal_records',
    'body_metrics', 'custom_barcodes', 'daily_habits',
    'weekly_reviews', 'coach_blocks'
  ] loop
    execute format(
      'select count(*) from (select user_id, id from public.%I group by user_id, id having count(*) > 1) d', t
    ) into dup_count;
    if dup_count > 0 then
      raise exception 'FUNC-1 pre-flight: % duplicate (user_id, id) pairs in % — aborting', dup_count, t;
    end if;
    execute format(
      'select count(*) from public.%I where user_id is null or id is null', t
    ) into null_count;
    if null_count > 0 then
      raise exception 'FUNC-1 pre-flight: % rows with NULL user_id/id in % — aborting', null_count, t;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 1. FUNC-1: COMPOSITE PRIMARY KEYS (user_id, id)
--    Constraint names follow the Postgres default (<table>_pkey);
--    the DO block looks the real name up instead of assuming it, and
--    skips tables already converted (idempotent re-run).
-- ------------------------------------------------------------------------------
do $$
declare
  t text;
  pk_name text;
  pk_cols text;
begin
  foreach t in array array[
    'planned_workouts', 'workouts', 'meals', 'personal_records',
    'body_metrics', 'custom_barcodes', 'daily_habits',
    'weekly_reviews', 'coach_blocks'
  ] loop
    select con.conname,
           (select string_agg(att.attname, ',' order by k.ord)
              from unnest(con.conkey) with ordinality as k(attnum, ord)
              join pg_attribute att
                on att.attrelid = con.conrelid and att.attnum = k.attnum)
      into pk_name, pk_cols
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = t and con.contype = 'p';

    if pk_cols = 'user_id,id' then
      raise notice '% already has composite PK — skipping', t;
      continue;
    end if;
    if pk_name is null then
      raise exception 'FUNC-1: no primary key found on % — aborting', t;
    end if;
    execute format('alter table public.%I drop constraint %I', t, pk_name);
    execute format('alter table public.%I add primary key (user_id, id)', t);
    raise notice '% PK converted to (user_id, id)', t;
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 2. FUNC-4: EXTRAS JSONB FOR COLUMN-LESS ROW FIELDS
-- ------------------------------------------------------------------------------
alter table public.workouts         add column if not exists extras jsonb;
alter table public.personal_records add column if not exists extras jsonb;
alter table public.body_metrics     add column if not exists extras jsonb;

-- ------------------------------------------------------------------------------
-- 3. FUNC-8: PROFILE COLUMNS (DOB + user mode)
-- ------------------------------------------------------------------------------
alter table public.profiles add column if not exists date_of_birth date;
alter table public.profiles add column if not exists user_mode text;
-- Batch 17 P4-P1S: diet provenance ('user' picked / 'default'
-- seeded-or-unknown) syncs with diet_preference so a
-- seeded-default device cannot flip a vegetarian profile to
-- answered non-vegetarian. Nullable: legacy rows read as
-- unknown unless the diet is restrictive (client rule).
alter table public.profiles add column if not exists diet_preference_source text;

-- ------------------------------------------------------------------------------
-- 4. FUNC-8: USER_STATE SINGLETON DOCUMENT
--    One row per user (id = user id, the coach_blocks pattern).
--    RLS own-row only; grants mirror the coach tables
--    (2026102701): authenticated own-row sync + service_role for
--    the account-deletion purge.
-- ------------------------------------------------------------------------------
create table if not exists public.user_state (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);

create index if not exists idx_user_state_user_id on public.user_state (user_id);

alter table public.user_state enable row level security;

do $$ begin
  drop policy if exists "Users can manage own user state" on public.user_state;
  create policy "Users can manage own user state" on public.user_state
    for all to authenticated
    using (auth.uid() = user_id) with check (auth.uid() = user_id);
end $$;

revoke all on table public.user_state from public;
revoke all on table public.user_state from anon;
grant select, insert, update, delete on table public.user_state to authenticated;
grant select, insert, update, delete on table public.user_state to service_role;

commit;

-- Post-checks (run manually, expect composite PKs + extras + user_state):
--   select c.relname, pg_get_constraintdef(con.oid) from pg_constraint con
--     join pg_class c on c.oid = con.conrelid
--     join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname = 'public' and con.contype = 'p' order by c.relname;
