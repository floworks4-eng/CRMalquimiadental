-- Read the unified projection without merging deleted marks back from old tables.
create function public.clinical_dental_projection(p_patient uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(public.can_read_clinical(p_patient),false) then raise exception 'FORBIDDEN'; end if;
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found then return null; end if;
  perform 1 from public.patients where id=p_patient for share;
  select jsonb_agg(jsonb_build_object('tooth',tooth,'state',clinical_private.current_tooth(p_patient,tooth)) order by tooth) into result
  from generate_series(11,85) tooth where tooth between 11 and 18 or tooth between 21 and 28 or tooth between 31 and 38 or tooth between 41 and 48
    or tooth between 51 and 55 or tooth between 61 and 65 or tooth between 71 and 75 or tooth between 81 and 85;
  return result;
end $$;
revoke all on function public.clinical_dental_projection(uuid) from public,anon,authenticated,service_role;
grant execute on function public.clinical_dental_projection(uuid) to authenticated;
