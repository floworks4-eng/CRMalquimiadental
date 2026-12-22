-- Preserve already-applied migration history. Existing bookings need an explicit
-- reconciliation rather than guessing who confirmed them.
do $$ begin
  if exists(select 1 from clinical_private.followup_proposals where appointment_id is not null) then
    raise exception 'FOLLOWUP_BOOKING_ACTOR_RECONCILIATION_REQUIRED';
  end if;
end $$;
alter table clinical_private.followup_proposals add column booking_actor_id uuid references public.profiles(id);
alter table clinical_private.followup_proposals drop constraint followup_proposals_check1;
alter table clinical_private.followup_proposals add constraint followup_booking_complete check (
  (booking_key is null and booking_actor_id is null and booking_hash is null and appointment_id is null)
  or (booking_key is not null and booking_actor_id is not null and booking_hash is not null and appointment_id is not null));
alter table clinical_private.followup_proposals add constraint followup_booking_actor_key unique(clinic_id,booking_actor_id,booking_key);

create or replace function public.followup_confirm_appointment(p_proposal uuid,p_key uuid,p_dentist uuid,p_cabinet uuid,p_starts_at timestamptz)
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
    if proposal.booking_key<>p_key or proposal.booking_actor_id<>auth.uid() or proposal.booking_hash<>digest_value then raise exception 'FOLLOWUP_ALREADY_BOOKED'; end if;
    return jsonb_build_object('appointmentId',proposal.appointment_id,'quotedPriceCents',proposal.quoted_price_cents);
  end if;
  if e.status::text not in ('in_progress','finished') then raise exception 'FOLLOWUP_INVALID'; end if;
  booked:=public.create_appointment(proposal.patient_id,p_dentist,p_cabinet,proposal.treatment_id,p_starts_at,proposal.quoted_duration,'phone',null,null);
  update clinical_private.followup_proposals set booking_key=p_key,booking_actor_id=auth.uid(),booking_hash=digest_value,appointment_id=booked where id=proposal.id;
  return jsonb_build_object('appointmentId',booked,'quotedPriceCents',proposal.quoted_price_cents);
end $$;
