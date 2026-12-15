-- ==============================================================================
-- ROLLBACK for 2026121503_payload_row_caps
--
-- OWNER-RUN ONLY (Supabase SQL Editor). Safe and lossless: removes
-- only the cap constraints, row-cap triggers, trigger function and
-- the two cap indexes. No user data is touched. After rollback the
-- P3-H2 exposure (unbounded payload/rows per account) returns until
-- the migration is re-applied.
-- ==============================================================================

begin;

do $$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('workouts'), ('meals'), ('personal_records'), ('body_metrics'),
      ('daily_habits'), ('planned_workouts'), ('custom_barcodes'),
      ('coach_blocks'), ('weekly_reviews'), ('user_state'),
      ('sync_tombstones')
    ) as v(tbl)
  loop
    if exists (select 1 from information_schema.tables
               where table_schema='public' and table_name=spec.tbl) then
      execute format('drop trigger if exists trg_%I_row_cap on public.%I',
                     spec.tbl, spec.tbl);
    end if;
  end loop;
end $$;

drop function if exists public.enforce_user_row_cap();

-- Drop every cap_*_size constraint the migration added, wherever it is.
do $$
declare
  c record;
begin
  for c in
    select conrelid::regclass as tbl, conname
      from pg_constraint
     where conname like 'cap\_%\_size'
       and connamespace = 'public'::regnamespace
  loop
    execute format('alter table %s drop constraint if exists %I',
                   c.tbl, c.conname);
  end loop;
end $$;

drop index if exists public.idx_planned_workouts_user_id_cap;
drop index if exists public.idx_custom_barcodes_user_id_cap;

commit;
