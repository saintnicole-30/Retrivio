-- Run once on your database as an admin (e.g. psql -U postgres -d your_database -f setup-roles.sql).
-- Creates no tables and touches no data. It only lets PostgREST READ the schema you expose.
-- Replace "public" below if your data lives in another schema, and set a real password.

create role authenticator login noinherit password 'CHANGE_ME';   -- PostgREST connects as this
create role web_anon nologin;                                      -- read-only role for requests
grant web_anon to authenticator;

grant usage  on schema public to web_anon;
grant select on all tables in schema public to web_anon;
-- also cover tables created later:
alter default privileges in schema public grant select on tables to web_anon;
