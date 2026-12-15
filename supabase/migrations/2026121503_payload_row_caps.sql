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
-- ⚠️  NEVER AUTO-APPLIED. Owner runs manually in the Supabase SQL
-- Editor AFTER a backup (docs/RELEASE.md §7), same as 2026121501.
-- ORDER: safe before or after 2026121501/2026102701 — objects that
-- do not exist yet (user_state, extras columns, coach tables) are
-- skipped with a NOTICE; re-run this file after those migrations to
-- cap the new objects. Fully idempotent.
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
      ('workouts','exercises',262144), ('workouts','extras',65536),
      ('meals','foods',131072),
      ('planned_workouts','exercises',262144),
      ('personal_records','extras',65536),
      ('body_metrics','extras',65536),
      ('custom_barcodes','data',16384),
      ('coach_blocks','payload',524288),
      ('weekly_reviews','payload',262144),
      ('user_state','payload',4194304)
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
      ('profiles','user_mode',50), ('profiles','avatar_url',8388608),
      ('personal_records','id',200), ('personal_records','exercise',200),
      ('personal_records','notes',5000),
      ('workouts','id',200), ('workouts','name',500),
      ('workouts','notes',5000),
      ('meals','id',200), ('meals','name',500),
      ('body_metrics','id',200), ('body_metrics','notes',5000),
      ('daily_habits','id',200),
      ('planned_workouts','id',200), ('planned_workouts','name',500),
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
      ('workouts',20000), ('meals',30000), ('personal_records',5000),
      ('body_metrics',10000), ('daily_habits',10000),
      ('planned_workouts',1000), ('custom_barcodes',5000),
      ('coach_blocks',100), ('weekly_reviews',1000),
      ('user_state',5), ('sync_tombstones',50000)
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
      ('workouts','exercises',262144,'jsonb'), ('workouts','extras',65536,'jsonb'),
      ('meals','foods',131072,'jsonb'),
      ('planned_workouts','exercises',262144,'jsonb'),
      ('personal_records','extras',65536,'jsonb'),
      ('body_metrics','extras',65536,'jsonb'),
      ('custom_barcodes','data',16384,'jsonb'),
      ('coach_blocks','payload',524288,'jsonb'),
      ('weekly_reviews','payload',262144,'jsonb'),
      ('user_state','payload',4194304,'jsonb'),
      ('profiles','name',200,'text'), ('profiles','gender',50,'text'),
      ('profiles','unit',10,'text'), ('profiles','diet_preference',50,'text'),
      ('profiles','user_mode',50,'text'), ('profiles','avatar_url',8388608,'text'),
      ('personal_records','id',200,'text'), ('personal_records','exercise',200,'text'),
      ('personal_records','notes',5000,'text'),
      ('workouts','id',200,'text'), ('workouts','name',500,'text'),
      ('workouts','notes',5000,'text'),
      ('meals','id',200,'text'), ('meals','name',500,'text'),
      ('body_metrics','id',200,'text'), ('body_metrics','notes',5000,'text'),
      ('daily_habits','id',200,'text'),
      ('planned_workouts','id',200,'text'), ('planned_workouts','name',500,'text'),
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
      ('workouts',20000), ('meals',30000), ('personal_records',5000),
      ('body_metrics',10000), ('daily_habits',10000),
      ('planned_workouts',1000), ('custom_barcodes',5000),
      ('coach_blocks',100), ('weekly_reviews',1000),
      ('user_state',5), ('sync_tombstones',50000)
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
