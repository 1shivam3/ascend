-- ==============================================================================
-- PAYLOAD + ROW CAPS (Phase 3 P3-H2, Batch 15) — PROPOSED, NOT APPLIED.
-- Migration: 2026121503_payload_row_caps
--
-- PROBLEM: user-writable tables have bare JSONB/TEXT columns — no size
-- CHECKs, no per-user row-count limit. One free account can fill the
-- shared Supabase DB via PostgREST (own-row RLS does not bound volume),
-- and the fail-closed rate limiter then takes AI/feedback/deletion
-- down fleet-wide.
--
-- WHAT THIS DOES
-- 1. Size CHECKs on every user-writable JSONB column
--    (pg_column_size <= cap) and TEXT column (char_length <= cap).
-- 2. BEFORE INSERT row-cap triggers: at most N rows per user per
--    table. Updates of an existing row (the sync upsert path) are
--    always allowed — the trigger checks row existence first, so a
--    user AT the cap can still sync edits to rows they already have.
-- Caps mirror src/lib/payload-caps.ts (a test pins the numbers).
-- They are generous multiples of legitimate payloads — abuse bounds,
-- not athlete bounds.
--
-- BATCH 17 (P4-H2) TIGHTENING: the Batch 15 caps did not bound
-- DB-fill even once applied (20,000 workouts x 320 KB ~= 6.4 GB;
-- meals ~= 3.8 GB; >10 GB/account), planned_workouts.extras and
-- profiles.goals were uncapped, and the row-cap trigger raced
-- under concurrent transactions. Now: row caps x per-row byte
-- caps (text chars x 4 UTF-8 worst case) sum to ~337 MB/account
-- worst case (arithmetic in payload-caps.ts, pinned by test
-- under a 500 MB budget); extras + goals are capped; the trigger
-- takes a per-(table,user) advisory xact lock before counting,
-- serializing concurrent inserts so the count is exact.
--
-- ⚠️  NEVER AUTO-APPLIED. Owner runs manually in the Supabase SQL
-- Editor AFTER a backup (docs/RELEASE.md §7), same as 2026121501.
-- ORDER: apply AFTER 2026121501 (docs/RELEASE.md §7 then §9) so
-- user_state, extras columns and profiles.diet_preference_source
-- exist and get capped in the same run. (Running it before is
-- still safe — missing objects skip with a NOTICE — but then it
-- MUST be re-run after 1501 or the new objects stay uncapped.)
-- Fully idempotent.
-- PRE-FLIGHT: aborts the whole transaction if any existing row or
-- per-user count already exceeds a cap, naming the table — the
-- owner decides what to trim; nothing is silently grandfathered
-- or deleted.
-- Rollback: rollbacks/2026121503_payload_row_caps_rollback.sql
-- ==============================================================================

begin;

-- ------------------------------------------------------------------------------
-- 0. PRE-FLIGHT: no existing data may already exceed a cap.
-- ------------------------------------------------------------------------------
do $$
declare
  spec record;
  bad bigint;
