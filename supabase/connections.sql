-- Retrivio Phase 2: each analyst's own data connections (their PostgREST / Supabase / REST API).
-- Run after accounts.sql. Safe to re-run.
--
-- headers_enc holds the connection's secret headers (API keys, tokens) ENCRYPTED by the Retrivio server
-- (AES-256-GCM, key from the server's CONNECTIONS_SECRET, bound to the owner's id). The database never
-- sees the plain keys, so even someone with database access cannot use them.
-- header_names keeps only the header NAMES (e.g. ["apikey"]) so the app can show what is configured.

create table if not exists public.retrivio_connections (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name          text not null check (length(name) between 1 and 200),
  kind          text not null check (kind in ('postgrest', 'rest')),
  base_url      text not null check (base_url ~ '^https?://' and length(base_url) <= 2000),
  headers_enc   text,
  header_names  jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists retrivio_connections_owner_idx on public.retrivio_connections (owner);

drop trigger if exists retrivio_connections_owner on public.retrivio_connections;
create trigger retrivio_connections_owner before insert or update on public.retrivio_connections
  for each row execute function public.retrivio_set_owner();

alter table public.retrivio_connections enable row level security;
drop policy if exists "own connections" on public.retrivio_connections;
create policy "own connections" on public.retrivio_connections for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

revoke all on public.retrivio_connections from anon, authenticated, service_role;
grant select, insert, delete on public.retrivio_connections to authenticated;
