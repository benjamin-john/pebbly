-- Little Ones: the next feed can be moved by hand. Safe to re-run.
--
-- The page keeps state.lo.next = { feed: id of the last feed it was moved after, at: ms }. Reminders use that time instead
-- of last feed + interval, as long as that is still the last feed. Same as 20261127000000_little_ones_reminders.sql otherwise,
-- plus 'due' (the feed time a reminder was for) in the notification, so moving a feed later reminds again.

create or replace function lo_remind_tick(p_now timestamptz default now()) returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare d record; r jsonb; v_last record; v_now bigint := (extract(epoch from p_now) * 1000)::bigint;
        v_next bigint; v_moved numeric; v_due bigint; v_sent int; v_rep int; v_n int := 0; v_tz text; v_local timestamp; v_h numeric;
begin
  for d in select id, state from plan_docs
            where kind = 'names' and state->'lo'->'remind'->>'on' = 'true' and jsonb_typeof(state->'lo'->'born') = 'number' loop
    r := d.state->'lo'->'remind';
    -- a feed going on right now: nothing to remind
    if exists (select 1 from lo_entries where doc_id = d.id and kind = 'feed' and not deleted and end_at is null
                 and at > v_now - 4 * 3600000) then continue; end if;
    select id, at into v_last from lo_entries where doc_id = d.id and kind in ('feed', 'bottle') and not deleted
     order by at desc limit 1;
    if v_last.id is null then continue; end if;
    v_next := v_last.at + round(least(greatest(coalesce(_lo_num(r->>'every'), 3), 1), 8) * 3600000)::bigint;
    v_moved := case when d.state->'lo'->'next'->>'feed' = v_last.id then _lo_num(d.state->'lo'->'next'->>'at') end;
    if v_moved between v_last.at and v_last.at + 86400000 then v_next := v_moved::bigint; end if;
    v_due := v_next - least(greatest(coalesce(_lo_num(r->>'lead'), 0), 0), 60)::bigint * 60000;
    if v_now < v_due or v_now > v_due + 3 * 3600000 then continue; end if;   -- not yet, or long past (logging stopped)
    v_rep := least(greatest(coalesce(_lo_num(r->>'repeat'), 0), 0), 120)::int;
    select count(*) into v_sent from notifications where app = 'little' and event_id = d.id and type = 'little.feed_due'
       and detail->>'entry' = v_last.id
       and coalesce(_lo_num(detail->>'due'), v_next) >= v_next;   -- moved later since: remind again at the new time
    if v_sent >= (case when v_rep > 0 then 4 else 1 end) then continue; end if;
    if v_sent > 0 and v_now < v_due + v_sent::bigint * v_rep * 60000 then continue; end if;
    if coalesce(r->>'night', '') = 'true' then
      v_tz := coalesce(nullif(r->>'tz', ''), 'UTC');
      if not exists (select 1 from pg_timezone_names where name = v_tz) then v_tz := 'UTC'; end if;
      v_local := p_now at time zone v_tz;
      v_h := extract(hour from v_local) + extract(minute from v_local) / 60;
      if not _lo_in_window(v_h, coalesce(_lo_num(r->>'from'), 21)::int % 24, coalesce(_lo_num(r->>'to'), 7)::int % 24) then continue; end if;
    end if;
    perform _notify_add('little', d.id, 'little.feed_due', null, null, coalesce(nullif(d.state->'lo'->>'baby', ''), 'Baby'),
      jsonb_build_object('entry', v_last.id, 'last', v_last.at, 'n', v_sent + 1, 'due', v_next));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

revoke all on function lo_remind_tick(timestamptz) from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function lo_remind_tick(timestamptz) from %I', r);
    end if;
  end loop;
end $$;
