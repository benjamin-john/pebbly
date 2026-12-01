-- Wishlist (/wishlist/, wish_*). Safe to re-run.
--
-- A group (family, friends) shares one link. Each phone picks its own name (or adds itself), like Secret
-- Santa (claim_hash = sha256 of the phone's private id). Everyone adds their own wishes (title, optional
-- link and notes) and puts them in order of preference; everyone else in the group sees them and can mark
-- one as bought, so no one buys the same thing twice.
-- The person who wished for something never learns it was bought: wish_get leaves out every purchase
-- detail for the caller's own items, and their phone only sees their items once it has picked a name.
-- (Picking someone else's name would show it, so it's a family-trust surprise keeper, not a vault.)
-- If the owner removes an item someone already bought, it's only hidden from the owner (removed_at), so
-- the buyer still sees it.
-- Passwords: lock app 'wish' (guest functions behind gated_ wrappers). Admin: wish_admin_* (/admin/).

create table if not exists wish_groups (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  owner_hash text not null,
  admin_hash text,
  name       text not null,
  note       text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists wish_people (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references wish_groups(id) on delete cascade,
  name       text not null,
  claim_hash text,                       -- the phone that said "this is me"
  added_at   timestamptz not null default now()
);
create index if not exists wish_people_group on wish_people (group_id);
create table if not exists wish_items (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references wish_groups(id) on delete cascade,
  person_id  uuid not null references wish_people(id) on delete cascade,
  title      text not null,
  url        text not null default '',
  note       text not null default '',
  pos        int not null default 0,
  removed_at timestamptz,                -- owner removed it after someone bought it
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wish_items_group on wish_items (group_id);
create table if not exists wish_buys (
  item_id    uuid primary key references wish_items(id) on delete cascade,
  group_id   uuid not null references wish_groups(id) on delete cascade,
  buyer_id   uuid references wish_people(id) on delete set null,
  buyer_name text not null default '',
  bought_at  timestamptz not null default now()
);
alter table wish_groups enable row level security;
alter table wish_people enable row level security;
alter table wish_items  enable row level security;
alter table wish_buys   enable row level security;
revoke all on wish_groups, wish_people, wish_items, wish_buys from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on wish_groups, wish_people, wish_items, wish_buys from %I', r);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ helpers

create or replace function _wish_group(p_code text, p_lock boolean default false) returns wish_groups
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype;
begin
  if p_lock then select * into g from wish_groups where code = lower(btrim(coalesce(p_code, ''))) for update;
  else select * into g from wish_groups where code = lower(btrim(coalesce(p_code, ''))); end if;
  if not found then raise exception 'group_not_found'; end if;
  return g;
end $$;

create or replace function _wish_owner(p_code text, p_owner_token text) returns wish_groups
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true);
begin
  if not _doc_is_owner(g.owner_hash, g.admin_hash, p_owner_token) then raise exception 'not_owner'; end if;
  return g;
end $$;

-- The person this phone picked (raises not_claimed if none).
create or replace function _wish_me(p_group uuid, p_participant text) returns wish_people
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare p wish_people%rowtype;
begin
  if coalesce(p_participant, '') !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'invalid_participant'; end if;
  select * into p from wish_people where group_id = p_group and claim_hash = _app_hash(p_participant);
  if not found then raise exception 'not_claimed'; end if;
  return p;
end $$;

create or replace function _wish_add(p_group uuid, p_name text) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_name text := _app_text(p_name, 40); v_id uuid;
begin
  if v_name = '' then raise exception 'invalid_name'; end if;
  if exists (select 1 from wish_people where group_id = p_group and lower(name) = lower(v_name)) then raise exception 'name_taken'; end if;
  if (select count(*) from wish_people where group_id = p_group) >= 60 then raise exception 'too_many_people'; end if;
  insert into wish_people (group_id, name) values (p_group, v_name) returning id into v_id;
  return v_id;
end $$;

-- Links must be web addresses (never javascript: and the like).
create or replace function _wish_url(p text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare v text := btrim(coalesce(p, ''));
begin
  if v = '' then return ''; end if;
  if char_length(v) > 2000 or v !~* '^https?://[^\s/]+\.[^\s]*$' or v ~ '\s' then raise exception 'invalid_link'; end if;
  return v;
end $$;

-- ------------------------------------------------------------ guests

create or replace function wish_create(p_name text, p_note text default '', p_people jsonb default '[]'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_code text; v_token text := _app_token(); v_id uuid; v_name text := _app_text(p_name, 80); n text;
begin
  if v_name = '' then raise exception 'invalid_title'; end if;
  if jsonb_typeof(coalesce(p_people, '[]'::jsonb)) <> 'array' then raise exception 'invalid_name'; end if;
  delete from wish_groups where updated_at < now() - interval '400 days';
  loop
    v_code := _app_code();
    exit when not exists (select 1 from wish_groups where code = v_code);
  end loop;
  insert into wish_groups (code, owner_hash, name, note)
  values (v_code, _app_hash(v_token), v_name, left(btrim(coalesce(p_note, '')), 1000)) returning id into v_id;
  for n in select jsonb_array_elements_text(coalesce(p_people, '[]'::jsonb)) loop
    if _app_text(n, 40) <> '' and not exists (select 1 from wish_people where group_id = v_id and lower(name) = lower(_app_text(n, 40))) then
      perform _wish_add(v_id, n);
    end if;
  end loop;
  return jsonb_build_object('code', v_code, 'owner_token', v_token);
end $$;

-- Everything this phone may see. Items only once the phone has picked a name; never whether the caller's
-- own items were bought.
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
    'me', case when v_me.id is not null then jsonb_build_object('id', v_me.id, 'name', v_me.name) end,
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'claimed', p.claim_hash is not null,
                          'mine', coalesce(p.id = v_me.id, false),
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

-- "This is me": tie a name to this phone. Fails if another phone already has it.
create or replace function wish_claim(p_code text, p_participant text, p_person uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); v_hash text := _app_hash(p_participant); v_claim text;
begin
  if coalesce(p_participant, '') !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'invalid_participant'; end if;
  select claim_hash into v_claim from wish_people where id = p_person and group_id = g.id for update;
  if not found then raise exception 'person_not_found'; end if;
  if v_claim = v_hash then return; end if;
  if v_claim is not null then raise exception 'already_claimed'; end if;
  update wish_people set claim_hash = null where group_id = g.id and claim_hash = v_hash;
  update wish_people set claim_hash = v_hash where id = p_person;
end $$;

create or replace function wish_unclaim(p_code text, p_participant text) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true);
begin
  update wish_people set claim_hash = null where group_id = g.id and claim_hash = _app_hash(p_participant);
end $$;

-- Add yourself; the new name is this phone's.
create or replace function wish_join(p_code text, p_participant text, p_name text) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); v_id uuid; v_hash text := _app_hash(p_participant);
begin
  if coalesce(p_participant, '') !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'invalid_participant'; end if;
  v_id := _wish_add(g.id, p_name);
  update wish_people set claim_hash = null where group_id = g.id and claim_hash = v_hash;
  update wish_people set claim_hash = v_hash where id = v_id;
  update wish_groups set updated_at = now() where id = g.id;
  return v_id;
end $$;

-- Add (no id) or change one of your own wishes: {"id"?, "title", "url", "note"}. New ones go to the bottom.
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
    if (select count(*) from wish_items where person_id = me.id and removed_at is null) >= 100 then raise exception 'too_many_items'; end if;
    insert into wish_items (group_id, person_id, title, url, note, pos)
    values (g.id, me.id, v_title, v_url, v_note, coalesce((select max(pos) + 1 from wish_items where person_id = me.id), 0))
    returning id into v_id;
  end if;
  update wish_groups set updated_at = now() where id = g.id;
  return v_id;
end $$;

-- Remove one of your wishes. If someone already bought it, it's only hidden from you.
create or replace function wish_item_delete(p_code text, p_participant text, p_item uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); me wish_people%rowtype := _wish_me(g.id, p_participant);
begin
  if exists (select 1 from wish_buys where item_id = p_item) then
    update wish_items set removed_at = now() where id = p_item and person_id = me.id and removed_at is null;
  else
    delete from wish_items where id = p_item and person_id = me.id;
  end if;
  if not found then raise exception 'item_not_found'; end if;
  update wish_groups set updated_at = now() where id = g.id;
end $$;

-- Your wishes in order of preference: a JSON array of item ids, most wanted first.
create or replace function wish_reorder(p_code text, p_participant text, p_ids jsonb) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); me wish_people%rowtype := _wish_me(g.id, p_participant); x text; i int := 0;
begin
  if jsonb_typeof(coalesce(p_ids, 'null'::jsonb)) <> 'array' or jsonb_array_length(p_ids) > 200 then raise exception 'invalid_order'; end if;
  for x in select jsonb_array_elements_text(p_ids) loop
    update wish_items set pos = i where id = x::uuid and person_id = me.id;
    i := i + 1;
  end loop;
  -- anything not in the list (added on another phone meanwhile) keeps its place after these
  update wish_items set pos = i + pos where person_id = me.id and not (id::text in (select jsonb_array_elements_text(p_ids)));
  update wish_groups set updated_at = now() where id = g.id;
