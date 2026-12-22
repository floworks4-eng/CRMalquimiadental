-- Task 3 only: additive storage and invariants. No public intake RPC, live form or clinical workflow changes.
create schema if not exists intake_private;
revoke all on schema intake_private from public, anon, authenticated;
grant usage on schema intake_private to service_role;

alter type public.anamnesis_source add value if not exists 'patient_intake';

-- No backfill/splitting of historical names, no changes to contact uniqueness or existing grants.
alter table public.patients
  add column intake_revision bigint not null default 0 check (intake_revision >= 0),
  add column given_names text check (char_length(given_names) between 1 and 80),
  add column family_names text check (char_length(family_names) between 1 and 80),
  add column identity_document text check (char_length(identity_document) between 1 and 40),
  add column marital_status text check (char_length(marital_status) <= 80),
  add column occupation text check (char_length(occupation) <= 120),
  add column landline_phone text check (char_length(landline_phone) <= 32);
create unique index patients_id_clinic_intake_key on public.patients(id, clinic_id);

create table public.patient_intake_form_versions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  version text not null check (char_length(version) between 1 and 100),
  definition jsonb not null check (jsonb_typeof(definition) = 'object' and octet_length(definition::text) <= 64000),
  acceptance_version text not null check (char_length(acceptance_version) between 1 and 100),
  acceptance_text text not null check (char_length(trim(acceptance_text)) between 1 and 16000),
  acceptance_hash bytea not null check (octet_length(acceptance_hash) = 32),
  publication_ready boolean not null default false,
  clinical_validated_by uuid references public.profiles(id),
  legal_validation_reference text,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique(clinic_id, version), unique(id, clinic_id),
  check (not publication_ready or (clinical_validated_by is not null and nullif(trim(legal_validation_reference), '') is not null))
);

create table public.patient_intake_requests (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  patient_id uuid not null,
  appointment_id uuid not null references public.appointments(id),
  dentist_id uuid not null references public.profiles(id),
  form_version_id uuid not null,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  status text not null default 'pending' check (status in ('pending', 'consumed', 'revoked')),
  revision bigint not null default 1 check (revision > 0),
  appointment_snapshot jsonb not null check (jsonb_typeof(appointment_snapshot) = 'object'),
  patient_updated_at timestamptz not null,
  patient_revision bigint not null default 0 check (patient_revision >= 0),
  base_anamnesis_version integer,
  replaces_request_id uuid unique references public.patient_intake_requests(id),
  supersedes_submission_id uuid,
  reason text,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  consumed_at timestamptz, revoked_at timestamptz,
  unique(id, patient_id, clinic_id),
  foreign key(patient_id, clinic_id) references public.patients(id, clinic_id),
  foreign key(form_version_id, clinic_id) references public.patient_intake_form_versions(id, clinic_id),
  check (expires_at = created_at + interval '30 minutes'),
  check ((status = 'pending' and consumed_at is null and revoked_at is null)
      or (status = 'consumed' and consumed_at is not null and revoked_at is null)
      or (status = 'revoked' and consumed_at is null and revoked_at is not null and nullif(trim(reason), '') is not null))
);
-- Expired pending rows must be explicitly revoked before replacement; no volatile clock in an index.
create unique index patient_intake_one_pending on public.patient_intake_requests(appointment_id) where status = 'pending';
create index patient_intake_requests_patient on public.patient_intake_requests(patient_id, created_at desc);

alter table public.anamnesis_versions
  add column intake_submission_id uuid unique,
  add column declared_answers jsonb,
  add constraint anamnesis_intake_provenance check (
    (intake_submission_id is null and declared_answers is null and source::text <> 'patient_intake')
    or (intake_submission_id is not null and declared_answers is not null and jsonb_typeof(declared_answers) = 'object'
      and octet_length(declared_answers::text) <= 64000 and source::text = 'patient_intake' and submitted_by is null)
  );
create unique index anamnesis_intake_reference on public.anamnesis_versions(id, patient_id, clinic_id);

