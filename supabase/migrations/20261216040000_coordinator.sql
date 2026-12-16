-- Run after 20261216030000_private_matches.sql, every time that file is run.
-- Adds the coordinator account, event details, offices and gift ideas. Only the
-- coordinator can draw, change settings, or verify, edit and remove people.
-- Safe to run again. Keeps registrations, codes, draws and settings.
begin;

alter table santa.participants add column if not exists checked boolean not null default false;
alter table santa.participants add column if not exists seen_at timestamptz;

create table if not exists santa.settings (
  id boolean primary key default true check (id),
  registration_open boolean not null default true
);
alter table santa.settings
  add column if not exists event_date date,
  add column if not exists budget text not null default '' check (char_length(budget) <= 60),
  add column if not exists note text not null default '' check (char_length(note) <= 300),
  add column if not exists offices text[] not null default array['اليرموك', 'العرصات'];
-- Offices now come from the settings. Functions below check them.
alter table santa.participants drop constraint if exists participants_office_check;
alter table santa.participants add column if not exists
  wish text not null default '' check (char_length(wish) <= 200);
insert into santa.settings default values on conflict do nothing;
alter table santa.settings enable row level security;
revoke all on santa.settings from public, anon, authenticated;

create or replace function santa.is_coordinator() returns boolean
language sql stable security invoker set search_path = '' as $$
  select coalesce(auth.jwt()->>'email' = 'coordinator@example.com', false);
$$;
revoke execute on function santa.is_coordinator() from public, anon, authenticated;

create or replace function santa.check_access() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null
    or coalesce(auth.jwt()->>'email', '') not in ('santa@example.com', 'coordinator@example.com')
    or coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'false' then
    raise exception 'shared_login_required' using errcode = '42501';
  end if;
end;
$$;

create or replace function santa.require_coordinator() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  perform santa.check_access();
  if not santa.is_coordinator() then
    raise exception 'coordinator_required' using errcode = '42501';
  end if;
end;
$$;

-- Call after lock_open_draw. The coordinator can still change a closed list.
create or replace function santa.check_registration() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not santa.is_coordinator()
    and not (select registration_open from santa.settings) then
    raise exception 'registration_closed';
  end if;
end;
$$;

create or replace function santa.check_office(p_office text) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not coalesce(p_office = any (select unnest(offices) from santa.settings), false) then
    raise check_violation using message = 'unknown_office';
  end if;
end;
$$;
revoke execute on function santa.require_coordinator(), santa.check_registration(), santa.check_office(text)
  from public, anon, authenticated;

-- After the draw only the coordinator gets names, with who has looked. Never pairings.
create or replace function public.santa_workshop() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object(
      'coordinator', santa.is_coordinator(),
      'registration_open', (select registration_open from santa.settings),
      'offices', (select to_jsonb(offices) from santa.settings),
      'event', (select jsonb_build_object('date', event_date, 'budget', budget, 'note', note)
        from santa.settings),
      'drawn', count(recipient_id) > 0,
      'people', case when count(recipient_id) > 0 and not santa.is_coordinator() then '[]'::jsonb else
        coalesce(jsonb_agg(
          jsonb_build_object('id', id, 'name', name, 'office', office)
            || case when santa.is_coordinator()
              then jsonb_build_object('checked', checked, 'seen', seen_at is not null, 'wish', wish)
              else '{}'::jsonb end
          order by registered_at desc, id
        ), '[]'::jsonb) end
    )
    from santa.participants
  );
end;
$$;

drop function if exists public.santa_join(text,text);
create or replace function public.santa_join(p_name text, p_office text, p_wish text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  full_name text := btrim(regexp_replace(p_name, '[[:space:]]+', ' ', 'g'));
  new_code text;
begin
  perform santa.lock_open_draw();
  perform santa.check_registration();
  perform santa.check_office(p_office);
  if exists (
    select 1 from santa.participants
    where office = p_office
      and lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))) = lower(full_name)
  ) then
    raise unique_violation using message = 'duplicate_participant';
  end if;
  insert into santa.participants(name, office, wish)
    values (full_name, p_office, btrim(coalesce(p_wish, '')))
    returning match_code into new_code;
  return jsonb_build_object('code', new_code, 'workshop', public.santa_workshop());
