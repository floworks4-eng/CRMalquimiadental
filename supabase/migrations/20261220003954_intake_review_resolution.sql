-- Idempotent, appointment-scoped professional review. Original declarations
-- remain immutable; only explicitly selected declared fields reach patients.
create table intake_private.review_receipts (
  clinic_id uuid not null references public.clinics(id),
  actor_id uuid not null references public.profiles(id),
  operation_key uuid not null,
  payload_hash bytea not null,
  review_id uuid not null references public.patient_intake_reviews(id),
  response jsonb not null,
  primary key(clinic_id,actor_id,operation_key)
);
alter table intake_private.review_receipts enable row level security;
revoke all on intake_private.review_receipts from public,anon,authenticated,service_role;

create function public.intake_review_resolve(
  p_appointment uuid,p_submission uuid,p_key uuid,p_patient_revision bigint,p_appointment_revision bigint,
  p_anamnesis_version integer,p_review_version integer,p_outcome text,p_identity_confirmed boolean,p_answers_reviewed boolean,
  p_decisions jsonb,p_acknowledgments jsonb,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.appointments; p public.patients; r public.patient_intake_requests; s public.patient_intake_submissions;
  previous public.patient_intake_reviews; prior intake_private.review_receipts; role_value text;
  hash_value bytea; result jsonb; new_review uuid:=gen_random_uuid(); key_name text; item record;
  raw_phone text; normalized_phone text; declared_name text; current_version integer;
  fields text[]:=array['name','birthDate','identityDocument','email','sex','residence','address','mobilePhone','landlinePhone','maritalStatus','occupation'];
begin
  if auth.uid() is null or p_appointment is null or p_submission is null or p_key is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  select * into a from public.appointments where id=p_appointment;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  perform 1 from public.patients where id=a.patient_id for update;
  select * into a from public.appointments where id=p_appointment for update;
  select * into p from public.patients where id=a.patient_id and clinic_id=a.clinic_id;
  select role::text into role_value from public.clinic_members where clinic_id=a.clinic_id and user_id=auth.uid() and active for share;
  if (role_value='clinic_admin' or (role_value='dentist' and a.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(a.patient_id),false) then raise exception 'INTAKE_FORBIDDEN'; end if;
  if p.id is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  hash_value:=sha256(convert_to(jsonb_build_array(p_appointment,p_submission,p_key,p_patient_revision,p_appointment_revision,
    p_anamnesis_version,p_review_version,p_outcome,p_identity_confirmed,p_answers_reviewed,p_decisions,p_acknowledgments,p_reason)::text,'UTF8'));
  select * into prior from intake_private.review_receipts where clinic_id=a.clinic_id and actor_id=auth.uid() and operation_key=p_key;
  if found then
    if prior.payload_hash<>hash_value then raise exception 'INTAKE_REVIEW_KEY_CONFLICT'; end if;
    return prior.response;
  end if;
  if p_patient_revision is null or p_appointment_revision is null or p_anamnesis_version is null or p_review_version is null
    or p_outcome not in ('reviewed','reconfirmed','needs_clarification') or p_outcome is null
    or jsonb_typeof(p_decisions) is distinct from 'object' or jsonb_typeof(p_acknowledgments) is distinct from 'array'
    or octet_length(p_decisions::text)>12000 or octet_length(p_acknowledgments::text)>12000
    or char_length(p_reason)>500 then raise exception 'INTAKE_REVIEW_INVALID'; end if;
  if (auth.uid()<>a.dentist_id or p_outcome='needs_clarification') and nullif(trim(p_reason),'') is null then raise exception 'INTAKE_REASON_REQUIRED'; end if;
  if p.intake_revision<>p_patient_revision or a.intake_revision<>p_appointment_revision
    or a.status::text not in ('scheduled','confirmed','checked_in') then raise exception 'INTAKE_REVIEW_CONFLICT'; end if;
  select request.* into r from public.patient_intake_requests request
    join public.patient_intake_submissions submission on submission.request_id=request.id
    where submission.id=p_submission and request.appointment_id=a.id and request.patient_id=p.id and request.clinic_id=a.clinic_id for update of request;
  if not found or r.status<>'consumed' then raise exception 'INTAKE_REVIEW_CONFLICT'; end if;
  select * into s from public.patient_intake_submissions where id=p_submission and patient_id=p.id and clinic_id=a.clinic_id for update;
  if not found or (r.appointment_snapshot<>intake_private.appointment_snapshot(a) and p_outcome not in ('reconfirmed','needs_clarification'))
    or (r.appointment_snapshot=intake_private.appointment_snapshot(a) and p_outcome='reconfirmed')
    or exists(select 1 from public.patient_intake_submissions newer where newer.patient_id=p.id and newer.clinic_id=p.clinic_id
      and (newer.received_at,newer.id)>(s.received_at,s.id)) then raise exception 'INTAKE_REVIEW_CONFLICT'; end if;
  select coalesce(max(version),0) into current_version from public.anamnesis_versions where patient_id=p.id;
  if current_version<>p_anamnesis_version then raise exception 'INTAKE_REVIEW_CONFLICT'; end if;
  select * into previous from public.patient_intake_reviews where submission_id=s.id order by version desc limit 1;
  if coalesce(previous.version,0)<>p_review_version then raise exception 'INTAKE_REVIEW_CONFLICT'; end if;
  if p_outcome in ('reviewed','reconfirmed') then
    if p_identity_confirmed is distinct from true or p_answers_reviewed is distinct from true then raise exception 'INTAKE_REVIEW_INVALID'; end if;
    if exists(select 1 from jsonb_object_keys(p_decisions) k where not (k=any(fields)))
      or exists(select 1 from jsonb_each(p_decisions) d where jsonb_typeof(d.value)<>'string' or d.value#>>'{}' not in ('keep','apply'))
      or coalesce(p_decisions->>'name','') not in ('keep','apply') or coalesce(p_decisions->>'birthDate','') not in ('keep','apply') then raise exception 'INTAKE_REVIEW_INVALID'; end if;
    foreach key_name in array fields[3:array_length(fields,1)] loop
      if nullif(trim(s.identification->>key_name),'') is not null and coalesce(p_decisions->>key_name,'') not in ('keep','apply') then raise exception 'INTAKE_REVIEW_INVALID'; end if;
      if nullif(trim(s.identification->>key_name),'') is null and p_decisions ? key_name then raise exception 'INTAKE_REVIEW_INVALID'; end if;
    end loop;
    if exists(select 1 from jsonb_array_elements(p_acknowledgments) x where jsonb_typeof(x)<>'string')
      or (select count(*) from jsonb_array_elements_text(p_acknowledgments))<>(select count(distinct x) from jsonb_array_elements_text(p_acknowledgments) x)
      or exists(select 1 from jsonb_array_elements_text(p_acknowledgments) x where not ((s.original_payload->'clinicalAnswers') ? x)) then raise exception 'INTAKE_REVIEW_INVALID'; end if;
    for item in select key,value from jsonb_each(s.original_payload->'clinicalAnswers') loop
      if jsonb_typeof(item.value)='object' and (item.value->>'value'='unknown' or
        (item.value->>'value'='yes' and nullif(trim(item.value->>'detail'),'') is null))
        and not (p_acknowledgments ? item.key) then raise exception 'INTAKE_ACK_REQUIRED'; end if;
    end loop;
    if p_decisions->>'mobilePhone'='apply' then
      raw_phone:=regexp_replace(trim(s.identification->>'mobilePhone'),'[^0-9+]','','g');
      normalized_phone:=case when left(raw_phone,1)='+' then raw_phone when left(raw_phone,2)='00' then '+'||substr(raw_phone,3) else '+591'||raw_phone end;
      if normalized_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INTAKE_PHONE_INVALID'; end if;
    end if;
    declared_name:=trim(s.given_names)||' '||trim(s.family_names);
    if exists(select 1 from jsonb_each_text(p_decisions) d where d.value='apply') then
      update public.patients set
        full_name=case when p_decisions->>'name'='apply' then declared_name else full_name end,
        normalized_name=case when p_decisions->>'name'='apply' then lower(trim(regexp_replace(regexp_replace(normalize(declared_name,NFD),U&'[\0300-\036F]','','g'),'[[:space:]]+',' ','g'))) else normalized_name end,
        given_names=case when p_decisions->>'name'='apply' then s.given_names else given_names end,
        family_names=case when p_decisions->>'name'='apply' then s.family_names else family_names end,
        birth_date=case when p_decisions->>'birthDate'='apply' then s.birth_date else birth_date end,
        identity_document=case when p_decisions->>'identityDocument'='apply' then trim(s.identification->>'identityDocument') else identity_document end,
        email=case when p_decisions->>'email'='apply' then trim(s.identification->>'email')::extensions.citext else email end,
        sex=case when p_decisions->>'sex'='apply' then s.identification->>'sex' else sex end,
        zone=case when p_decisions->>'residence'='apply' then trim(s.identification->>'residence') else zone end,
        address=case when p_decisions->>'address'='apply' then trim(s.identification->>'address') else address end,
        phone_e164=case when p_decisions->>'mobilePhone'='apply' then normalized_phone else phone_e164 end,
        phone_raw=case when p_decisions->>'mobilePhone'='apply' then s.identification->>'mobilePhone' else phone_raw end,
        landline_phone=case when p_decisions->>'landlinePhone'='apply' then trim(s.identification->>'landlinePhone') else landline_phone end,
        marital_status=case when p_decisions->>'maritalStatus'='apply' then trim(s.identification->>'maritalStatus') else marital_status end,
        occupation=case when p_decisions->>'occupation'='apply' then trim(s.identification->>'occupation') else occupation end
      where id=p.id and clinic_id=p.clinic_id returning * into p;
    end if;
  elsif p_decisions<>'{}'::jsonb or p_acknowledgments<>'[]'::jsonb or p_identity_confirmed or p_answers_reviewed then
    raise exception 'INTAKE_REVIEW_INVALID';
  end if;
  insert into public.patient_intake_reviews(id,clinic_id,patient_id,submission_id,previous_version,outcome,identity_confirmed,answers_reviewed,
    patient_updated_at,patient_revision,appointment_snapshot,resolutions,reviewed_by,intervention_reason)
  values(new_review,p.clinic_id,p.id,s.id,p_review_version,p_outcome,p_identity_confirmed,p_answers_reviewed,p.updated_at,p.intake_revision,
    intake_private.appointment_snapshot(a),jsonb_build_object('decisions',p_decisions,'acknowledgments',p_acknowledgments,'reason',p_reason),auth.uid(),
    case when auth.uid()<>a.dentist_id then trim(p_reason) else null end);
  result:=jsonb_build_object('reviewId',new_review,'submissionId',s.id,'outcome',p_outcome,'reviewVersion',p_review_version+1,'patientRevision',p.intake_revision);
  insert into intake_private.review_receipts values(a.clinic_id,auth.uid(),p_key,hash_value,new_review,result);
  return result;
exception when unique_violation then raise exception 'INTAKE_IDENTITY_CONFLICT' using detail='',hint='';
end $$;
revoke all on function public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text) to authenticated;