create table public.patient_intake_submissions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  patient_id uuid not null,
  request_id uuid not null unique,
  form_version_id uuid not null,
  anamnesis_id uuid not null unique,
  acceptance_id uuid not null unique,
  submission_key uuid not null,
  payload_hash bytea not null check (octet_length(payload_hash) = 32),
  original_payload jsonb not null check (jsonb_typeof(original_payload) = 'object' and octet_length(original_payload::text) <= 65536),
  given_names text not null check (char_length(trim(given_names)) between 1 and 80),
  family_names text not null check (char_length(trim(family_names)) between 1 and 80),
  birth_date date not null,
  identification jsonb not null check (jsonb_typeof(identification) = 'object'),
  representative jsonb,
  age_years integer not null check (age_years >= 0),
  age_reference_date date not null,
  age_timezone text not null default 'America/La_Paz' check (age_timezone = 'America/La_Paz'),
  received_at timestamptz not null default now(),
  replay_until timestamptz not null default (now() + interval '24 hours'),
  receipt_id uuid not null unique default gen_random_uuid(),
  unique(id, patient_id, clinic_id), unique(request_id, submission_key),
  foreign key(request_id, patient_id, clinic_id) references public.patient_intake_requests(id, patient_id, clinic_id),
  foreign key(form_version_id, clinic_id) references public.patient_intake_form_versions(id, clinic_id),
  foreign key(anamnesis_id, patient_id, clinic_id) references public.anamnesis_versions(id, patient_id, clinic_id) deferrable initially deferred,
  check (char_length(given_names || ' ' || family_names) <= 120),
  check (replay_until = received_at + interval '24 hours')
);
alter table public.anamnesis_versions add constraint anamnesis_intake_submission_fk
  foreign key(intake_submission_id, patient_id, clinic_id) references public.patient_intake_submissions(id, patient_id, clinic_id) deferrable initially deferred;
alter table public.patient_intake_requests add constraint intake_supersedes_fk
  foreign key(supersedes_submission_id, patient_id, clinic_id) references public.patient_intake_submissions(id, patient_id, clinic_id);

create table public.patient_intake_acceptances (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique,
  patient_id uuid not null,
  clinic_id uuid not null,
  form_version_id uuid not null,
  acceptance_version text not null,
  accepted boolean not null check (accepted),
  accepted_text text not null,
  accepted_text_hash bytea not null check (octet_length(accepted_text_hash) = 32),
  mechanism text not null check (mechanism = 'explicit_button_v1'),
  signer_role text not null check (signer_role in ('patient', 'representative')),
  signer jsonb not null check (jsonb_typeof(signer) = 'object'),
  accepted_payload_hash bytea not null check (octet_length(accepted_payload_hash) = 32),
  accepted_at timestamptz not null default now(),
  unique(id, submission_id),
  foreign key(submission_id, patient_id, clinic_id) references public.patient_intake_submissions(id, patient_id, clinic_id) deferrable initially deferred,
  foreign key(form_version_id, clinic_id) references public.patient_intake_form_versions(id, clinic_id)
);
alter table public.patient_intake_submissions add constraint intake_acceptance_required
  foreign key(acceptance_id, id) references public.patient_intake_acceptances(id, submission_id) deferrable initially deferred;

create table public.patient_intake_reviews (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  patient_id uuid not null,
  submission_id uuid not null,
  version integer not null,
  previous_version integer not null default 0 check (previous_version >= 0),
  outcome text not null check (outcome in ('needs_clarification', 'reviewed', 'reconfirmed')),
  identity_confirmed boolean not null default false,
  answers_reviewed boolean not null default false,
  patient_updated_at timestamptz not null,
  patient_revision bigint not null default 0 check (patient_revision >= 0),
  appointment_snapshot jsonb not null check (jsonb_typeof(appointment_snapshot) = 'object'),
  resolutions jsonb not null default '{}' check (jsonb_typeof(resolutions) = 'object' and octet_length(resolutions::text) <= 32000),
  reviewed_by uuid not null references public.profiles(id),
  intervention_reason text,
  created_at timestamptz not null default now(),
  unique(submission_id, version),
  foreign key(submission_id, patient_id, clinic_id) references public.patient_intake_submissions(id, patient_id, clinic_id),
  check (outcome = 'needs_clarification' or (identity_confirmed and answers_reviewed))
);
create index patient_intake_reviews_latest on public.patient_intake_reviews(submission_id, version desc);

