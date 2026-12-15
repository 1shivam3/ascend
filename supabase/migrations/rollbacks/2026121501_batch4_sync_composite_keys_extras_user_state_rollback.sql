-- ==============================================================================
-- ROLLBACK for 2026121501_batch4_sync_composite_keys_extras_user_state
--
-- ⚠️  OWNER-RUN ONLY, after a backup. Read this first:
--
-- - Restoring the global `id` primary key is only possible while no
--   two users share a row id. Once FUNC-1 is fixed and real users
--   sync template plans, shared ids (plan_push_day etc.) WILL exist
--   and this rollback's pre-flight assert will abort — by design.
--   At that point rollback means restoring from backup, not running
--   this file.
-- - Dropping extras / date_of_birth / user_mode / user_state
--   DESTROYS the data synced into them since the migration. The
--   Batch 4 client tolerates their absence (bare retries, local
--   preservation), so the app keeps working — cross-device restore
--   of those fields stops.
-- - One transaction: all or nothing.
-- ==============================================================================

begin;

-- Pre-flight: global-id uniqueness must hold on every row table.
do $$
declare
  t text;
  dup_count bigint;
begin
  foreach t in array array[
    'planned_workouts', 'workouts', 'meals', 'personal_records',
    'body_metrics', 'custom_barcodes', 'daily_habits',
    'weekly_reviews', 'coach_blocks'
  ] loop
    execute format(
      'select count(*) from (select id from public.%I group by id having count(*) > 1) d', t
    ) into dup_count;
    if dup_count > 0 then
      raise exception
        'Rollback impossible: % ids in % are shared across users (FUNC-1 fix is in use). Restore from backup instead.',
        dup_count, t;
    end if;
  end loop;
end $$;

-- Restore global PKs.
do $$
declare
  t text;
  pk_name text;
begin
  foreach t in array array[
    'planned_workouts', 'workouts', 'meals', 'personal_records',
    'body_metrics', 'custom_barcodes', 'daily_habits',
    'weekly_reviews', 'coach_blocks'
  ] loop
    select con.conname into pk_name
      from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = t and con.contype = 'p';
    if pk_name is not null then
      execute format('alter table public.%I drop constraint %I', t, pk_name);
    end if;
    execute format('alter table public.%I add primary key (id)', t);
  end loop;
end $$;

-- Drop FUNC-4 / FUNC-8 schema (data in these columns/table is lost).
alter table public.workouts         drop column if exists extras;
alter table public.personal_records drop column if exists extras;
alter table public.body_metrics     drop column if exists extras;
alter table public.profiles         drop column if exists date_of_birth;
alter table public.profiles         drop column if exists user_mode;
drop table if exists public.user_state;

commit;