end $$;

-- Mark someone else's wish as bought by you (p_on true), or undo your own mark (p_on false).
create or replace function wish_buy(p_code text, p_participant text, p_item uuid, p_on boolean) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_group(p_code, true); me wish_people%rowtype := _wish_me(g.id, p_participant);
  it wish_items%rowtype; b wish_buys%rowtype;
begin
  select * into it from wish_items where id = p_item and group_id = g.id;
  if not found then raise exception 'item_not_found'; end if;
  if it.person_id = me.id then raise exception 'own_item'; end if;
  select * into b from wish_buys where item_id = it.id;
  if coalesce(p_on, true) then
    if found then
      if b.buyer_id = me.id then return; end if;
      raise exception 'already_bought';
    end if;
    if it.removed_at is not null then raise exception 'item_not_found'; end if;
    insert into wish_buys (item_id, group_id, buyer_id, buyer_name) values (it.id, g.id, me.id, me.name);
  else
    if not found then return; end if;
    if b.buyer_id is distinct from me.id then raise exception 'not_your_buy'; end if;
    delete from wish_buys where item_id = it.id;
    if it.removed_at is not null then delete from wish_items where id = it.id; end if;
  end if;
  update wish_groups set updated_at = now() where id = g.id;
end $$;

-- ------------------------------------------------------------ organizer

