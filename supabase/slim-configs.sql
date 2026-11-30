-- One-time clean-up (December 2026): saved configurations used to carry a full copy of every uploaded file's
-- rows. They now only point to the source, so the rows are stored once. This removes the old copies and keeps
-- the row count. Safe to re-run. Run after accounts.sql.
update public.retrivio_configs c
set body = jsonb_set(c.body, '{sources}', coalesce((
  select jsonb_agg(case
           when s ->> 'type' = 'file' and s ? 'rows'
             then (s - 'rows') || jsonb_build_object('row_count', coalesce(jsonb_array_length(nullif(s -> 'rows', 'null'::jsonb)), 0))
           else s end)
  from jsonb_array_elements(c.body -> 'sources') s), '[]'::jsonb))
where c.body ? 'sources'
  and exists (select 1 from jsonb_array_elements(c.body -> 'sources') s where s ->> 'type' = 'file' and s ? 'rows');
