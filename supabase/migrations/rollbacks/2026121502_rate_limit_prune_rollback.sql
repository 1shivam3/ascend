-- ==============================================================================
-- ROLLBACK for 2026121502_rate_limit_prune
--
-- OWNER-RUN ONLY (Supabase SQL Editor). Safe and lossless: this only
-- removes the prune function and its cron schedule. Rows already
-- pruned were expired rate-limit windows (reset_at past + 1 day
-- grace); nothing needs restoring — the limiter recreates a row on
-- next claim. After rollback the table simply resumes growing
-- (the P2-S10 state) until pruning is re-applied or run manually.
-- ==============================================================================

begin;

-- Unschedule first (guarded: pg_cron may not be installed, and the
-- job may not exist if the migration ran without it).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (
       select 1 from cron.job where jobname = 'prune-expired-rate-limits-daily'
     ) then
    perform cron.unschedule('prune-expired-rate-limits-daily');
  end if;
end;
$$;

drop function if exists public.prune_expired_rate_limits(interval);

commit;