create or replace function wish_update(p_code text, p_owner_token text, p_name text, p_note text) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_owner(p_code, p_owner_token);
begin
  if _app_text(p_name, 80) = '' then raise exception 'invalid_title'; end if;
  update wish_groups set name = _app_text(p_name, 80), note = left(btrim(coalesce(p_note, '')), 1000), updated_at = now() where id = g.id;
end $$;

create or replace function wish_add_person(p_code text, p_owner_token text, p_name text) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_owner(p_code, p_owner_token); v_id uuid;
begin
  v_id := _wish_add(g.id, p_name);
  update wish_groups set updated_at = now() where id = g.id;
  return v_id;
end $$;

-- Takes the person out with their wishes. Things they marked as bought stay marked (under their name).
create or replace function wish_remove_person(p_code text, p_owner_token text, p_person uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_owner(p_code, p_owner_token);
begin
  delete from wish_people where id = p_person and group_id = g.id;
  if not found then raise exception 'person_not_found'; end if;
  update wish_groups set updated_at = now() where id = g.id;
end $$;

-- Free up a name so the right person can pick it (someone tapped the wrong one).
create or replace function wish_reset_claim(p_code text, p_owner_token text, p_person uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_owner(p_code, p_owner_token);
begin
  update wish_people set claim_hash = null where id = p_person and group_id = g.id;
  if not found then raise exception 'person_not_found'; end if;
end $$;

create or replace function wish_delete(p_code text, p_owner_token text) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare g wish_groups%rowtype := _wish_owner(p_code, p_owner_token);
begin
  delete from wish_groups where id = g.id;
end $$;

-- ------------------------------------------------------------ admin (/admin/)

create or replace function wish_admin_list(p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_err text := _rsvp_admin_ok(p_password);
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object('code', g.code, 'name', g.name,
      'people', (select count(*) from wish_people p where p.group_id = g.id),
      'items', (select count(*) from wish_items i where i.group_id = g.id and i.removed_at is null),
      'created_at', g.created_at, 'updated_at', g.updated_at) order by g.updated_at desc)
    from wish_groups g), '[]'::jsonb));
end $$;

