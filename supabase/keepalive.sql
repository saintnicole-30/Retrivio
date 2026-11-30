-- Keep-alive: Supabase's free plan pauses a project after about a week without activity.
-- The Retrivio server calls this tiny function from /health/db, and an outside scheduler (cron-job.org)
-- opens /health/db regularly, so the database always sees real activity. Safe to re-run.
create or replace function public.retrivio_ping() returns timestamptz
language sql stable security invoker set search_path = '' as $$ select now() $$;

revoke all on function public.retrivio_ping() from public, anon, authenticated;
grant execute on function public.retrivio_ping() to service_role;