-- Foundation for D08 only. No edit/resolve/close RPC and no change to legacy session policies here.
create table public.clinical_edit_guards (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  patient_id uuid not null,
  session_id uuid not null,
  editor_id uuid not null,
  actor_id uuid not null references public.profiles(id),
  generation bigint not null default 1 check (generation > 0),
  state text not null default 'editing' check (state in ('editing', 'saving', 'uncertain', 'resolved')),
  operation_key uuid,
  base_revision bigint not null check (base_revision > 0),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id),
  resolution text check (resolution in ('saved', 'abandoned')),
  resolution_reason text,
  abandonment_acknowledged boolean not null default false,
  intervention_reason text,
  unique(session_id, editor_id),
  foreign key(session_id, patient_id) references public.clinical_sessions(id, patient_id),
  foreign key(patient_id, clinic_id) references public.patients(id, clinic_id),
  check ((state = 'resolved' and resolved_at is not null and resolved_by is not null and resolution is not null
    and (resolution <> 'abandoned' or (abandonment_acknowledged and nullif(trim(resolution_reason), '') is not null)))
    or (state <> 'resolved' and resolved_at is null and resolved_by is null and resolution is null)),
  check (state not in ('saving', 'uncertain') or operation_key is not null),
  check (resolution is distinct from 'saved' or operation_key is not null)
);
create index clinical_edit_guards_unresolved on public.clinical_edit_guards(session_id) where state <> 'resolved';

-- Serialize all future/legacy anamnesis inserts without rewriting or renumbering historical rows.
create or replace function public.anamnesis_next_version() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.patients where id = new.patient_id for update;
  if not found then raise exception 'PATIENT_NOT_FOUND'; end if;
  select coalesce(max(version), 0) + 1 into new.version from public.anamnesis_versions where patient_id = new.patient_id;
  return new;
end $$;
revoke all on function public.anamnesis_next_version() from public, anon, authenticated;

create function intake_private.immutable_record() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'IMMUTABLE_INTAKE_RECORD'; end $$;

create function intake_private.bump_patient_revision() returns trigger
language plpgsql set search_path = '' as $$
begin new.intake_revision := old.intake_revision + 1; return new; end $$;
create trigger patients_intake_revision before update on public.patients
  for each row execute function intake_private.bump_patient_revision();

