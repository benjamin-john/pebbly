-- Wishlist: "just shopping". Safe to re-run.
-- Someone can join a group only to see everyone's lists and mark what they're buying, without a list of
-- their own (wish_people.shopper). They still give a name, so others see "Bought by Dan". Shoppers get no
-- tab and aren't offered in "Which one are you?"; they can start a list later (wish_set_shopper false).

alter table wish_people add column if not exists shopper boolean not null default false;

-- wish_join gains p_shopper (the old 3-argument version is replaced; _lock_wrap needs exactly one).
drop function if exists gated_wish_join(text, text, text, text);
drop function if exists wish_join(text, text, text);
create or replace function wish_join(p_code text, p_participant text, p_name text, p_shopper boolean default false) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); v_id uuid; v_hash text := _app_hash(p_participant);
begin
  if coalesce(p_participant, '') !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'invalid_participant'; end if;
  v_id := _wish_add(g.id, p_name);
  update wish_people set claim_hash = null where group_id = g.id and claim_hash = v_hash;
  update wish_people set claim_hash = v_hash, shopper = coalesce(p_shopper, false) where id = v_id;
  update wish_groups set updated_at = now() where id = g.id;
  return v_id;
end $$;

-- Switch this phone's person between "just shopping" (p_on true; only with no wishes) and having a list.
create or replace function wish_set_shopper(p_code text, p_participant text, p_on boolean) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); me wish_people%rowtype := _wish_me(g.id, p_participant);
begin
  if coalesce(p_on, false) and exists (select 1 from wish_items where person_id = me.id and removed_at is null) then
    raise exception 'has_items';
  end if;
  update wish_people set shopper = coalesce(p_on, false) where id = me.id;
  update wish_groups set updated_at = now() where id = g.id;
end $$;

-- Shoppers can't add wishes.
create or replace function wish_item_save(p_code text, p_participant text, p_item jsonb) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); me wish_people%rowtype := _wish_me(g.id, p_participant);
  v_title text := _app_text(p_item->>'title', 200); v_url text := _wish_url(p_item->>'url');
  v_note text := left(btrim(coalesce(p_item->>'note', '')), 1000); v_id uuid;
begin
  if jsonb_typeof(p_item) <> 'object' then raise exception 'invalid_item'; end if;
  if v_title = '' then raise exception 'invalid_item'; end if;
  if coalesce(p_item->>'id', '') <> '' then
    update wish_items set title = v_title, url = v_url, note = v_note, updated_at = now()
     where id = (p_item->>'id')::uuid and person_id = me.id and removed_at is null returning id into v_id;
    if v_id is null then raise exception 'item_not_found'; end if;
  else
    if me.shopper then raise exception 'shopper_no_list'; end if;
    if (select count(*) from wish_items where person_id = me.id and removed_at is null) >= 100 then raise exception 'too_many_items'; end if;
    insert into wish_items (group_id, person_id, title, url, note, pos)
    values (g.id, me.id, v_title, v_url, v_note, coalesce((select max(pos) + 1 from wish_items where person_id = me.id), 0))
    returning id into v_id;
  end if;
  update wish_groups set updated_at = now() where id = g.id;
  return v_id;
end $$;

