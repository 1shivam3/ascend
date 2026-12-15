-- ==============================================================================
-- RATE-LIMIT ROW PRUNING (Phase-2 P2-S10) — PROPOSED, NOT APPLIED.
--
-- PROBLEM: public.api_rate_limits rows are never deleted. Every
-- distinct key (per-IP buckets, guest-hash actor keys, per-email
-- deletion caps) is a permanent row, so the table grows without
-- bound. Slow DB bloat — and a bloated table is one way the limiter
-- RPC starts erroring, which is the P2-S9 fail-open amplifier this
-- batch also closes.
--
-- WHY PRUNING EXPIRED ROWS IS SAFE: ascend_check_rate_limit treats a
-- row whose reset_at has passed as a fresh window (count restarts at
-- 1 on next claim). Deleting such a row is indistinguishable from
-- leaving it: the next claim inserts count=1 with a new reset_at.
-- Only rows expired for at least the grace interval (default 1 day,
-- far beyond the longest 24h window) are removed, so no live window
-- can be reset early even under clock skew between app and DB.
--
-- WHAT THIS DOES: a prune function (service_role only) + a daily
-- pg_cron schedule, guarded exactly like 2026111301
-- (prune_sync_tombstones): if pg_cron is unavailable, only the
-- function is created and the owner schedules it (Supabase
-- dashboard cron / Edge Function) or runs it manually:
--   select public.prune_expired_rate_limits();
--
-- NEVER AUTO-APPLIED. Applying it is the owner's dashboard tap
-- (Supabase SQL Editor), after a backup, same as 2026121501.
-- Rollback: supabase/migrations/rollbacks/2026121502_rate_limit_prune_rollback.sql
-- ==============================================================================

create or replace function public.prune_expired_rate_limits(
  grace interval default interval '1 day'
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  removed integer;
begin
  -- Guard the grace: a negative/zero grace could delete live windows
  -- under clock skew. Refuse rather than clamp silently.
  if grace is null or grace < interval '1 hour' then
    raise exception 'grace must be at least 1 hour';
  end if;

  delete from public.api_rate_limits
  where reset_at < now() - grace;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- Least privilege: only the server (service_role) and the cron
-- scheduler (postgres) may prune. Never anon/authenticated.
revoke all on function public.prune_expired_rate_limits(interval) from public;
revoke all on function public.prune_expired_rate_limits(interval) from anon;
revoke all on function public.prune_expired_rate_limits(interval) from authenticated;
grant execute on function public.prune_expired_rate_limits(interval) to service_role;

-- Daily pruning, only when pg_cron is installed on the project.
-- cron.schedule upserts by job name, so re-running is idempotent.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'prune-expired-rate-limits-daily',
      '23 3 * * *',
      $cron$select public.prune_expired_rate_limits();$cron$
    );
  end if;
end;
$$;

-- ==============================================================================
-- VERIFICATION (run after applying)
--   select public.prune_expired_rate_limits();  -- rows removed
--   select jobname, schedule from cron.job
--    where jobname = 'prune-expired-rate-limits-daily';  -- if pg_cron present
-- ==============================================================================
