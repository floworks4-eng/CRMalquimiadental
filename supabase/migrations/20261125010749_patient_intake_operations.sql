-- Task 4: local-development operations. No form seed, patient projection or clinical edit activation.
alter table public.appointments add column intake_revision bigint not null default 0;
create table intake_private.staff_receipts (
  actor_id uuid not null, operation_key uuid not null, payload jsonb not null,
  request_id uuid not null references public.patient_intake_requests(id),
  primary key(actor_id, operation_key)
);
create table intake_private.rate_buckets (
  bucket text not null, minute timestamptz not null, attempts integer not null,
  primary key(bucket,minute)
);
revoke all on all tables in schema intake_private from public,anon,authenticated,service_role;
alter table intake_private.staff_receipts enable row level security;
alter table intake_private.rate_buckets enable row level security;

-- Event time is after lock acquisition, not the start of a transaction that may have waited.
create function intake_private.stamp_event_time() returns trigger language plpgsql security definer set search_path='' as $$
declare event_time timestamptz:=clock_timestamp();
begin
  if tg_table_name='patient_intake_requests' then
    if not exists(select 1 from public.appointments where id=new.appointment_id and
      (starts_at at time zone 'America/La_Paz')::date=(event_time at time zone 'America/La_Paz')::date) then raise exception 'INTAKE_CONFLICT'; end if;
    new.created_at:=event_time; new.expires_at:=event_time+interval '30 minutes';
  else
    new.received_at:=event_time; new.replay_until:=event_time+interval '24 hours';
    new.age_reference_date:=(event_time at time zone 'America/La_Paz')::date;
    new.age_years:=extract(year from age(new.age_reference_date,new.birth_date));
    if new.age_years<18 and new.representative is null then raise exception 'REPRESENTATIVE_REQUIRED'; end if;
    if new.age_years>=18 and new.representative is not null and nullif(trim(new.representative->>'representationReason'),'') is null then raise exception 'INVALID_REPRESENTATIVE'; end if;
  end if;
  return new;
end $$;
create trigger zz_intake_stamp before insert on public.patient_intake_requests for each row execute function intake_private.stamp_event_time();
create trigger zz_intake_stamp before insert on public.patient_intake_submissions for each row execute function intake_private.stamp_event_time();

