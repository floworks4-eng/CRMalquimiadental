-- Task 6: guarded start. Existing functions remain compatible while the gate is off.
create function clinical_private.guard_single_open_session() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if found and new.status='open' then
    perform 1 from public.patients where id=new.patient_id for update;
    if exists(select 1 from public.clinical_sessions where patient_id=new.patient_id and status='open') then
      raise exception 'MULTIPLE_OPEN_SESSIONS';
    end if;
  end if;
  return new;
end $$;
revoke all on function clinical_private.guard_single_open_session() from public,anon,authenticated,service_role;
create trigger clinical_single_open_session before insert on public.clinical_sessions for each row execute function clinical_private.guard_single_open_session();
alter function public.start_encounter(uuid) set schema clinical_private;
alter function clinical_private.start_encounter(uuid) rename to start_encounter_legacy;
alter function public.start_care(uuid) set schema clinical_private;
alter function clinical_private.start_care(uuid) rename to start_care_legacy;
revoke all on function clinical_private.start_encounter_legacy(uuid),clinical_private.start_care_legacy(uuid) from public,anon,authenticated,service_role;
do $$ declare definition text; begin
  select pg_get_functiondef('clinical_private.start_care_legacy(uuid)'::regprocedure) into definition;
  if position('public.start_encounter(p_appointment)' in definition)=0 then raise exception 'START_MIGRATION_MISMATCH'; end if;
  execute replace(definition,'public.start_encounter(p_appointment)','clinical_private.start_encounter_legacy(p_appointment)');
end $$;

create function public.start_care(p_appointment uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.appointments;p public.patients;e public.encounters;s public.clinical_sessions;
  submission public.patient_intake_submissions;review public.patient_intake_reviews;role_value public.member_role; result jsonb;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found then return clinical_private.start_care_legacy(p_appointment); end if;
  select * into a from public.appointments where id=p_appointment;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into p from public.patients where id=a.patient_id for update;
  select * into a from public.appointments where id=p_appointment for update;
  if a.patient_id is distinct from p.id or a.clinic_id is distinct from p.clinic_id then raise exception 'NOT_FOUND'; end if;
  select role into role_value from public.clinic_members where clinic_id=a.clinic_id and user_id=auth.uid() and active for share;
  if (role_value='clinic_admin' or (role_value='dentist' and a.dentist_id=auth.uid())) is not true then raise exception 'FORBIDDEN'; end if;
  if p.status='inactive' or p.archived_at is not null then raise exception 'FORBIDDEN'; end if;
  select * into e from public.encounters where appointment_id=a.id for update;
  if found then
    if e.status::text<>'in_progress' or a.status::text<>'in_progress' then raise exception 'ALREADY_FINISHED'; end if;
    select * into s from public.clinical_sessions where encounter_id=e.id for update;
    if not found or s.status<>'open' then raise exception 'SESSION_CONFLICT'; end if;
    if exists(select 1 from public.clinical_sessions where patient_id=p.id and status='open' and id<>s.id) then raise exception 'MULTIPLE_OPEN_SESSIONS'; end if;
    return jsonb_build_object('encounterId',e.id,'patientId',p.id,'sessionId',s.id);
  end if;
  if a.status::text not in ('scheduled','confirmed','checked_in') then raise exception 'INVALID_TRANSITION'; end if;
  if exists(select 1 from public.clinical_sessions where patient_id=p.id and status='open') then raise exception 'MULTIPLE_OPEN_SESSIONS'; end if;
  if p.status='new' and exists(select 1 from public.clinical_sessions where patient_id=p.id) then raise exception 'HISTORICAL_RECONCILIATION_REQUIRED'; end if;
  select * into submission from public.patient_intake_submissions where patient_id=p.id and clinic_id=p.clinic_id order by received_at desc,id desc limit 1;
  if p.status='new' or submission.id is not null then
    if submission.id is null then raise exception 'INTAKE_REVIEW_REQUIRED'; end if;
    select * into review from public.patient_intake_reviews where submission_id=submission.id order by version desc limit 1;
    if review.id is null or review.outcome not in ('reviewed','reconfirmed') or not review.identity_confirmed or not review.answers_reviewed
      or review.patient_revision<>p.intake_revision or review.appointment_snapshot<>intake_private.appointment_snapshot(a)
      or (review.reviewed_by<>a.dentist_id and review.intervention_reason is null) then raise exception 'INTAKE_REVIEW_REQUIRED'; end if;
  end if;
  result:=clinical_private.start_care_legacy(a.id);
  select * into s from public.clinical_sessions where encounter_id=(result->>'encounterId')::uuid;
  return result||jsonb_build_object('sessionId',s.id);
end $$;
create function public.start_encounter(p_appointment uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found then return clinical_private.start_encounter_legacy(p_appointment); end if;
  result:=public.start_care(p_appointment);
  return (result->>'encounterId')::uuid;
end $$;
revoke all on function public.start_care(uuid),public.start_encounter(uuid) from public,anon,authenticated,service_role;
grant execute on function public.start_care(uuid),public.start_encounter(uuid) to authenticated;
