-- Retrivio Phase 1: per-analyst storage for sources and saved configurations.
-- Run once in Supabase (SQL Editor, or psql). Safe to re-run: it only creates what is missing.
--
-- Security model
--   * Every row has an owner (the signed-in analyst, taken from their login token).
--   * Row Level Security: analysts only see their own sources; they see their own configurations
--     plus configurations someone marked as shared. Only the owner can change or delete a row.
--   * The Retrivio server calls these tables WITH THE ANALYST'S OWN LOGIN TOKEN, so the database
--     itself enforces the rules above (the server cannot accidentally show someone else's data).
--   * anon and service_role (the server's secret key) get no access. Supabase still lists the table
--     names in its catalogue, so the Retrivio server hides retrivio_* tables from /pg.

create table if not exists public.retrivio_sources (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (length(name) between 1 and 200),
  type        text not null check (type in ('postgrest', 'rest', 'file')),
  cfg         jsonb not null default '{}'::jsonb,
  cols        jsonb not null default '[]'::jsonb,
  rows        jsonb,                                   -- only for uploaded files
  created_at  timestamptz not null default now()
);

create table if not exists public.retrivio_configs (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  owner_email text,                                    -- filled in by the trigger below, not by the client
  name        text not null check (length(name) between 1 and 200),
  body        jsonb not null,
  shared      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists retrivio_sources_owner_idx on public.retrivio_sources (owner);
create index if not exists retrivio_configs_owner_idx on public.retrivio_configs (owner);
create index if not exists retrivio_configs_shared_idx on public.retrivio_configs (shared) where shared;

-- Row count of an uploaded file, so the source list can be shown without downloading the rows.
alter table public.retrivio_sources add column if not exists row_count integer;
update public.retrivio_sources set row_count = jsonb_array_length(rows)
  where row_count is null and jsonb_typeof(rows) = 'array';

-- owner and owner_email come from the login token on insert, and can never change afterwards
create or replace function public.retrivio_set_owner() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.owner := auth.uid(); else new.owner := old.owner; end if;
  if tg_table_name = 'retrivio_configs' then
    if tg_op = 'INSERT' then new.owner_email := auth.jwt() ->> 'email';
    else new.owner_email := old.owner_email; new.created_at := old.created_at; end if;
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists retrivio_sources_owner on public.retrivio_sources;
create trigger retrivio_sources_owner before insert or update on public.retrivio_sources
  for each row execute function public.retrivio_set_owner();
drop trigger if exists retrivio_configs_owner on public.retrivio_configs;
create trigger retrivio_configs_owner before insert or update on public.retrivio_configs
  for each row execute function public.retrivio_set_owner();

alter table public.retrivio_sources enable row level security;
alter table public.retrivio_configs enable row level security;

-- Sources: analysts read their own, plus sources used by a configuration someone SHARED (so teammates can
-- run it without copying the file). Only the owner can add, change or delete.
drop policy if exists "own sources" on public.retrivio_sources;
drop policy if exists "read own or shared sources" on public.retrivio_sources;
create policy "read own or shared sources" on public.retrivio_sources for select to authenticated
  using (owner = (select auth.uid()) or exists (
    select 1 from public.retrivio_configs c where c.shared and c.body -> 'sel' ? retrivio_sources.id::text));
drop policy if exists "add own sources" on public.retrivio_sources;
create policy "add own sources" on public.retrivio_sources for insert to authenticated
  with check (owner = (select auth.uid()));
drop policy if exists "change own sources" on public.retrivio_sources;
create policy "change own sources" on public.retrivio_sources for update to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
drop policy if exists "delete own sources" on public.retrivio_sources;
create policy "delete own sources" on public.retrivio_sources for delete to authenticated
  using (owner = (select auth.uid()));

drop policy if exists "read own or shared configs" on public.retrivio_configs;
create policy "read own or shared configs" on public.retrivio_configs for select to authenticated
  using (owner = (select auth.uid()) or shared);
drop policy if exists "add own configs" on public.retrivio_configs;
create policy "add own configs" on public.retrivio_configs for insert to authenticated
  with check (owner = (select auth.uid()));
drop policy if exists "change own configs" on public.retrivio_configs;
create policy "change own configs" on public.retrivio_configs for update to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
drop policy if exists "delete own configs" on public.retrivio_configs;
create policy "delete own configs" on public.retrivio_configs for delete to authenticated
  using (owner = (select auth.uid()));

-- Supabase's default privileges also grant TRUNCATE etc., which ignores RLS: start from nothing.
revoke all on public.retrivio_sources, public.retrivio_configs from anon, authenticated, service_role;
grant select, insert, update, delete on public.retrivio_sources, public.retrivio_configs to authenticated;
revoke all on function public.retrivio_set_owner() from public, anon;