end;
$$;

-- Replaces removal by code, which anyone signed in could use. After the draw, the
-- leaver's giver takes over the leaver's recipient. Nobody else's match changes.
-- p_drawn is what the coordinator's screen showed, so a stale screen cannot change
-- a finished draw without its warning.
drop function if exists public.santa_remove(uuid,text);
drop function if exists public.santa_remove(uuid);
create or replace function public.santa_remove(p_id uuid, p_drawn boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  next_id uuid;
  giver_id uuid;
begin
  perform santa.require_coordinator();
  lock table santa.participants in exclusive mode;
  select recipient_id into next_id from santa.participants where id = p_id;
  if not found or (next_id is not null) is distinct from p_drawn then
    raise exception 'roster_changed';
  end if;
  if next_id is not null then
    select id into giver_id from santa.participants where recipient_id = p_id;
    if giver_id = next_id then raise exception 'pair_left'; end if;
    update santa.participants set recipient_id = null where id = p_id;
    update santa.participants set recipient_id = next_id, seen_at = null where id = giver_id;
  end if;
  delete from santa.participants where id = p_id;
  return public.santa_workshop();
end;
$$;

-- Name the giver too, so nobody mistakes a colleague's match for their own.
create or replace function public.santa_my_match(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  clean_code text := upper(translate(p_code, ' -', ''));
begin
  perform santa.check_access();
  -- Distinct from a wrong code, so browsers keep saved codes after a cancelled draw.
  if not exists (select 1 from santa.participants where recipient_id is not null) then
    raise exception 'not_drawn';
  end if;
  update santa.participants set seen_at = now()
    where match_code = clean_code and recipient_id is not null and seen_at is null;
  return (
    select jsonb_build_object('name', recipient.name, 'office', recipient.office,
      'wish', recipient.wish, 'giver', jsonb_build_object('name', giver.name, 'office', giver.office))
    from santa.participants giver
    join santa.participants recipient on recipient.id = giver.recipient_id
    where giver.match_code = clean_code
  );
end;
$$;

create or replace function public.santa_confirm_draw(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  roster uuid[];
begin
  perform santa.require_coordinator();
  perform santa.lock_open_draw();
  select array_agg(id) into roster from santa.participants;
  if coalesce(cardinality(roster), 0) < 2 then raise exception 'too_few'; end if;
  if cardinality(p_ids) is distinct from cardinality(roster) or not (roster <@ p_ids) then
    raise exception 'roster_changed';
  end if;
  if exists (select office from santa.participants group by office having count(*) = 1) then
    raise exception 'office_too_small';
  end if;
  if exists (select 1 from santa.participants where not checked) then
    raise exception 'not_verified';
  end if;

  -- Each office has its own random order. The last giver gets the first name.
  with assignments as (
    select id, coalesce(lead(id) over ring, first_value(id) over ring) as recipient
    from santa.participants
    window ring as (partition by office order by gen_random_uuid())
  )
  update santa.participants p set recipient_id = a.recipient
    from assignments a where p.id = a.id;
  return public.santa_workshop();
end;
$$;

create or replace function public.santa_set_registration(p_open boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.require_coordinator();
  perform santa.lock_open_draw();
  update santa.settings set registration_open = p_open where id;
  return public.santa_workshop();
end;
$$;

create or replace function public.santa_check(p_id uuid, p_checked boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.require_coordinator();
  perform santa.lock_open_draw();
  update santa.participants set checked = p_checked where id = p_id;
  if not found then raise exception 'roster_changed'; end if;
  return public.santa_workshop();
end;
$$;

drop function if exists public.santa_edit(uuid,text,text);
create or replace function public.santa_edit(p_id uuid, p_name text, p_office text, p_wish text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  full_name text := btrim(regexp_replace(p_name, '[[:space:]]+', ' ', 'g'));
begin
  perform santa.require_coordinator();
  perform santa.lock_open_draw();
  perform santa.check_office(p_office);
  if exists (
    select 1 from santa.participants
    where id <> p_id and office = p_office
      and lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))) = lower(full_name)
  ) then
    raise unique_violation using message = 'duplicate_participant';
  end if;
  update santa.participants set name = full_name, office = p_office,
    wish = btrim(coalesce(p_wish, '')) where id = p_id;
  if not found then raise exception 'roster_changed'; end if;
  return public.santa_workshop();
end;
$$;

-- Works before and after the draw. The old code stops working, so its owner
-- notices if someone replaced it without asking.
create or replace function public.santa_new_code(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  new_code text;
begin
  perform santa.require_coordinator();
  update santa.participants
    set match_code = upper(left(replace(gen_random_uuid()::text, '-', ''), 20)), seen_at = null
    where id = p_id returning match_code into new_code;
  if not found then raise exception 'roster_changed'; end if;
  return jsonb_build_object('code', new_code, 'workshop', public.santa_workshop());
end;
$$;

-- Keeps people and codes, and leaves registration closed until it is reopened.
create or replace function public.santa_cancel_draw() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.require_coordinator();
  lock table santa.participants in exclusive mode;
  update santa.participants set recipient_id = null, seen_at = null where recipient_id is not null;
  if not found then raise exception 'not_drawn'; end if;
  update santa.settings set registration_open = false where id;
  return public.santa_workshop();
end;
$$;

create or replace function public.santa_save_settings(
  p_date date, p_budget text, p_note text, p_offices text[]
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  clean text[];
begin
  perform santa.require_coordinator();
  lock table santa.participants in exclusive mode;
  select array_agg(office order by position) into clean from (
    select btrim(value) as office, min(n) as position
    from unnest(p_offices) with ordinality as list(value, n)
    where btrim(value) <> '' group by btrim(value)
  ) as offices;
  if clean is null or cardinality(clean) > 12
    or exists (select 1 from unnest(clean) as office where char_length(office) > 24) then
    raise check_violation using message = 'invalid_offices';
  end if;
  if exists (select 1 from santa.participants where office <> all (clean)) then
    raise exception 'office_in_use';
  end if;
  update santa.settings set event_date = p_date, budget = btrim(coalesce(p_budget, '')),
    note = btrim(coalesce(p_note, '')), offices = clean where id;
  return public.santa_workshop();
end;
$$;

-- Permanently deletes everyone, with their codes and matches. Keeps offices.
create or replace function public.santa_new_season() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.require_coordinator();
  lock table santa.participants in exclusive mode;
  delete from santa.participants where id is not null;
  update santa.settings set registration_open = true, event_date = null, budget = '', note = '' where id;
  return public.santa_workshop();
end;
$$;

revoke execute on function public.santa_set_registration(boolean), public.santa_remove(uuid,boolean),
  public.santa_check(uuid,boolean),
  public.santa_edit(uuid,text,text,text), public.santa_new_code(uuid), public.santa_cancel_draw(),
  public.santa_join(text,text,text), public.santa_save_settings(date,text,text,text[]),
  public.santa_new_season()
  from public, anon, authenticated;
grant execute on function public.santa_set_registration(boolean), public.santa_remove(uuid,boolean),
  public.santa_check(uuid,boolean),
  public.santa_edit(uuid,text,text,text), public.santa_new_code(uuid), public.santa_cancel_draw(),
  public.santa_join(text,text,text), public.santa_save_settings(date,text,text,text[]),
  public.santa_new_season()
  to authenticated;

notify pgrst, 'reload schema';
commit;

select 'Secret Santa coordinator ready' as status;
