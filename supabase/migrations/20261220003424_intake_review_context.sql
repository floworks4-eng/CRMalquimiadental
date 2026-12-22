-- Authenticated, appointment-scoped read for a received declaration. The public
-- token never authorizes this function and reception is not a clinical reader.
create function public.intake_review_context(p_appointment uuid, p_submission uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.appointments; p public.patients; s public.patient_intake_submissions;
  f public.patient_intake_form_versions; acceptance public.patient_intake_acceptances;
  review public.patient_intake_reviews; member_role text;
begin
  if auth.uid() is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  select * into a from public.appointments where id=p_appointment;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  select role::text into member_role from public.clinic_members
    where clinic_id=a.clinic_id and user_id=auth.uid() and active;
  if (member_role='clinic_admin' or (member_role='dentist' and a.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(a.patient_id),false) then raise exception 'INTAKE_FORBIDDEN'; end if;
  select submission.* into s from public.patient_intake_submissions submission
    join public.patient_intake_requests request on request.id=submission.request_id
    where submission.id=p_submission and request.appointment_id=a.id and submission.patient_id=a.patient_id
      and submission.clinic_id=a.clinic_id;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  select * into p from public.patients where id=a.patient_id and clinic_id=a.clinic_id;
  select * into f from public.patient_intake_form_versions where id=s.form_version_id and clinic_id=a.clinic_id;
  select * into acceptance from public.patient_intake_acceptances where id=s.acceptance_id and submission_id=s.id;
  if p.id is null or f.id is null or acceptance.id is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  select * into review from public.patient_intake_reviews where submission_id=s.id order by version desc limit 1;
  return jsonb_build_object(
    'submissionId',s.id,'formVersion',f.version,'receivedAt',s.received_at,
    'identity',s.identification,'answers',s.original_payload->'clinicalAnswers','definition',f.definition->'clinicalFields',
    'acceptanceText',acceptance.accepted_text,'acceptanceVersion',acceptance.acceptance_version,
    'patient',jsonb_build_object('fullName',p.full_name,'givenNames',p.given_names,'familyNames',p.family_names,
      'birthDate',p.birth_date,'identityDocument',p.identity_document,'email',p.email,'sex',p.sex,
      'residence',p.zone,'address',p.address,'mobilePhone',p.phone_e164,'landlinePhone',p.landline_phone,'maritalStatus',p.marital_status,'occupation',p.occupation),
    'patientRevision',p.intake_revision,'appointmentRevision',a.intake_revision,
    'anamnesisVersion',(select coalesce(max(version),0) from public.anamnesis_versions where patient_id=p.id),
    'reviewVersion',coalesce(review.version,0),'reviewOutcome',review.outcome,
    'requiresReconfirmation',(select request.appointment_snapshot<>intake_private.appointment_snapshot(a) from public.patient_intake_requests request where request.id=s.request_id),
    'reviewCurrent',coalesce(review.outcome in ('reviewed','reconfirmed') and review.identity_confirmed and review.answers_reviewed
      and review.patient_revision=p.intake_revision and review.appointment_snapshot=intake_private.appointment_snapshot(a)
      and (review.reviewed_by=a.dentist_id or review.intervention_reason is not null)
      and not exists(select 1 from public.patient_intake_submissions newer where newer.patient_id=p.id and newer.clinic_id=p.clinic_id
        and (newer.received_at,newer.id)>(s.received_at,s.id)),false)
  );
end $$;
revoke all on function public.intake_review_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.intake_review_context(uuid,uuid) to authenticated;