-- Same as before, plus "shopper" on people and me.
create or replace function wish_get(p_code text, p_participant text, p_owner_token text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype; v_me wish_people%rowtype; v_hash text := _app_hash(p_participant);
begin
  select * into g from wish_groups where code = lower(btrim(coalesce(p_code, '')));
  if not found then return null; end if;
  if coalesce(p_participant, '') <> '' then
    select * into v_me from wish_people where group_id = g.id and claim_hash = v_hash;
  end if;
  return jsonb_build_object(
    'group', jsonb_build_object('code', g.code, 'name', g.name, 'note', g.note),
    'is_owner', _doc_is_owner(g.owner_hash, g.admin_hash, p_owner_token),
    'me', case when v_me.id is not null then jsonb_build_object('id', v_me.id, 'name', v_me.name, 'shopper', v_me.shopper) end,
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'claimed', p.claim_hash is not null,
                          'mine', coalesce(p.id = v_me.id, false), 'shopper', p.shopper,
                          'items', (select count(*) from wish_items i where i.person_id = p.id and i.removed_at is null)) order by lower(p.name))
                        from wish_people p where p.group_id = g.id), '[]'::jsonb),
    'items', case when v_me.id is null then null else coalesce((
      select jsonb_agg(case when i.person_id = v_me.id
          then jsonb_build_object('id', i.id, 'person', i.person_id, 'title', i.title, 'url', i.url, 'note', i.note, 'pos', i.pos)
          else jsonb_build_object('id', i.id, 'person', i.person_id, 'title', i.title, 'url', i.url, 'note', i.note, 'pos', i.pos,
                 'removed', i.removed_at is not null, 'bought', b.item_id is not null,
                 'by_me', coalesce(b.buyer_id = v_me.id, false),
                 'buyer', case when b.item_id is not null then coalesce((select name from wish_people where id = b.buyer_id), nullif(b.buyer_name, ''), 'Someone') end)
          end order by i.person_id, i.pos, i.created_at)
        from wish_items i left join wish_buys b on b.item_id = i.id
       where i.group_id = g.id
         and (i.removed_at is null or (i.person_id <> v_me.id and b.item_id is not null))), '[]'::jsonb) end);
end $$;

revoke all on function wish_join(text, text, text, boolean), wish_set_shopper(text, text, boolean) from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function wish_join(text, text, text, boolean), wish_set_shopper(text, text, boolean) from %I', r);
    end if;
  end loop;
end $$;

-- Same list as 20261201000000_wishlist.sql, plus wish_set_shopper.
create or replace function _lock_wrap_all() returns void
language plpgsql volatile set search_path = public, pg_temp as $$
declare w text[];
begin
  foreach w slice 1 in array array[
    ['rsvp', 'rsvp_get'], ['rsvp', 'rsvp_respond'], ['rsvp', 'rsvp_post'], ['rsvp', 'rsvp_delete_post'],
    ['rsvp', 'rsvp_item_add'], ['rsvp', 'rsvp_item_edit'], ['rsvp', 'rsvp_item_remove'], ['rsvp', 'rsvp_item_claim'],
    ['rsvp', 'rsvp_plus_names'], ['rsvp', 'rsvp_claim_note'],
    ['poll', 'poll_get'], ['poll', 'poll_vote'], ['poll', 'poll_add_option'], ['poll', 'poll_edit_option'],
    ['poll', 'poll_remove_option'],
    ['wdw', 'wdw_get'], ['wdw', 'get_event'], ['wdw', 'save_response'], ['wdw', 'delete_response'],
    ['doc', 'doc_get'], ['doc', 'doc_push'], ['doc', 'lo_sync'],
    ['santa', 'santa_get'], ['santa', 'santa_claim'], ['santa', 'santa_unclaim'], ['santa', 'santa_join'], ['santa', 'santa_set_wish'],
    ['basecamp', 'bc_sync'], ['basecamp', 'bc_join'], ['basecamp', 'bc_me_update'], ['basecamp', 'bc_remove_member'],
    ['basecamp', 'bc_waypoint_save'], ['basecamp', 'bc_waypoint_delete'], ['basecamp', 'bc_trail_delete'],
    ['basecamp', 'bc_ot_link'], ['basecamp', 'bc_ot_set'], ['basecamp', 'bc_ot_stop'], ['basecamp', 'bc_ot_extend'], ['basecamp', 'bc_ask'], ['basecamp', 'bc_ot_follow'],
    ['wish', 'wish_get'], ['wish', 'wish_claim'], ['wish', 'wish_unclaim'], ['wish', 'wish_join'], ['wish', 'wish_item_save'],
    ['wish', 'wish_item_delete'], ['wish', 'wish_reorder'], ['wish', 'wish_buy'], ['wish', 'wish_set_shopper']
  ] loop
    perform _lock_wrap(w[1], w[2]);
  end loop;
end $$;

select _lock_wrap_all();
