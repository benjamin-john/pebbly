-- Little Ones: a heads-up before milk in a container goes bad. Safe to re-run.
--
-- Containers are shared settings in the space's document: state.lo.jars[id] = { n (label), f (fill id) }, lo.jarDays (4 if
-- unset), lo.jarLead (hours of notice, 12 if unset, 0 = no alerts), lo.jarTz (time zone). What's inside comes from the log,
-- the same way as the page's jarInfo(): pumps with data.jar + data.fill, minus bottles' data.jars [{j, f, a}].
-- Every minute lo_milk_tick() (pg_cron) adds one 'little.milk_due' notification per container and use-by time. One that
-- would come between 10 pm and 7 am comes at 9 pm instead. Washed, used-up and removed containers' alerts are cleared.

insert into notify_types (type, app, audience, label, sort) values
  ('little.milk_due', 'little', 'guest', 'Milk about to go bad', 6)
on conflict (type) do update set app = excluded.app, audience = excluded.audience, label = excluded.label, sort = excluded.sort;

create or replace function lo_milk_tick(p_now timestamptz default now()) returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare d record; j record; v_now bigint := (extract(epoch from p_now) * 1000)::bigint; v_days numeric; v_lead numeric; v_tz text;
        v_unit text; v_from bigint; v_in numeric; v_unknown boolean; v_out numeric; v_left numeric; v_by bigint;
        v_at timestamp; v_hour int; v_n int := 0;
begin
  for d in select id, state->'lo' as lo from plan_docs where kind = 'names' and jsonb_typeof(state->'lo'->'jars') = 'object' loop
    begin                                                      -- one space's odd settings never stop the others
      v_lead := coalesce(_lo_num(d.lo->>'jarLead'), 12);
      delete from notifications n where n.app = 'little' and n.event_id = d.id and n.type = 'little.milk_due'
         and (v_lead <= 0 or d.lo->'jars'->(n.detail->>'jar')->>'f' is distinct from n.detail->>'fill');
      if v_lead <= 0 then continue; end if;
      v_lead := least(v_lead, 48);
      v_days := least(greatest(coalesce(_lo_num(d.lo->>'jarDays'), 4), 1), 8);
      v_unit := case when d.lo->>'unit' = 'ml' then 'ml' else 'oz' end;
      v_tz := coalesce(nullif(d.lo->>'jarTz', ''), nullif(d.lo->'remind'->>'tz', ''));
      for j in select key, value as v from jsonb_each(d.lo->'jars') where value->>'f' is not null order by key limit 40 loop
        -- milk that went in (ml); a pump timer still running isn't in yet
        select min(at), sum((coalesce(_lo_num(data->>'l'), 0) + coalesce(_lo_num(data->>'r'), 0)) * case when data->>'unit' = 'ml' then 1 else 29.5735 end),
               bool_or(data->>'l' is null and data->>'r' is null)
          into v_from, v_in, v_unknown
          from lo_entries where doc_id = d.id and kind = 'pump' and not deleted and data->>'jar' = j.key and data->>'fill' = j.v->>'f'
           and not (end_at is null and coalesce(_lo_num(data->>'exp'), 0) > 0);
        if v_from is null then continue; end if;
        v_left := null;
        if not v_unknown then
          select coalesce(sum(_lo_num(p->>'a') * case when e.data->>'unit' = 'ml' then 1 else 29.5735 end), 0) into v_out
            from lo_entries e, jsonb_array_elements(case when jsonb_typeof(e.data->'jars') = 'array' then e.data->'jars' else '[]'::jsonb end) p
           where e.doc_id = d.id and e.kind = 'bottle' and not e.deleted and p->>'j' = j.key and p->>'f' = j.v->>'f';
          v_left := v_in - v_out;
          if v_left < 1.5 then                                 -- used up
            delete from notifications where app = 'little' and event_id = d.id and type = 'little.milk_due' and detail->>'jar' = j.key;
            continue;
          end if;
        end if;
        v_by := v_from + (v_days * 86400000)::bigint;
        if v_now >= v_by then continue; end if;                -- already bad: the page says so
        if v_tz is null then
          if v_now < v_by - v_lead * 3600000 then continue; end if;
        else
          v_at := to_timestamp((v_by - v_lead * 3600000) / 1000.0) at time zone v_tz;
          v_hour := extract(hour from v_at);
          if v_hour >= 22 then v_at := date_trunc('day', v_at) + interval '21 hours';
          elsif v_hour < 7 then v_at := date_trunc('day', v_at) - interval '3 hours'; end if;
          v_hour := extract(hour from p_now at time zone v_tz);
          if p_now at time zone v_tz < v_at or v_hour >= 22 or v_hour < 7 then continue; end if;
        end if;
        if exists (select 1 from notifications where app = 'little' and event_id = d.id and type = 'little.milk_due'
                      and detail->>'jar' = j.key and _lo_num(detail->>'by') = v_by) then continue; end if;
        delete from notifications where app = 'little' and event_id = d.id and type = 'little.milk_due' and detail->>'jar' = j.key;
        perform _notify_add('little', d.id, 'little.milk_due', null, null, left(coalesce(nullif(j.v->>'n', ''), 'Milk'), 20),
          jsonb_build_object('jar', j.key, 'fill', j.v->>'f', 'by', v_by, 'unit', v_unit,
            'left', case when v_unit = 'ml' then round(v_left) else round(v_left / 29.5735, 1) end));
        v_n := v_n + 1;
      end loop;
    exception when others then raise warning 'lo_milk_tick %: %', d.id, sqlerrm;
    end;
  end loop;
  return v_n;
end $$;

revoke all on function lo_milk_tick(timestamptz) from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function lo_milk_tick(timestamptz) from %I', r);
    end if;
  end loop;
end $$;

-- Run it every minute (pg_cron, where the database has it; the test database doesn't).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('little-ones-milk', '* * * * *', 'select public.lo_milk_tick()');
  end if;
end $$;
