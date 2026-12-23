-- Little Ones: reminders for repeating medicines. Safe to re-run.
--
-- Repeating medicines are shared settings in the space's document: state.lo.meds[id] = { n (name), dose, every (hours),
-- need (1 = required, else as needed), remind (1 = send reminders), for ('mom' | 'other', absent = the baby), fn (name for
-- 'other'), start (ms, first dose), next (ms, set by "Skip this dose") }. A dose taken is a 'med' entry with data.m = id.
-- Due = last dose + every (or start), never before next. Every minute lo_med_tick() (pg_cron) adds a 'little.med_due'
-- notification: required ones when due and up to 3 more times 30 minutes apart; as-needed ones once, when allowed again.
-- Logging a dose clears its waiting reminders. Each phone can opt out (notify_off, like any other kind).

insert into notify_types (type, app, audience, label, sort) values
  ('little.med_due', 'little', 'guest', 'Medicine reminders', 5)
on conflict (type) do update set app = excluded.app, audience = excluded.audience, label = excluded.label, sort = excluded.sort;

create or replace function lo_med_tick(p_now timestamptz default now()) returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare d record; m record; v_last bigint; v_now bigint := (extract(epoch from p_now) * 1000)::bigint;
        v_every bigint; v_due numeric; v_need boolean; v_sent int; v_n int := 0;
begin
  for d in select id, state->'lo' as lo from plan_docs where kind = 'names' and jsonb_typeof(state->'lo'->'meds') = 'object' loop
    for m in select key, value as v from jsonb_each(d.lo->'meds') where value->>'remind' = '1' order by key limit 40 loop
      if coalesce(_lo_num(m.v->>'every'), 0) <= 0 then continue; end if;
      v_every := (least(greatest(_lo_num(m.v->>'every'), 0.5), 720) * 3600000)::bigint;
      v_need := coalesce(m.v->>'need', '') = '1';
      select max(at) into v_last from lo_entries where doc_id = d.id and kind = 'med' and not deleted and data->>'m' = m.key;
      v_due := case when v_last is not null then v_last + v_every when v_need then _lo_num(m.v->>'start') end;
      if v_due is null then continue; end if;
      v_due := greatest(v_due, coalesce(_lo_num(m.v->>'next'), 0));
      if v_now < v_due or v_now > v_due + 3 * 3600000 then continue; end if;   -- not yet, or long past
      select count(*) into v_sent from notifications where app = 'little' and event_id = d.id and type = 'little.med_due'
         and detail->>'med' = m.key and _lo_num(detail->>'due') = v_due;
      if v_sent >= (case when v_need then 4 else 1 end) then continue; end if;
      if v_sent > 0 and v_now < v_due + v_sent * 30 * 60000 then continue; end if;
      perform _notify_add('little', d.id, 'little.med_due', null, null, coalesce(nullif(m.v->>'n', ''), 'Medicine'),
        jsonb_build_object('med', m.key, 'due', v_due, 'n', v_sent + 1, 'need', v_need, 'dose', left(coalesce(m.v->>'dose', ''), 30),
          'who', left(case m.v->>'for' when 'mom' then 'Mother' when 'other' then coalesce(m.v->>'fn', '')
                      else coalesce(nullif(d.lo->>'baby', ''), 'Baby') end, 40)));
      v_n := v_n + 1;
    end loop;
  end loop;
  return v_n;
end $$;

-- Same as 20261127000000_little_ones_reminders.sql, plus: a dose clears that medicine's waiting reminders.
create or replace function _notify_little() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_state jsonb; v_name text; v_p jsonb;
begin
  if new.deleted then
    if new.kind in ('water', 'contraction') then
      delete from notifications where app = 'little' and event_id = new.doc_id and detail->>'entry' = new.id;
    end if;
    return null;
  end if;
  if new.kind in ('feed', 'bottle') and (tg_op = 'INSERT' or old.deleted) then
    delete from notifications where app = 'little' and event_id = new.doc_id and type = 'little.feed_due'
       and (detail->>'last')::bigint < new.at;
    return null;
  end if;
  if new.kind = 'med' and new.data->>'m' is not null and (tg_op = 'INSERT' or old.deleted) then
    delete from notifications where app = 'little' and event_id = new.doc_id and type = 'little.med_due'
       and detail->>'med' = new.data->>'m';
    return null;
  end if;
  if new.kind not in ('water', 'contraction') then return null; end if;
  select state into v_state from plan_docs where id = new.doc_id;
  v_name := coalesce(nullif(v_state->'p'->>new.who, ''), 'Someone');
  if new.kind = 'water' then
    if tg_op = 'INSERT' or old.deleted then
      perform _notify_add('little', new.doc_id, 'little.water', new.pid, null, v_name, jsonb_build_object('entry', new.id));
    end if;
    return null;
  end if;
  -- the first contraction after two quiet hours
  if (tg_op = 'INSERT' or old.deleted) and not exists (
        select 1 from lo_entries where doc_id = new.doc_id and kind = 'contraction' and not deleted and id <> new.id
           and at between new.at - 2 * 3600000 and new.at + 60000) then
    perform _notify_add('little', new.doc_id, 'little.contractions', new.pid, null, v_name, jsonb_build_object('entry', new.id));
  end if;
  if new.end_at is not null and not exists (
        select 1 from notifications where app = 'little' and event_id = new.doc_id and type = 'little.pattern'
           and created_at > now() - interval '3 hours') then
    v_p := _lo_pattern(new.doc_id, new.at, coalesce(v_state->'lo'->>'rule', '511'));
    if v_p is not null then
      perform _notify_add('little', new.doc_id, 'little.pattern', null, null, v_name, v_p || jsonb_build_object('entry', new.id));
    end if;
  end if;
  return null;
end $$;

revoke all on function lo_med_tick(timestamptz) from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function lo_med_tick(timestamptz) from %I', r);
    end if;
  end loop;
end $$;

-- Run it every minute (pg_cron, where the database has it; the test database doesn't).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('little-ones-medicine', '* * * * *', 'select public.lo_med_tick()');
  end if;
end $$;