create or replace function wish_admin_grant(p_password text, p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_err text := _rsvp_admin_ok(p_password); v_token text := _app_token();
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  update wish_groups set admin_hash = _app_hash(v_token) where code = lower(btrim(coalesce(p_code, '')));
  if not found then return jsonb_build_object('error', 'group_not_found'); end if;
  return jsonb_build_object('owner_token', v_token);
end $$;

create or replace function wish_admin_delete(p_password text, p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_err text := _rsvp_admin_ok(p_password); v_n int;
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  delete from wish_groups where code = lower(btrim(coalesce(p_code, '')));
  get diagnostics v_n = row_count;
  return jsonb_build_object('deleted', v_n);
end $$;

-- ------------------------------------------------------------ grants

revoke all on function _wish_group(text, boolean), _wish_owner(text, text), _wish_me(uuid, text), _wish_add(uuid, text), _wish_url(text),
  wish_create(text, text, jsonb), wish_get(text, text, text), wish_claim(text, text, uuid), wish_unclaim(text, text),
  wish_join(text, text, text), wish_item_save(text, text, jsonb), wish_item_delete(text, text, uuid), wish_reorder(text, text, jsonb),
  wish_buy(text, text, uuid, boolean), wish_update(text, text, text, text), wish_add_person(text, text, text),
  wish_remove_person(text, text, uuid), wish_reset_claim(text, text, uuid), wish_delete(text, text),
  wish_admin_list(text), wish_admin_grant(text, text), wish_admin_delete(text, text) from public;
do $$
declare r text;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function _wish_group(text, boolean), _wish_owner(text, text), _wish_me(uuid, text), '
                  || '_wish_add(uuid, text), _wish_url(text) from %I', r);
      -- the guest functions (wish_get, wish_claim, …) are granted through their gated_ wrappers below
      execute format('grant execute on function wish_create(text, text, jsonb), wish_update(text, text, text, text), '
                  || 'wish_add_person(text, text, text), wish_remove_person(text, text, uuid), wish_reset_claim(text, text, uuid), '
                  || 'wish_delete(text, text), wish_admin_list(text), wish_admin_grant(text, text), wish_admin_delete(text, text) to %I', r);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ passwords

alter table plan_locks drop constraint if exists plan_locks_app_check;
alter table plan_locks add constraint plan_locks_app_check check (app in ('rsvp', 'poll', 'wdw', 'doc', 'santa', 'basecamp', 'wish'));

-- Same as before (20261113220000_basecamp.sql), plus Wishlist.
create or replace function _lock_is_owner(p_app text, p_code text, p_token text) returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if coalesce(p_token, '') = '' then return false; end if;
  if p_app = 'rsvp' then
    select id into v_id from rsvp_events where code = _lock_code(p_code);
    return v_id is not null and _rsvp_is_owner(v_id, p_token);
  elsif p_app = 'wdw' then
    v_id := _wdw_event_id(p_code);
    return v_id is not null and _wdw_is_owner(v_id, p_token);
  elsif p_app = 'doc' then
    return exists (select 1 from plan_docs where code = _lock_code(p_code) and _doc_is_owner(owner_hash, admin_hash, p_token));
  elsif p_app = 'santa' then
    return exists (select 1 from santa_groups where code = _lock_code(p_code) and _doc_is_owner(owner_hash, admin_hash, p_token));
  elsif p_app = 'basecamp' then
    return exists (select 1 from bc_sessions where code = _lock_code(p_code) and _doc_is_owner(owner_hash, admin_hash, p_token));
  elsif p_app = 'wish' then
    return exists (select 1 from wish_groups where code = _lock_code(p_code) and _doc_is_owner(owner_hash, admin_hash, p_token));
  elsif p_app = 'poll' then
    -- Poll's owner check: delete the poll with this key inside a savepoint, confirm it's gone, then
    -- roll the delete back. Nothing is changed.
    begin
      perform poll_delete(p_code, p_token);
      begin
        if poll_get(p_code, null, null) is not null then raise exception 'lock_probe_still_there'; end if;
      exception when others then
        if sqlerrm = 'lock_probe_still_there' then raise; end if;   -- not_found errors mean it was deleted
      end;
      raise exception 'lock_probe_owner';
    exception when others then
      return sqlerrm = 'lock_probe_owner';
    end;
  end if;
  return false;
end $$;

-- Same list as before (20261125000000_little_ones.sql), plus Wishlist's guest functions.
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
    ['wish', 'wish_item_delete'], ['wish', 'wish_reorder'], ['wish', 'wish_buy']
  ] loop
    perform _lock_wrap(w[1], w[2]);
  end loop;
end $$;

select _lock_wrap_all();
