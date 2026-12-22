-- Use the age fixed by the server at receipt, never an age supplied by a client.
do $migration$
declare definition text;
  old_clause constant text := $old$'submissionId',s.id,'formVersion',f.version,'receivedAt',s.received_at,$old$;
  new_clause constant text := $new$'submissionId',s.id,'formVersion',f.version,'receivedAt',s.received_at,
    'ageAtSubmissionYears',s.age_years,'ageReferenceDate',s.age_reference_date,'ageTimezone','America/La_Paz',
    'identityDocumentMissing',nullif(trim(s.identification->>'identityDocument'),'') is null,$new$;
begin
  select pg_get_functiondef('public.intake_review_context(uuid,uuid)'::regprocedure) into definition;
  if position(old_clause in definition)=0 then raise exception 'INTAKE_IDENTITY_ALERT_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_clause,new_clause);
end $migration$;

create function intake_private.validate_age_clarification() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.outcome in ('reviewed','reconfirmed')
    and exists(select 1 from public.patient_intake_submissions s where s.id=new.submission_id and s.age_years>120)
    and nullif(trim(new.resolutions->>'reason'),'') is null then raise exception 'INTAKE_REASON_REQUIRED'; end if;
  return new;
end $$;
revoke all on function intake_private.validate_age_clarification() from public,anon,authenticated,service_role;
create trigger zz_intake_age_clarification before insert on public.patient_intake_reviews
  for each row execute function intake_private.validate_age_clarification();
