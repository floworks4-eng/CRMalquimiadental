-- Local guarded increment: proposals are neither invoices nor appointments.
create table clinical_private.followup_proposals (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  patient_id uuid not null references public.patients(id),
  encounter_id uuid not null references public.encounters(id),
  actor_id uuid not null references public.profiles(id),
  create_key uuid not null,
  create_hash bytea not null,
  recommendation text not null check (char_length(recommendation) between 1 and 2000),
  treatment_id uuid references public.treatments(id),
  treatment_name text,
  quoted_price_cents integer check (quoted_price_cents >= 0),
  quoted_duration integer,
  booking_key uuid,
  booking_hash bytea,
  appointment_id uuid references public.appointments(id),
  created_at timestamptz not null default now(),
  unique(clinic_id,actor_id,create_key),
  check ((treatment_id is null and treatment_name is null and quoted_price_cents is null and quoted_duration is null)
    or (treatment_id is not null and treatment_name is not null and quoted_price_cents is not null and quoted_duration is not null)),
  check ((booking_key is null and booking_hash is null and appointment_id is null)
    or (booking_key is not null and booking_hash is not null and appointment_id is not null))
);
alter table clinical_private.followup_proposals enable row level security;
revoke all on clinical_private.followup_proposals from public,anon,authenticated,service_role;

create function public.followup_propose(p_encounter uuid,p_key uuid,p_recommendation text,p_treatment uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.encounters; t public.treatments; prior clinical_private.followup_proposals; role_value text; digest_value bytea; result clinical_private.followup_proposals;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null or p_key is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into e from public.encounters where id=p_encounter;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  perform 1 from public.patients where id=e.patient_id for update;
  select * into e from public.encounters where id=p_encounter for update;
  select role::text into role_value from public.clinic_members where clinic_id=e.clinic_id and user_id=auth.uid() and active for share;
  if (role_value='clinic_admin' or (role_value='dentist' and e.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(e.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  digest_value:=sha256(convert_to(jsonb_build_array(p_encounter,p_recommendation,p_treatment)::text,'UTF8'));
  select * into prior from clinical_private.followup_proposals where clinic_id=e.clinic_id and actor_id=auth.uid() and create_key=p_key;
  if found then
    if prior.create_hash<>digest_value then raise exception 'FOLLOWUP_KEY_CONFLICT'; end if;
    return jsonb_build_object('proposalId',prior.id,'treatmentName',prior.treatment_name,'quotedPriceCents',prior.quoted_price_cents,'quotedDuration',prior.quoted_duration);
  end if;
  if e.status::text<>'in_progress' or nullif(trim(p_recommendation),'') is null or char_length(p_recommendation)>2000 then raise exception 'FOLLOWUP_INVALID'; end if;
  if p_treatment is not null then
    select * into t from public.treatments where id=p_treatment and clinic_id=e.clinic_id and active for share;
    if not found then raise exception 'FOLLOWUP_INVALID'; end if;
  end if;
  insert into clinical_private.followup_proposals(clinic_id,patient_id,encounter_id,actor_id,create_key,create_hash,recommendation,treatment_id,treatment_name,quoted_price_cents,quoted_duration)
    values(e.clinic_id,e.patient_id,e.id,auth.uid(),p_key,digest_value,trim(p_recommendation),t.id,t.name,t.price_cents,t.duration_min) returning * into result;
  return jsonb_build_object('proposalId',result.id,'treatmentName',result.treatment_name,'quotedPriceCents',result.quoted_price_cents,'quotedDuration',result.quoted_duration);
end $$;

create function public.followup_confirm_appointment(p_proposal uuid,p_key uuid,p_dentist uuid,p_cabinet uuid,p_starts_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare proposal clinical_private.followup_proposals; e public.encounters; role_value text; digest_value bytea; booked uuid;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null or p_key is null or p_starts_at is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into proposal from clinical_private.followup_proposals where id=p_proposal;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  perform 1 from public.patients where id=proposal.patient_id for update;
  select * into proposal from clinical_private.followup_proposals where id=p_proposal for update;
  select * into e from public.encounters where id=proposal.encounter_id and clinic_id=proposal.clinic_id and patient_id=proposal.patient_id;
  select role::text into role_value from public.clinic_members where clinic_id=proposal.clinic_id and user_id=auth.uid() and active for share;
  if (role_value='clinic_admin' or (role_value='dentist' and e.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(proposal.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  digest_value:=sha256(convert_to(jsonb_build_array(p_proposal,p_dentist,p_cabinet,p_starts_at)::text,'UTF8'));
  if proposal.appointment_id is not null then
    if proposal.booking_key<>p_key or proposal.booking_hash<>digest_value then raise exception 'FOLLOWUP_ALREADY_BOOKED'; end if;
    return jsonb_build_object('appointmentId',proposal.appointment_id,'quotedPriceCents',proposal.quoted_price_cents);
  end if;
  if e.status::text not in ('in_progress','finished') then raise exception 'FOLLOWUP_INVALID'; end if;
  booked:=public.create_appointment(proposal.patient_id,p_dentist,p_cabinet,proposal.treatment_id,p_starts_at,proposal.quoted_duration,'phone',null,null);
  update clinical_private.followup_proposals set booking_key=p_key,booking_hash=digest_value,appointment_id=booked where id=proposal.id;
  return jsonb_build_object('appointmentId',booked,'quotedPriceCents',proposal.quoted_price_cents);
end $$;
create function public.followup_list(p_encounter uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e public.encounters; role_value text;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into e from public.encounters where id=p_encounter;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select role::text into role_value from public.clinic_members where clinic_id=e.clinic_id and user_id=auth.uid() and active;
  if (role_value='clinic_admin' or (role_value='dentist' and e.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(e.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('proposalId',p.id,'recommendation',p.recommendation,
    'treatmentName',p.treatment_name,'quotedPriceCents',p.quoted_price_cents,'quotedDuration',p.quoted_duration,
    'appointmentId',p.appointment_id,'appointmentStatus',a.status,'startsAt',a.starts_at) order by p.created_at,p.id)
    from clinical_private.followup_proposals p left join public.appointments a on a.id=p.appointment_id where p.encounter_id=e.id),'[]'::jsonb);
end $$;
revoke all on function public.followup_propose(uuid,uuid,text,uuid),public.followup_confirm_appointment(uuid,uuid,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.followup_propose(uuid,uuid,text,uuid),public.followup_confirm_appointment(uuid,uuid,uuid,uuid,timestamptz) to authenticated;
revoke all on function public.followup_list(uuid) from public,anon,authenticated,service_role;
grant execute on function public.followup_list(uuid) to authenticated;
