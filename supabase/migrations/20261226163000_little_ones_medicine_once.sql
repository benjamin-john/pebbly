-- Little Ones: one reminder per medicine dose. Safe to re-run.
-- Same as in 20261223200000_little_ones_medicine.sql, without the 3 repeats for required medicines.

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
      if v_sent > 0 then continue; end if;                                     -- once per dose
      perform _notify_add('little', d.id, 'little.med_due', null, null, coalesce(nullif(m.v->>'n', ''), 'Medicine'),
        jsonb_build_object('med', m.key, 'due', v_due, 'n', v_sent + 1, 'need', v_need, 'dose', left(coalesce(m.v->>'dose', ''), 30),
          'who', left(case m.v->>'for' when 'mom' then 'Mother' when 'other' then coalesce(m.v->>'fn', '')
                      else coalesce(nullif(d.lo->>'baby', ''), 'Baby') end, 40)));
      v_n := v_n + 1;
    end loop;
  end loop;
  return v_n;
end $$;