create function intake_private.appointment_snapshot(p public.appointments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('patientId',(p).patient_id,'dentistId',(p).dentist_id,
    'startsAt',to_char((p).starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'endsAt',to_char((p).ends_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'cabinetId',(p).cabinet_id)
$$;

-- Deliberately no public EXECUTE: these are constraint triggers, not application operations.
create function intake_private.validate_record() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a public.appointments; r public.patient_intake_requests; s public.patient_intake_submissions;
  f public.patient_intake_form_versions; g public.clinical_sessions;
  answers jsonb; field record; answer jsonb; age integer; responsible uuid; previous integer;
begin
  if tg_table_name = 'patient_intake_form_versions' then
    if new.acceptance_hash <> sha256(convert_to(new.acceptance_text, 'UTF8')) then raise exception 'ACCEPTANCE_HASH_MISMATCH'; end if;
    if jsonb_typeof(new.definition->'clinicalFields') is distinct from 'object' then raise exception 'INVALID_FORM_DEFINITION'; end if;
  elsif tg_table_name = 'patient_intake_requests' then
    if tg_op = 'UPDATE' then
      if old.status <> 'pending' or new.status not in ('consumed', 'revoked')
        or (to_jsonb(new)-array['status','revision','consumed_at','revoked_at','reason'])
           is distinct from (to_jsonb(old)-array['status','revision','consumed_at','revoked_at','reason']) then
        raise exception 'INVALID_REQUEST_TRANSITION';
      end if;
      new.revision := old.revision + 1;
      return new;
    end if;
    new.created_at := now();
    new.expires_at := new.created_at + interval '30 minutes';
    perform 1 from public.patients where id = new.patient_id for update;
    select * into a from public.appointments where id = new.appointment_id for update;
    if not found or (a.clinic_id, a.patient_id, a.dentist_id) is distinct from (new.clinic_id, new.patient_id, new.dentist_id)
      or a.status::text not in ('scheduled','confirmed','checked_in')
      or (a.starts_at at time zone 'America/La_Paz')::date <> (now() at time zone 'America/La_Paz')::date
      then raise exception 'INVALID_INTAKE_APPOINTMENT'; end if;
    if not exists(select 1 from public.patients where id = new.patient_id and status <> 'inactive' and archived_at is null) then raise exception 'INACTIVE_PATIENT'; end if;
    if not exists(select 1 from public.clinic_members where clinic_id = new.clinic_id and user_id = new.created_by and active
      and (role = 'clinic_admin' or (role = 'dentist' and user_id = a.dentist_id))) then raise exception 'FORBIDDEN_INTAKE_AUTHOR'; end if;
    if new.status <> 'pending' then raise exception 'INVALID_REQUEST_TRANSITION'; end if;
    new.appointment_snapshot := intake_private.appointment_snapshot(a);
    select updated_at, intake_revision into new.patient_updated_at, new.patient_revision from public.patients where id = new.patient_id;
    if new.replaces_request_id is not null and not exists(select 1 from public.patient_intake_requests p
      where p.id = new.replaces_request_id and p.patient_id = new.patient_id and p.clinic_id = new.clinic_id
        and p.appointment_id = new.appointment_id and p.status = 'revoked') then raise exception 'INVALID_REPLACEMENT'; end if;
    if (new.replaces_request_id is not null or new.supersedes_submission_id is not null) and nullif(trim(new.reason),'') is null then raise exception 'REASON_REQUIRED'; end if;
  elsif tg_table_name = 'patient_intake_submissions' then
    -- Lock the patient before FK KEY SHARE locks: different appointments of one patient
    -- must not deadlock while upgrading those locks in anamnesis_next_version.
    select * into r from public.patient_intake_requests where id = new.request_id;
    if not found then raise exception 'FORM_UNAVAILABLE'; end if;
    perform 1 from public.patients where id = r.patient_id for update;
    select * into a from public.appointments where id = r.appointment_id for update;
    select * into r from public.patient_intake_requests where id = new.request_id for update;
    if r.status <> 'pending' or clock_timestamp() >= r.expires_at or r.form_version_id <> new.form_version_id then raise exception 'FORM_UNAVAILABLE'; end if;
    if (a.clinic_id,a.patient_id,a.dentist_id) is distinct from (r.clinic_id,r.patient_id,r.dentist_id)
      or a.status::text not in ('scheduled','confirmed','checked_in')
      or r.appointment_snapshot <> intake_private.appointment_snapshot(a) then raise exception 'FORM_UNAVAILABLE'; end if;
    new.received_at := now();
    new.replay_until := new.received_at + interval '24 hours';
    age := extract(year from age((new.received_at at time zone 'America/La_Paz')::date, new.birth_date));
    if new.birth_date > (new.received_at at time zone 'America/La_Paz')::date or new.age_years <> age
      or new.age_reference_date <> (new.received_at at time zone 'America/La_Paz')::date then raise exception 'INVALID_DECLARED_AGE'; end if;
    if new.representative is not null then
      if jsonb_typeof(new.representative) <> 'object' or coalesce(length(trim(new.representative->>'givenNames')),0) not between 1 and 80
        or coalesce(length(trim(new.representative->>'familyNames')),0) not between 1 and 80
        or coalesce(length(trim(new.representative->>'relationship')),0) not between 1 and 80
        or (age >= 18 and nullif(trim(new.representative->>'representationReason'),'') is null) then raise exception 'INVALID_REPRESENTATIVE'; end if;
    elsif age < 18 then raise exception 'REPRESENTATIVE_REQUIRED'; end if;
    if new.payload_hash <> sha256(convert_to(new.original_payload::text, 'UTF8')) then raise exception 'PAYLOAD_HASH_MISMATCH'; end if;
  elsif tg_table_name = 'patient_intake_acceptances' then
    select * into s from public.patient_intake_submissions where id = new.submission_id;
    select * into f from public.patient_intake_form_versions where id = s.form_version_id;
    if not found or new.form_version_id <> s.form_version_id or new.acceptance_version <> f.acceptance_version
      or new.accepted_text <> f.acceptance_text or new.accepted_text_hash <> f.acceptance_hash
      or new.accepted_payload_hash <> s.payload_hash or new.accepted_at <> s.received_at then raise exception 'ACCEPTANCE_MISMATCH'; end if;
    if (new.signer_role = 'representative') <> (s.representative is not null)
      or (new.signer->>'givenNames',new.signer->>'familyNames') is distinct from
        (case when s.representative is null then s.given_names else s.representative->>'givenNames' end,
         case when s.representative is null then s.family_names else s.representative->>'familyNames' end) then raise exception 'INVALID_SIGNER'; end if;
  elsif tg_table_name = 'anamnesis_versions' then
    if tg_op = 'UPDATE' and (old.intake_submission_id is not null or new.intake_submission_id is not null) then raise exception 'IMMUTABLE_INTAKE_ANAMNESIS'; end if;
    if new.intake_submission_id is null then return new; end if;
    select * into s from public.patient_intake_submissions where id = new.intake_submission_id;
    if not found or s.anamnesis_id <> new.id then raise exception 'INVALID_ANAMNESIS_LINK'; end if;
    select * into f from public.patient_intake_form_versions where id = s.form_version_id;
    answers := new.declared_answers;
    for field in select key, value from jsonb_each(f.definition->'clinicalFields') loop
      answer := answers->field.key;
      if field.value->>'type' = 'answer' then
        if answer is null or jsonb_typeof(answer) <> 'object' or answer->>'value' is null
          or answer->>'value' not in ('yes','no','unknown','not_applicable')
          or (answer->>'value' = 'not_applicable' and coalesce((field.value->>'allowNotApplicable')::boolean,false) = false)
          or (answer->'detail' is not null and jsonb_typeof(answer->'detail') not in ('string','null'))
          or char_length(answer->>'detail') > 1000 then raise exception 'EXPLICIT_ANSWER_REQUIRED'; end if;
      end if;
    end loop;
    if exists(select 1 from jsonb_object_keys(answers) k where not (f.definition->'clinicalFields') ? k) then raise exception 'UNKNOWN_CLINICAL_FIELD'; end if;
  elsif tg_table_name = 'patient_intake_reviews' then
    perform 1 from public.patients where id = new.patient_id and updated_at = new.patient_updated_at and intake_revision = new.patient_revision for update;
    if not found then raise exception 'PATIENT_REVISION_CONFLICT'; end if;
    select * into s from public.patient_intake_submissions where id = new.submission_id for update;
    select a1.* into a from public.appointments a1 join public.patient_intake_requests r1 on r1.appointment_id = a1.id where r1.id = s.request_id;
    if a.patient_id <> new.patient_id then raise exception 'APPOINTMENT_PATIENT_CHANGED'; end if;
    if not exists(select 1 from public.clinic_members where clinic_id = new.clinic_id and user_id = new.reviewed_by and active
      and (role = 'clinic_admin' or (role = 'dentist' and user_id = a.dentist_id and a.patient_id = new.patient_id))) then raise exception 'FORBIDDEN_REVIEWER'; end if;
    if new.reviewed_by <> a.dentist_id and nullif(trim(new.intervention_reason),'') is null then raise exception 'ADMIN_REASON_REQUIRED'; end if;
    if auth.uid() is not null and auth.uid() <> new.reviewed_by then raise exception 'INVALID_REVIEW_AUTHOR'; end if;
    select coalesce(max(version),0) into previous from public.patient_intake_reviews where submission_id = new.submission_id;
    if new.previous_version <> previous then raise exception 'REVIEW_REVISION_CONFLICT'; end if;
    if new.outcome = 'reconfirmed' and not exists(select 1 from public.patient_intake_reviews where submission_id = new.submission_id
      and version = previous and outcome in ('reviewed','reconfirmed')) then raise exception 'INVALID_RECONFIRMATION'; end if;
    new.appointment_snapshot := intake_private.appointment_snapshot(a);
    new.version := previous + 1;
  elsif tg_table_name = 'clinical_edit_guards' then
    select * into g from public.clinical_sessions where id = new.session_id for update;
    if (g.patient_id,g.clinic_id) is distinct from (new.patient_id,new.clinic_id) then raise exception 'INVALID_EDITOR_SESSION'; end if;
    select dentist_id into responsible from public.encounters where id = g.encounter_id;
    responsible := coalesce(responsible, g.created_by);
    if tg_op = 'UPDATE' then
      if old.state = 'resolved' or (to_jsonb(new)-array['state','generation','operation_key','resolved_at','resolved_by','resolution','resolution_reason','abandonment_acknowledged'])
        is distinct from (to_jsonb(old)-array['state','generation','operation_key','resolved_at','resolved_by','resolution','resolution_reason','abandonment_acknowledged']) then raise exception 'INVALID_EDITOR_TRANSITION'; end if;
      if new.state = 'resolved' then new.generation := old.generation + 1;
      elsif new.generation <> old.generation then raise exception 'INVALID_EDITOR_GENERATION'; end if;
    else
      if new.state <> 'editing' or new.generation <> 1 or g.status <> 'open' then raise exception 'SESSION_NOT_OPEN'; end if;
      if not exists(select 1 from public.clinic_members m where m.clinic_id = new.clinic_id and m.user_id = new.actor_id and m.active
        and (m.role = 'clinic_admin' or (m.role = 'dentist' and m.user_id = responsible))) then raise exception 'FORBIDDEN_EDITOR'; end if;
      if new.actor_id <> responsible and nullif(trim(new.intervention_reason),'') is null then raise exception 'ADMIN_REASON_REQUIRED'; end if;
    end if;
    if new.state = 'resolved' and not exists(select 1 from public.clinic_members m where m.clinic_id = new.clinic_id and m.user_id = new.resolved_by and m.active
      and (m.role = 'clinic_admin' or (m.role = 'dentist' and m.user_id = responsible))) then raise exception 'FORBIDDEN_EDITOR_RESOLUTION'; end if;
    if new.state = 'resolved' and new.resolved_by <> responsible and nullif(trim(new.resolution_reason),'') is null then raise exception 'ADMIN_REASON_REQUIRED'; end if;
  end if;
  return new;
end $$;

-- Deferred checks require the whole submission/acceptance/anamnesis and consumption to commit together.
create function intake_private.check_complete_submission() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.patient_intake_requests; s public.patient_intake_submissions;
begin
  if tg_table_name = 'patient_intake_requests' then
    select * into r from public.patient_intake_requests where id = new.id;
  else
    select * into r from public.patient_intake_requests where id = new.request_id;
  end if;
  select * into s from public.patient_intake_submissions where request_id = r.id;
  if (r.status = 'consumed') <> found then raise exception 'INCOMPLETE_INTAKE'; end if;
  if s.id is not null and (r.consumed_at <> s.received_at or not exists(select 1 from public.anamnesis_versions av
    where av.id = s.anamnesis_id and av.intake_submission_id = s.id)) then raise exception 'INCOMPLETE_INTAKE'; end if;
  return null;
end $$;

-- Audit metadata only: never copy answers, acceptance text, token hashes or names into technical logs.
create function intake_private.audit_metadata() returns trigger
language plpgsql security definer set search_path = '' as $$
declare row_data jsonb := to_jsonb(new);
begin
  insert into public.audit_log(clinic_id,actor_id,actor_role,action,entity_type,entity_id,patient_id,after)
  values ((row_data->>'clinic_id')::uuid, auth.uid(), public.role_in((row_data->>'clinic_id')::uuid),
    tg_table_name || '.' || lower(tg_op), tg_table_name, (row_data->>'id')::uuid,
    (row_data->>'patient_id')::uuid,
    jsonb_strip_nulls(jsonb_build_object('state',row_data->>'state','status',row_data->>'status',
      'outcome',row_data->>'outcome','generation',row_data->'generation',
      'author',coalesce(row_data->>'reviewed_by',row_data->>'created_by',row_data->>'actor_id'),
      'resolvedBy',row_data->>'resolved_by','resolution',row_data->>'resolution')));
  return null;
end $$;

-- Minimal D08 storage invariant. Existing sessions without registered editors retain their behavior.
create function intake_private.block_pending_session_close() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'open' and new.status = 'closed' and exists(
    select 1 from public.clinical_edit_guards where session_id = new.id and state <> 'resolved'
  ) then raise exception 'EDITOR_UNRESOLVED'; end if;
  return new;
end $$;
create trigger clinical_session_intake_close_guard before update of status on public.clinical_sessions
  for each row execute function intake_private.block_pending_session_close();

do $$
declare t text;
begin
  foreach t in array array['patient_intake_form_versions','patient_intake_requests','patient_intake_submissions',
    'patient_intake_acceptances','patient_intake_reviews','clinical_edit_guards'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',t);
    execute format('grant select, insert, update on public.%I to service_role',t);
    execute format('create trigger intake_validate before insert or update on public.%I for each row execute function intake_private.validate_record()',t);
    execute format('create trigger intake_metadata_audit after insert or update on public.%I for each row execute function intake_private.audit_metadata()',t);
    execute format('create trigger intake_no_delete before delete on public.%I for each row execute function intake_private.immutable_record()',t);
    if t not in ('patient_intake_requests','clinical_edit_guards') then
      execute format('create trigger intake_no_update before update on public.%I for each row execute function intake_private.immutable_record()',t);
    end if;
    if t in ('patient_intake_submissions','patient_intake_acceptances','patient_intake_reviews') then
      execute format('grant select on public.%I to authenticated',t);
      execute format('create policy intake_clinical_read on public.%I for select to authenticated using(public.can_read_clinical(patient_id))',t);
    end if;
  end loop;
end $$;
create trigger anamnesis_intake_validate before insert or update on public.anamnesis_versions
  for each row execute function intake_private.validate_record();
-- Preserve historical audit behavior; new declared clinical content is not copied into audit_log.
drop trigger audit_anamnesis on public.anamnesis_versions;
create trigger audit_anamnesis after insert or update on public.anamnesis_versions
  for each row when (new.intake_submission_id is null)
  execute function public.audit_row();
create trigger audit_anamnesis_legacy_delete after delete on public.anamnesis_versions
  for each row when (old.intake_submission_id is null) execute function public.audit_row();
create trigger audit_anamnesis_intake after insert on public.anamnesis_versions
  for each row when (new.intake_submission_id is not null) execute function intake_private.audit_metadata();
create trigger anamnesis_intake_no_delete before delete on public.anamnesis_versions
  for each row when (old.intake_submission_id is not null) execute function intake_private.immutable_record();
create constraint trigger intake_request_complete after insert or update on public.patient_intake_requests
  deferrable initially deferred for each row execute function intake_private.check_complete_submission();
create constraint trigger intake_submission_complete after insert on public.patient_intake_submissions
  deferrable initially deferred for each row execute function intake_private.check_complete_submission();
revoke all on all functions in schema intake_private from public, anon, authenticated;
