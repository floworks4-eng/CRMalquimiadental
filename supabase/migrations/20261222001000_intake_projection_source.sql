-- Return only the exact immutable columns used to project a reviewed name.
-- Authorization is identical to the existing appointment-scoped review read.
create function public.intake_name_projection_source(p_appointment uuid,p_submission uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare given_value text; family_value text;
begin
  perform public.intake_review_context(p_appointment,p_submission);
  select given_names,family_names into given_value,family_value from public.patient_intake_submissions where id=p_submission;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  return jsonb_build_object('givenNames',given_value,'familyNames',family_value);
end $$;
revoke all on function public.intake_name_projection_source(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.intake_name_projection_source(uuid,uuid) to authenticated;