begin
  -- JSONB size caps: (table, column, cap bytes)
  for spec in
    select * from (values
      ('profiles','goals',4096),
      ('workouts','exercises',16384), ('workouts','extras',4096),
      ('meals','foods',16384),
      ('planned_workouts','exercises',16384),
      ('planned_workouts','extras',4096),
      ('personal_records','extras',4096),
      ('body_metrics','extras',4096),
      ('custom_barcodes','data',8192),
      ('coach_blocks','payload',262144),
      ('weekly_reviews','payload',65536),
      ('user_state','payload',2097152)
    ) as v(tbl, col, cap)
  loop
    if exists (select 1 from information_schema.columns
               where table_schema='public' and table_name=spec.tbl
                 and column_name=spec.col) then
      execute format(
        'select count(*) from public.%I where pg_column_size(%I) > %s',
        spec.tbl, spec.col, spec.cap) into bad;
      if bad > 0 then
        raise exception 'P3-H2 pre-flight: %.% has % row(s) over the % byte cap — trim before applying',
          spec.tbl, spec.col, bad, spec.cap;
      end if;
    end if;
  end loop;

  -- TEXT length caps: (table, column, cap chars)
  for spec in
    select * from (values
      ('profiles','name',200), ('profiles','gender',50),
      ('profiles','unit',10), ('profiles','diet_preference',50),
      ('profiles','diet_preference_source',20),
      ('profiles','user_mode',50), ('profiles','avatar_url',1048576),
      ('personal_records','id',200), ('personal_records','exercise',200),
      ('personal_records','notes',1000),
      ('workouts','id',200), ('workouts','name',200),
      ('workouts','notes',1000),
      ('meals','id',200), ('meals','name',200),
      ('body_metrics','id',200), ('body_metrics','notes',1000),
      ('daily_habits','id',200),
      ('planned_workouts','id',200), ('planned_workouts','name',200),
      ('custom_barcodes','id',200),
      ('coach_blocks','id',200),
      ('weekly_reviews','id',200),
      ('user_state','id',200),
      ('sync_tombstones','record_id',200),
      ('sync_tombstones','collection',100)
    ) as v(tbl, col, cap)
  loop
    if exists (select 1 from information_schema.columns
               where table_schema='public' and table_name=spec.tbl
                 and column_name=spec.col) then
      execute format(
        'select count(*) from public.%I where char_length(%I) > %s',
        spec.tbl, spec.col, spec.cap) into bad;
      if bad > 0 then
        raise exception 'P3-H2 pre-flight: %.% has % row(s) over the % char cap — trim before applying',
          spec.tbl, spec.col, bad, spec.cap;
      end if;
    end if;
  end loop;

  -- Per-user row caps: (table, cap)
  for spec in
    select * from (values
      ('workouts',4000), ('meals',6000), ('personal_records',2000),
      ('body_metrics',4000), ('daily_habits',4000),
      ('planned_workouts',200), ('custom_barcodes',1000),
      ('coach_blocks',5), ('weekly_reviews',200),
      ('user_state',2), ('sync_tombstones',20000)
    ) as v(tbl, cap)
  loop
    if exists (select 1 from information_schema.tables
               where table_schema='public' and table_name=spec.tbl) then
      execute format(
        'select count(*) from (select 1 from public.%I group by user_id having count(*) > %s) s',
        spec.tbl, spec.cap) into bad;
      if bad > 0 then
        raise exception 'P3-H2 pre-flight: % has % user(s) over the % row cap — trim before applying',
          spec.tbl, bad, spec.cap;
      end if;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 1. SIZE CHECK CONSTRAINTS (idempotent: drop + re-add, guarded on
--    table/column existence so pre-2026121501 schemas skip cleanly)
-- ------------------------------------------------------------------------------
do $$
declare
  spec record;
  constraint_name text;
begin
  for spec in
    select * from (values
      ('profiles','goals',4096,'jsonb'),
      ('workouts','exercises',16384,'jsonb'), ('workouts','extras',4096,'jsonb'),
      ('meals','foods',16384,'jsonb'),
      ('planned_workouts','exercises',16384,'jsonb'),
      ('planned_workouts','extras',4096,'jsonb'),
      ('personal_records','extras',4096,'jsonb'),
      ('body_metrics','extras',4096,'jsonb'),
      ('custom_barcodes','data',8192,'jsonb'),
      ('coach_blocks','payload',262144,'jsonb'),
      ('weekly_reviews','payload',65536,'jsonb'),
      ('user_state','payload',2097152,'jsonb'),
      ('profiles','name',200,'text'), ('profiles','gender',50,'text'),
      ('profiles','unit',10,'text'), ('profiles','diet_preference',50,'text'),
      ('profiles','diet_preference_source',20,'text'),
      ('profiles','user_mode',50,'text'), ('profiles','avatar_url',1048576,'text'),
      ('personal_records','id',200,'text'), ('personal_records','exercise',200,'text'),
      ('personal_records','notes',1000,'text'),
      ('workouts','id',200,'text'), ('workouts','name',200,'text'),
      ('workouts','notes',1000,'text'),
      ('meals','id',200,'text'), ('meals','name',200,'text'),
      ('body_metrics','id',200,'text'), ('body_metrics','notes',1000,'text'),
      ('daily_habits','id',200,'text'),
      ('planned_workouts','id',200,'text'), ('planned_workouts','name',200,'text'),
      ('custom_barcodes','id',200,'text'),
      ('coach_blocks','id',200,'text'),
      ('weekly_reviews','id',200,'text'),
      ('user_state','id',200,'text'),
      ('sync_tombstones','record_id',200,'text'),
      ('sync_tombstones','collection',100,'text')
    ) as v(tbl, col, cap, kind)
  loop
    if exists (select 1 from information_schema.columns
               where table_schema='public' and table_name=spec.tbl
                 and column_name=spec.col) then
      constraint_name := 'cap_' || spec.tbl || '_' || spec.col || '_size';
      execute format('alter table public.%I drop constraint if exists %I',
                     spec.tbl, constraint_name);
      if spec.kind = 'jsonb' then
        execute format(
          'alter table public.%I add constraint %I check (pg_column_size(%I) <= %s)',
          spec.tbl, constraint_name, spec.col, spec.cap);
      else
        execute format(
          'alter table public.%I add constraint %I check (char_length(%I) <= %s)',
          spec.tbl, constraint_name, spec.col, spec.cap);
      end if;
    else
      raise notice 'P3-H2: skipping %.% (does not exist yet — re-run after its migration)',
        spec.tbl, spec.col;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------------