-- Replace only the anamnesis validation trigger, preserving the task-3 migration and legacy rows.
create function intake_private.validate_answers() returns trigger language plpgsql security definer set search_path='' as $$
declare s public.patient_intake_submissions; f public.patient_intake_form_versions; field record; answer jsonb; dependency jsonb; active boolean;
begin
  if tg_op='UPDATE' and (old.intake_submission_id is not null or new.intake_submission_id is not null) then raise exception 'IMMUTABLE_INTAKE_ANAMNESIS'; end if;
  if new.intake_submission_id is null then return new; end if;
  select * into s from public.patient_intake_submissions where id=new.intake_submission_id;
  if not found or s.anamnesis_id<>new.id then raise exception 'INVALID_ANAMNESIS_LINK'; end if;
  select * into f from public.patient_intake_form_versions where id=s.form_version_id;
  if exists(select 1 from jsonb_object_keys(new.declared_answers) k where not (f.definition->'clinicalFields') ? k) then raise exception 'UNKNOWN_CLINICAL_FIELD'; end if;
  for field in select key,value from jsonb_each(f.definition->'clinicalFields') loop
    answer:=nullif(new.declared_answers->field.key,'null'::jsonb); active:=true;
    if field.value ? 'when' then
      dependency:=new.declared_answers->(field.value->'when'->>'field');
      if jsonb_typeof(dependency)='object' then dependency:=dependency->'value'; end if;
      active:=coalesce((field.value->'when'->'values') @> jsonb_build_array(dependency),false);
    end if;
    if not active then
      if answer is not null then raise exception 'INVALID_CONDITIONAL_ANSWER'; end if;
      continue;
    end if;
    if answer is null then
      if field.value->>'type'='answer' or field.value->>'required'='true' then raise exception 'EXPLICIT_ANSWER_REQUIRED'; end if;
      continue;
    end if;
    if field.value->>'type'='answer' then
      if jsonb_typeof(answer)<>'object' or answer->>'value' is null or answer->>'value' not in ('yes','no','unknown','not_applicable')
        or (answer->>'value'='not_applicable' and coalesce(field.value->>'allowNotApplicable','false')<>'true')
        or exists(select 1 from jsonb_object_keys(answer) k where k not in ('value','detail'))
        or (answer->'detail' is not null and jsonb_typeof(answer->'detail') not in ('string','null'))
        or char_length(answer->>'detail')>1000 then raise exception 'EXPLICIT_ANSWER_REQUIRED'; end if;
    elsif field.value->>'type'='text' then
      if jsonb_typeof(answer)<>'string' or char_length(answer#>>'{}')>coalesce((field.value->>'maxLength')::integer,1000) then raise exception 'INVALID_ANSWER_TYPE'; end if;
    elsif field.value->>'type'='enum' then
      if jsonb_typeof(answer)<>'string' or not coalesce((field.value->'choices') @> jsonb_build_array(answer),false) then raise exception 'INVALID_ANSWER_TYPE'; end if;
    elsif field.value->>'type'='integer' then
      if jsonb_typeof(answer)<>'number' or (answer#>>'{}')::numeric<>trunc((answer#>>'{}')::numeric)
        or (answer#>>'{}')::numeric<coalesce((field.value->>'min')::numeric,0)
        or (answer#>>'{}')::numeric>coalesce((field.value->>'max')::numeric,1000) then raise exception 'INVALID_ANSWER_TYPE'; end if;
    else raise exception 'INVALID_FORM_DEFINITION'; end if;
  end loop;
  return new;
end $$;
drop trigger anamnesis_intake_validate on public.anamnesis_versions;
create trigger anamnesis_intake_validate before insert or update on public.anamnesis_versions
  for each row execute function intake_private.validate_answers();

create function intake_private.agenda_changed() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if intake_private.appointment_snapshot(new) is distinct from intake_private.appointment_snapshot(old)
    or (new.status::text in ('cancelled','no_show','in_progress','completed') and new.status is distinct from old.status) then
    new.intake_revision := old.intake_revision + 1;
    update public.patient_intake_requests set status='revoked',revoked_at=now(),reason='agenda_context_changed'
      where appointment_id=old.id and status='pending';
  else new.intake_revision := old.intake_revision; end if;
  return new;
end $$;
create trigger zz_intake_agenda_changed before update on public.appointments
  for each row execute function intake_private.agenda_changed();

create function public.intake_manage(p_action text,p_appointment uuid,p_form uuid,p_request uuid,p_key uuid,
  p_expected_revision bigint,p_expected_request_revision bigint,p_reason text,p_supersedes uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.appointments; r public.patient_intake_requests; f public.patient_intake_form_versions;
  saved intake_private.staff_receipts; uid uuid:=auth.uid(); body jsonb; created boolean:=false; token_text text;
begin
  select * into a from public.appointments where id=p_appointment;
  if not found or uid is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  -- Membership locks make deactivation serialize with the operation, rather than trusting a cached JWT role.
  perform 1 from public.clinic_members where clinic_id=a.clinic_id and user_id=uid and active
    and (role='clinic_admin' or (role='dentist' and user_id=a.dentist_id)) for share;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  perform 1 from public.patients where id=a.patient_id for update;
  select * into a from public.appointments where id=p_appointment for update;
  if not exists(select 1 from public.clinic_members where clinic_id=a.clinic_id and user_id=uid and active
    and (role='clinic_admin' or (role='dentist' and user_id=a.dentist_id))) then raise exception 'INTAKE_FORBIDDEN'; end if;
  body:=jsonb_build_object('action',p_action,'appointment',p_appointment,'form',p_form,'request',p_request,
    'expected',p_expected_revision,'requestRevision',p_expected_request_revision,'reason',p_reason,'supersedes',p_supersedes);
  select * into saved from intake_private.staff_receipts where actor_id=uid and operation_key=p_key;
  if found then
    if saved.payload<>body then raise exception 'INTAKE_CONFLICT'; end if;
    select * into r from public.patient_intake_requests where id=saved.request_id;
  else
    if p_key is null or p_expected_revision is distinct from a.intake_revision then raise exception 'INTAKE_CONFLICT'; end if;
    if p_action not in ('prepare','regenerate','revoke') then raise exception 'INTAKE_INVALID'; end if;
    if p_supersedes is not null and (p_action<>'prepare' or nullif(trim(p_reason),'') is null) then raise exception 'INTAKE_INVALID'; end if;
    if p_action <> 'prepare' then
      select * into r from public.patient_intake_requests where id=p_request and appointment_id=a.id for update;
      if not found or r.revision is distinct from p_expected_request_revision then raise exception 'INTAKE_CONFLICT'; end if;
      if r.status='consumed' or nullif(trim(p_reason),'') is null then raise exception 'INTAKE_CONFLICT'; end if;
      if r.status='pending' then
        update public.patient_intake_requests set status='revoked',revoked_at=now(),reason=p_reason where id=r.id returning * into r;
      end if;
    end if;
    if p_action <> 'revoke' then
      perform 1 from public.clinic_members where clinic_id=a.clinic_id and user_id=a.dentist_id and active and role in ('dentist','clinic_admin') for share;
      if not found then raise exception 'INTAKE_CONFLICT'; end if;
      if a.status::text not in ('scheduled','confirmed','checked_in') or
        (a.starts_at at time zone 'America/La_Paz')::date<>(now() at time zone 'America/La_Paz')::date then raise exception 'INTAKE_CONFLICT'; end if;
      select * into f from public.patient_intake_form_versions where id=p_form and clinic_id=a.clinic_id;
      if not found or not coalesce(f.publication_ready or f.definition->>'fixtureOnly'='true',false) then raise exception 'INTAKE_FORM_NOT_READY'; end if;
      if exists(select 1 from public.patient_intake_requests where appointment_id=a.id and status='pending') then raise exception 'INTAKE_CONFLICT'; end if;
      if p_action='prepare' and exists(select 1 from public.patient_intake_requests where appointment_id=a.id and status='consumed') and p_supersedes is null then raise exception 'INTAKE_CONFLICT'; end if;
      if p_supersedes is not null and not exists(select 1 from public.patient_intake_submissions s
        join public.patient_intake_requests q on q.id=s.request_id where s.id=p_supersedes and q.appointment_id=a.id
          and s.patient_id=a.patient_id and s.clinic_id=a.clinic_id
          and not exists(select 1 from public.patient_intake_requests child join public.patient_intake_submissions cs on cs.request_id=child.id where child.supersedes_submission_id=s.id)) then raise exception 'INTAKE_CONFLICT'; end if;
      token_text:=rtrim(translate(encode(extensions.gen_random_bytes(32),'base64'),'+/','-_'),'=');
      insert into public.patient_intake_requests(clinic_id,patient_id,appointment_id,dentist_id,form_version_id,
        token_hash,appointment_snapshot,patient_updated_at,created_by,replaces_request_id,reason,base_anamnesis_version,supersedes_submission_id)
      values(a.clinic_id,a.patient_id,a.id,a.dentist_id,f.id,sha256(convert_to(token_text,'UTF8')),'{}',now(),uid,
        case when p_action='regenerate' then r.id end,p_reason,
        (select max(version) from public.anamnesis_versions where patient_id=a.patient_id),
        coalesce(p_supersedes,case when p_action='regenerate' then r.supersedes_submission_id end)) returning * into r;
      created:=true;
    end if;
    insert into intake_private.staff_receipts values(uid,p_key,body,r.id);
  end if;
  return jsonb_build_object('requestId',r.id,'requestRevision',r.revision,'appointmentRevision',a.intake_revision,
    'state',case when r.status='pending' and clock_timestamp()>=r.expires_at then 'expired' else r.status end,
    'expiresAt',r.expires_at,'created',created) || case when created then jsonb_build_object('credential',token_text) else '{}'::jsonb end;
end $$;

create function public.intake_wait(p_appointment uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.appointments; r public.patient_intake_requests; member_role text;
begin
  select * into a from public.appointments where id=p_appointment;
  if not found then raise exception 'INTAKE_FORBIDDEN'; end if;
  select role::text into member_role from public.clinic_members where clinic_id=a.clinic_id and user_id=auth.uid() and active;
  if member_role is null or (member_role='dentist' and a.dentist_id<>auth.uid()) then raise exception 'INTAKE_FORBIDDEN'; end if;
  select q.* into r from public.patient_intake_requests q where appointment_id=a.id
    and not exists(select 1 from public.patient_intake_requests child where child.replaces_request_id=q.id)
    order by created_at desc,id desc limit 1;
  if member_role='reception' then
    return jsonb_build_object('formStatus',case when exists(select 1 from public.patient_intake_submissions s join public.patient_intake_requests q on q.id=s.request_id where q.appointment_id=a.id) then 'received' else 'pending' end);
  end if;
  return jsonb_build_object('appointmentRevision',a.intake_revision,'requestId',r.id,'requestRevision',r.revision,
    'state',case when r.status='pending' and clock_timestamp()>=r.expires_at then 'expired' else r.status end,
    'expiresAt',r.expires_at,'serverNow',clock_timestamp(),
    'submissionId',(select id from public.patient_intake_submissions where request_id=r.id));
end $$;

-- One shared counter transaction, separate from receipt transaction so invalid submissions also count.
create function public.intake_rate(p_token_hash bytea,p_ip_hash bytea,p_token_limit integer,p_ip_limit integer,p_scope text default 'submit')
returns boolean language plpgsql security definer set search_path='' as $$
declare bucket_time timestamptz:=date_trunc('minute',clock_timestamp()); ip_count integer; token_count integer;
begin
  if p_scope not in ('submit','context') or octet_length(p_token_hash)<>32 or octet_length(p_ip_hash)<>32 or p_token_limit not between 1 and 1000 or p_ip_limit not between 1 and 10000 then raise exception 'INTAKE_INVALID'; end if;
  insert into intake_private.rate_buckets values(p_scope||':ip:'||encode(p_ip_hash,'hex'),bucket_time,1)
    on conflict(bucket,minute) do update set attempts=least(100000,rate_buckets.attempts+1) returning attempts into ip_count;
  if ip_count>p_ip_limit then return false; end if;
  insert into intake_private.rate_buckets values(p_scope||':token:'||encode(p_token_hash,'hex'),bucket_time,1)
    on conflict(bucket,minute) do update set attempts=least(100000,rate_buckets.attempts+1) returning attempts into token_count;
  return ip_count<=p_ip_limit and token_count<=p_token_limit;
end $$;

-- Service-only lookup. A consumed token needs the matching key AND canonical JSONB content;
-- the context endpoint supplies NULL and therefore never reopens a consumed form.
create function public.intake_contract(p_token_hash bytea,p_payload jsonb,p_allow_fixture boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.patient_intake_requests; f public.patient_intake_form_versions; s public.patient_intake_submissions; a public.appointments;
begin
  select * into r from public.patient_intake_requests where token_hash=p_token_hash;
  if not found then return null; end if;
  select * into f from public.patient_intake_form_versions where id=r.form_version_id;
  if not coalesce(f.publication_ready or (p_allow_fixture and f.definition->>'fixtureOnly'='true'),false) then return null; end if;
  if r.status='consumed' then
    select * into s from public.patient_intake_submissions where request_id=r.id;
    if p_payload is null or not intake_private.before_deadline(s.replay_until,clock_timestamp()) or p_payload->>'submissionKey' is distinct from s.submission_key::text
      or sha256(convert_to(p_payload::text,'UTF8'))<>s.payload_hash then return null; end if;
  elsif r.status='pending' and intake_private.before_deadline(r.expires_at,clock_timestamp()) then
    select * into a from public.appointments where id=r.appointment_id;
    if a.status::text not in ('scheduled','confirmed','checked_in') or intake_private.appointment_snapshot(a)<>r.appointment_snapshot
      or not exists(select 1 from public.patients where id=r.patient_id and status<>'inactive' and archived_at is null)
      or not exists(select 1 from public.clinic_members where clinic_id=r.clinic_id and user_id=a.dentist_id and active and role in ('dentist','clinic_admin')) then return null; end if;
  else return null; end if;
  return jsonb_build_object('formVersion',f.version,'clinicalFields',f.definition->'clinicalFields',
    'acceptanceVersion',f.acceptance_version,'acceptanceText',f.acceptance_text);
end $$;

create function intake_private.before_deadline(deadline timestamptz,server_time timestamptz) returns boolean
language sql immutable strict set search_path='' as $$ select server_time < deadline $$;

create function public.intake_receive(p_token_hash bytea,p_payload jsonb,p_allow_fixture boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.patient_intake_requests; a public.appointments; s public.patient_intake_submissions;
  f public.patient_intake_form_versions; identity_data jsonb:=p_payload->'identification'; acc jsonb:=p_payload->'acceptance';
  sid uuid:=gen_random_uuid(); aid uuid:=gen_random_uuid(); avid uuid:=gen_random_uuid(); birth date; representative jsonb; signer jsonb;
begin
  select * into r from public.patient_intake_requests where token_hash=p_token_hash;
  if not found then raise exception 'INTAKE_UNAVAILABLE'; end if;
  perform 1 from public.patients where id=r.patient_id for update;
  select * into a from public.appointments where id=r.appointment_id for update;
  select * into r from public.patient_intake_requests where id=r.id for update;
  if r.status='pending' then
    perform 1 from public.clinic_members where clinic_id=r.clinic_id and user_id=a.dentist_id and active and role in ('dentist','clinic_admin') for share;
    if not found then raise exception 'INTAKE_UNAVAILABLE'; end if;
  end if;
  if public.intake_contract(p_token_hash,p_payload,p_allow_fixture) is null then raise exception 'INTAKE_UNAVAILABLE'; end if;
  if r.status='consumed' then
    select * into s from public.patient_intake_submissions where request_id=r.id;
    return jsonb_build_object('status','accepted','receipt',s.receipt_id);
  end if;
  select * into f from public.patient_intake_form_versions where id=r.form_version_id;
  if p_payload->>'formVersion' is distinct from f.version or acc->>'acceptanceVersion' is distinct from f.acceptance_version
    or acc->>'accepted' is distinct from 'true' or acc->>'mechanism' is distinct from 'explicit_button_v1' then raise exception 'INTAKE_INVALID'; end if;
  birth:=(identity_data->>'birthDate')::date;
  representative:=nullif(identity_data->'representative','null'::jsonb);
  if representative is not null then representative:=representative||jsonb_build_object('givenNames',btrim(representative->>'givenNames'),'familyNames',btrim(representative->>'familyNames')); end if;
  signer:=acc->'signer';
  signer:=signer||jsonb_build_object('givenNames',btrim(signer->>'givenNames'),'familyNames',btrim(signer->>'familyNames'));
  insert into public.patient_intake_submissions(id,clinic_id,patient_id,request_id,form_version_id,anamnesis_id,acceptance_id,
    submission_key,payload_hash,original_payload,given_names,family_names,birth_date,identification,representative,age_years,age_reference_date)
  values(sid,r.clinic_id,r.patient_id,r.id,r.form_version_id,avid,aid,(p_payload->>'submissionKey')::uuid,
    sha256(convert_to(p_payload::text,'UTF8')),p_payload,btrim(identity_data->>'givenNames'),btrim(identity_data->>'familyNames'),
    birth,identity_data,representative,extract(year from age((now() at time zone 'America/La_Paz')::date,birth)),(now() at time zone 'America/La_Paz')::date)
    returning * into s;
  insert into public.anamnesis_versions(id,clinic_id,patient_id,source,intake_submission_id,declared_answers,submitted_by)
    values(avid,r.clinic_id,r.patient_id,'patient_intake',sid,p_payload->'clinicalAnswers',null);
  insert into public.patient_intake_acceptances(id,submission_id,patient_id,clinic_id,form_version_id,acceptance_version,
    accepted,accepted_text,accepted_text_hash,mechanism,signer_role,signer,accepted_payload_hash,accepted_at)
    values(aid,sid,r.patient_id,r.clinic_id,r.form_version_id,f.acceptance_version,true,f.acceptance_text,f.acceptance_hash,
      'explicit_button_v1',acc->>'signerRole',signer,s.payload_hash,s.received_at);
  update public.patient_intake_requests set status='consumed',consumed_at=s.received_at where id=r.id;
  set constraints all immediate;
  return jsonb_build_object('status','accepted','receipt',s.receipt_id);
exception when others then
  if sqlerrm in ('INTAKE_UNAVAILABLE','FORM_UNAVAILABLE') then raise exception 'INTAKE_UNAVAILABLE' using detail='',hint=''; end if;
  if sqlerrm in ('INTAKE_INVALID','REPRESENTATIVE_REQUIRED','INVALID_REPRESENTATIVE','INVALID_DECLARED_AGE',
    'EXPLICIT_ANSWER_REQUIRED','INVALID_CONDITIONAL_ANSWER','INVALID_ANSWER_TYPE','UNKNOWN_CLINICAL_FIELD') then
    raise exception 'INTAKE_INVALID' using detail='',hint='';
  end if;
  raise exception 'INTAKE_STORAGE_FAILURE' using detail='',hint='';
end $$;

revoke all on function intake_private.agenda_changed() from public,anon,authenticated;
revoke all on function intake_private.stamp_event_time() from public,anon,authenticated;
revoke all on function intake_private.validate_answers() from public,anon,authenticated;
revoke all on function intake_private.before_deadline(timestamptz,timestamptz) from public,anon,authenticated;
revoke all on function public.intake_manage(text,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid),public.intake_wait(uuid),
  public.intake_rate(bytea,bytea,integer,integer,text),public.intake_contract(bytea,jsonb,boolean),public.intake_receive(bytea,jsonb,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.intake_manage(text,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid),public.intake_wait(uuid) to authenticated;
grant execute on function public.intake_rate(bytea,bytea,integer,integer,text),public.intake_contract(bytea,jsonb,boolean),public.intake_receive(bytea,jsonb,boolean) to service_role;
