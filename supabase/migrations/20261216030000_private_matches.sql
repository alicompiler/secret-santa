-- Run this whole file in Supabase SQL Editor to upgrade any previous Secret Santa
-- version. Removes obsolete participant emails. Keeps registrations, codes and draws.
begin;

-- Block older registration and draw requests until the changes commit together.
lock table santa.participants in access exclusive mode;
drop function if exists public.santa_register(text,text,text);
drop function if exists public.santa_register(text,text);
drop function if exists public.santa_reveal(text);
drop function if exists public.santa_reveal(uuid);
drop function if exists public.santa_remove(uuid);
drop function if exists public.santa_draw(uuid[]);
drop function if exists public.santa_draw_by_office(uuid[]);

alter table santa.participants drop column if exists work_email;
alter table santa.participants add column if not exists match_code text not null unique
  default upper(left(replace(gen_random_uuid()::text, '-', ''), 20));

create or replace function public.santa_workshop() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object(
      'drawn', count(recipient_id) > 0,
      'people', case when count(recipient_id) > 0 then '[]'::jsonb else
        coalesce(jsonb_agg(
          jsonb_build_object('id', id, 'name', name, 'office', office)
          order by registered_at desc, id
        ), '[]'::jsonb) end
    )
    from santa.participants
  );
end;
$$;

-- Only a successful insert returns its own code. A duplicate never returns it.
create or replace function public.santa_join(p_name text, p_office text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  full_name text := btrim(regexp_replace(p_name, '[[:space:]]+', ' ', 'g'));
  new_code text;
begin
  perform santa.lock_open_draw();
  if exists (
    select 1 from santa.participants
    where office = p_office
      and lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))) = lower(full_name)
  ) then
    raise unique_violation using message = 'duplicate_participant';
  end if;
  insert into santa.participants(name, office) values (full_name, p_office)
    returning match_code into new_code;
  return jsonb_build_object('code', new_code, 'workshop', public.santa_workshop());
end;
$$;

create or replace function public.santa_remove(p_id uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.lock_open_draw();
  delete from santa.participants
    where id = p_id and match_code = upper(translate(p_code, ' -', ''));
  if not found then raise exception 'invalid_code'; end if;
  return public.santa_workshop();
end;
$$;

create or replace function public.santa_my_match(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object('name', recipient.name, 'office', recipient.office)
    from santa.participants giver
    join santa.participants recipient on recipient.id = giver.recipient_id
    where giver.match_code = upper(translate(p_code, ' -', ''))
  );
end;
$$;

revoke execute on function public.santa_join(text,text), public.santa_remove(uuid,text),
  public.santa_my_match(text) from public, anon, authenticated;
grant execute on function public.santa_join(text,text), public.santa_remove(uuid,text),
  public.santa_my_match(text) to authenticated;

create or replace function public.santa_confirm_draw(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  roster uuid[];
begin
  perform santa.lock_open_draw();
  select array_agg(id) into roster from santa.participants;
  if coalesce(cardinality(roster), 0) < 2 then raise exception 'too_few'; end if;
  if cardinality(p_ids) is distinct from cardinality(roster) or not (roster <@ p_ids) then
    raise exception 'roster_changed';
  end if;
  if exists (select office from santa.participants group by office having count(*) = 1) then
    raise exception 'office_too_small';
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

revoke execute on function public.santa_confirm_draw(uuid[]) from public, anon, authenticated;
grant execute on function public.santa_confirm_draw(uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;

select 'Secret Santa registration ready' as status;