-- 2. ROW-CAP TRIGGER FUNCTION
--    Existence check first: sync upserts (INSERT ... ON CONFLICT DO
--    UPDATE) fire BEFORE INSERT even when they will update, and a
--    user at the cap must still be able to edit existing rows.
-- ------------------------------------------------------------------------------
create or replace function public.enforce_user_row_cap()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cap integer := tg_argv[0]::integer;
  new_json jsonb := to_jsonb(new);
  existing boolean := false;
  row_count bigint;
begin
  -- Batch 17 P4-H2: serialize concurrent inserts for the same
  -- (table, user) so the existence check + count below are exact
  -- — without this, N parallel transactions each count below the
  -- cap and all insert (the trigger race). The xact lock releases
  -- at commit/rollback; a hash collision only over-serializes.
  perform pg_advisory_xact_lock(
    hashtext('ascend_row_cap:' || tg_table_name),
    hashtext(new.user_id::text)
  );
  if new_json ? 'id' then
    execute format(
      'select exists (select 1 from public.%I where user_id = $1 and id = $2)',
      tg_table_name)
      into existing using new.user_id, new_json ->> 'id';
  elsif tg_table_name = 'sync_tombstones' then
    execute format(
      'select exists (select 1 from public.%I where user_id = $1 and collection = $2 and record_id = $3)',
      tg_table_name)
      into existing using new.user_id, new_json ->> 'collection',
                          new_json ->> 'record_id';
  end if;
  if existing then
    return new;
  end if;

  execute format('select count(*) from public.%I where user_id = $1',
                 tg_table_name)
    into row_count using new.user_id;
  if row_count >= cap then
    raise exception 'row cap exceeded for % (max % rows per user)',
      tg_table_name, cap
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- The trigger function is not callable via PostgREST RPC.
revoke all on function public.enforce_user_row_cap() from public;
revoke all on function public.enforce_user_row_cap() from anon;
revoke all on function public.enforce_user_row_cap() from authenticated;

-- Indexes so the per-insert count stays cheap on tables without a
-- leading user_id index (others already have one).
create index if not exists idx_planned_workouts_user_id_cap
  on public.planned_workouts (user_id);
create index if not exists idx_custom_barcodes_user_id_cap
  on public.custom_barcodes (user_id);

do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('workouts',4000), ('meals',6000), ('personal_records',2000),
      ('body_metrics',4000), ('daily_habits',4000),
      ('planned_workouts',200), ('custom_barcodes',1000),
      ('coach_blocks',5), ('weekly_reviews',200),
      ('user_state',2), ('sync_tombstones',20000)
    ) as v(tbl, cap)
  loop
    if exists (select 1 from information_schema.tables
               where table_schema='public' and table_name=spec.tbl) then
      execute format('drop trigger if exists trg_%I_row_cap on public.%I',
                     spec.tbl, spec.tbl);
      execute format(
        'create trigger trg_%I_row_cap before insert on public.%I '
        'for each row execute function public.enforce_user_row_cap(%s)',
        spec.tbl, spec.tbl, spec.cap);
    else
      raise notice 'P3-H2: skipping row cap for % (table does not exist yet — re-run after its migration)',
        spec.tbl;
    end if;
  end loop;
end $$;

commit;

-- Post-checks (run manually):
--   select conrelid::regclass, conname from pg_constraint
--    where conname like 'cap_%_size' order by 1, 2;
--   select event_object_table, trigger_name from information_schema.triggers
--    where trigger_name like 'trg_%_row_cap' order by 1;
