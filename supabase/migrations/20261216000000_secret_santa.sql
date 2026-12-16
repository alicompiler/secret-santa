-- One exchange shared by both offices. Only the RPCs below can read or change it.
begin;
create schema santa;
revoke all on schema santa from public, anon, authenticated;

create table santa.participants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80 and name ~ '[^[:space:]]'),
  work_email text not null unique check (
    char_length(work_email) <= 254 and work_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  ),
  office text not null check (office in ('اليرموك', 'العرصات')),
  registered_at timestamptz not null default now(),
  recipient_id uuid unique references santa.participants(id) check (recipient_id <> id)
);
alter table santa.participants enable row level security;
revoke all on santa.participants from public, anon, authenticated;

create function santa.check_access() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt()->>'email' is distinct from 'santa@example.com'
    or coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'false' then
    raise exception 'shared_login_required' using errcode = '42501';
  end if;
end;
$$;

create function public.santa_workshop() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object(
      'drawn', count(recipient_id) > 0,
      'people', coalesce(jsonb_agg(
        jsonb_build_object('id', id, 'name', name, 'office', office)
        order by registered_at desc, id
      ) filter (where recipient_id is null), '[]'::jsonb)
    )
    from santa.participants
  );
end;
$$;

-- Serialize roster changes and the draw, including when the roster is empty.
create function santa.lock_open_draw() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  perform santa.check_access();
  lock table santa.participants in exclusive mode;
  if exists (select 1 from santa.participants where recipient_id is not null) then
    raise exception 'draw_closed';
  end if;
end;
$$;

create function public.santa_register(p_name text, p_email text, p_office text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.lock_open_draw();
  insert into santa.participants(name, work_email, office)
  values (btrim(p_name), lower(btrim(p_email)), p_office);
  return public.santa_workshop();
end;
$$;

create function public.santa_remove(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.lock_open_draw();
  delete from santa.participants where id = p_id;
  return public.santa_workshop();
end;
$$;

create function public.santa_draw(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  shuffled uuid[];
  total integer;
begin
  perform santa.lock_open_draw();
  select array_agg(id order by gen_random_uuid()), count(*) into shuffled, total
    from santa.participants;
  if total < 2 then raise exception 'too_few'; end if;
  if cardinality(p_ids) is distinct from total or not (shuffled <@ p_ids) then
    raise exception 'roster_changed';
  end if;

  -- Make a ring so every person gives and receives exactly once.
  update santa.participants as p
    set recipient_id = shuffled[(i % total) + 1]
    from generate_series(1, total) as i
    where p.id = shuffled[i];
  return public.santa_workshop();
end;
$$;

create function public.santa_reveal(p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform santa.check_access();
  return (
    select jsonb_build_object('name', recipient.name, 'office', recipient.office)
    from santa.participants giver
    join santa.participants recipient on recipient.id = giver.recipient_id
    where giver.work_email = lower(btrim(p_email))
  );
end;
$$;

revoke execute on all functions in schema santa from public, anon, authenticated;
revoke execute on function public.santa_workshop(), public.santa_draw(uuid[]),
  public.santa_register(text,text,text), public.santa_remove(uuid), public.santa_reveal(text)
  from public, anon, authenticated;
grant execute on function public.santa_workshop(), public.santa_draw(uuid[]),
  public.santa_register(text,text,text), public.santa_remove(uuid), public.santa_reveal(text)
  to authenticated;
commit;
