-- Little Ones: blood pressure, heart rate and baby's heart rate readings during pregnancy (kind 'vitals').
-- Only _lo_put's list of kinds changes; lo_sync and its password wrapper stay as they are. Safe to re-run.

-- One entry from a phone: {id, k, at, end, d, by, del}.
create or replace function _lo_put(p_doc uuid, c jsonb, p_pid text) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_id text; v_kind text; v_at bigint; v_end bigint; v_data jsonb; v_by text;
begin
  if jsonb_typeof(c) <> 'object' then raise exception 'invalid_entry'; end if;
  v_id := c->>'id';
  if coalesce(v_id, '') !~ '^[a-z0-9]{4,24}$' then raise exception 'invalid_entry'; end if;
  if coalesce((c->>'del')::boolean, false) then
    update lo_entries set deleted = true, data = '{}'::jsonb, pid = p_pid, seq = nextval('lo_seq'), updated_at = now()
     where doc_id = p_doc and id = v_id and not deleted;
    return;
  end if;
  v_kind := c->>'k';
  if v_kind is null or v_kind not in ('feed', 'bottle', 'pump', 'diaper', 'sleep', 'med', 'temp', 'growth', 'first',
                                      'note', 'kicks', 'contraction', 'water', 'solids', 'tummy', 'bath', 'potty', 'vitals') then
    raise exception 'invalid_entry';
  end if;
  if jsonb_typeof(c->'at') <> 'number' then raise exception 'invalid_entry'; end if;
  v_at := (c->>'at')::numeric::bigint;
  if v_at < 1500000000000 or v_at > 4000000000000 then raise exception 'invalid_entry'; end if;
  if c->'end' is not null and jsonb_typeof(c->'end') = 'number' then
    v_end := (c->>'end')::numeric::bigint;
    if v_end < v_at or v_end > v_at + 7 * 86400000 then raise exception 'invalid_entry'; end if;
  end if;
  v_data := coalesce(c->'d', '{}'::jsonb);
  if jsonb_typeof(v_data) <> 'object' or octet_length(v_data::text) > 2000 then raise exception 'invalid_entry'; end if;
  v_by := coalesce(c->>'by', '');
  if v_by not in ('a', 'b', '') then raise exception 'invalid_entry'; end if;
  insert into lo_entries (doc_id, id, kind, at, end_at, data, who, pid, deleted, seq)
  values (p_doc, v_id, v_kind, v_at, v_end, v_data, v_by, p_pid, false, nextval('lo_seq'))
  on conflict (doc_id, id) do update
    set kind = excluded.kind, at = excluded.at, end_at = excluded.end_at, data = excluded.data, who = excluded.who,
        pid = excluded.pid, deleted = false, seq = excluded.seq, updated_at = now();
end $$;
