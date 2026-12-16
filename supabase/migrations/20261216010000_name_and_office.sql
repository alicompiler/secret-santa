-- Keep participant IDs and existing assignments. Remove participant emails only.
begin;
drop function public.santa_register(text,text,text);
drop function public.santa_reveal(text);
alter table santa.participants drop column work_email;

-- Keep names available for the picker after the draw. Never send recipient IDs.
create or replace function public.santa_workshop() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object(
      'drawn', count(recipient_id) > 0,
      'people', coalesce(jsonb_agg(
        jsonb_build_object('id', id, 'name', name, 'office', office)
        order by registered_at desc, id
      ), '[]'::jsonb)
    )
    from santa.participants
  );
end;
$$;

create function public.santa_register(p_name text, p_office text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  full_name text := btrim(regexp_replace(p_name, '[[:space:]]+', ' ', 'g'));
begin
  -- This lock serializes registration, including the duplicate check. Old
  -- exchanges can already contain namesakes, so don't merge or delete them.
  perform santa.lock_open_draw();
  if exists (
    select 1 from santa.participants
    where office = p_office
      and lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))) = lower(full_name)
  ) then
    raise unique_violation using message = 'duplicate_participant';
  end if;
  insert into santa.participants(name, office) values (full_name, p_office);
  return public.santa_workshop();
end;
$$;

create function public.santa_reveal(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object('name', recipient.name, 'office', recipient.office)
    from santa.participants giver
    join santa.participants recipient on recipient.id = giver.recipient_id
    where giver.id = p_id
  );
end;
$$;

revoke execute on function public.santa_register(text,text), public.santa_reveal(uuid)
  from public, anon, authenticated;
grant execute on function public.santa_register(text,text), public.santa_reveal(uuid)
  to authenticated;
notify pgrst, 'reload schema';
commit;
