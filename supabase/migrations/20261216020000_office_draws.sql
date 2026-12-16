-- A distinct RPC keeps new clients from accidentally using an older mixed draw.
-- Completed exchanges keep their existing assignments.
begin;
drop function public.santa_draw(uuid[]);

create function public.santa_draw_by_office(p_ids uuid[]) returns jsonb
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

revoke execute on function public.santa_draw_by_office(uuid[]) from public, anon, authenticated;
grant execute on function public.santa_draw_by_office(uuid[]) to authenticated;
notify pgrst, 'reload schema';
commit;
