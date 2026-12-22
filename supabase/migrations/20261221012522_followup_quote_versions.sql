-- Existing proposals remain separate version-1 roots; no historic relationship
-- is inferred. New versions explicitly point to the previous proposal.
alter table clinical_private.followup_proposals
  add column quote_version integer not null default 1 check (quote_version > 0),
  add column previous_proposal_id uuid references clinical_private.followup_proposals(id),
  add constraint followup_single_successor unique(previous_proposal_id),
  add constraint followup_version_shape check ((previous_proposal_id is null and quote_version=1) or (previous_proposal_id is not null and quote_version>1));

create function public.followup_revise(p_previous uuid,p_key uuid,p_recommendation text,p_treatment uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare previous clinical_private.followup_proposals; prior clinical_private.followup_proposals; result clinical_private.followup_proposals;
  e public.encounters; t public.treatments; role_value text; digest_value bytea;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null or p_key is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into previous from clinical_private.followup_proposals where id=p_previous;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  perform 1 from public.patients where id=previous.patient_id for update;
  select * into previous from clinical_private.followup_proposals where id=p_previous for update;
  select * into e from public.encounters where id=previous.encounter_id and clinic_id=previous.clinic_id and patient_id=previous.patient_id;
  select role::text into role_value from public.clinic_members where clinic_id=previous.clinic_id and user_id=auth.uid() and active for share;
  if (role_value='clinic_admin' or (role_value='dentist' and e.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(previous.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  digest_value:=sha256(convert_to(jsonb_build_array('revise',p_previous,p_recommendation,p_treatment)::text,'UTF8'));
  select * into prior from clinical_private.followup_proposals where clinic_id=previous.clinic_id and actor_id=auth.uid() and create_key=p_key;
  if found then
    if prior.create_hash<>digest_value then raise exception 'FOLLOWUP_KEY_CONFLICT'; end if;
    return jsonb_build_object('proposalId',prior.id,'quoteVersion',prior.quote_version,'treatmentName',prior.treatment_name,'quotedPriceCents',prior.quoted_price_cents,'quotedDuration',prior.quoted_duration);
  end if;
  if e.status::text not in ('in_progress','finished') or previous.appointment_id is not null
    or exists(select 1 from clinical_private.followup_proposals child where child.previous_proposal_id=previous.id)
    or nullif(trim(p_recommendation),'') is null or char_length(p_recommendation)>2000 then raise exception 'FOLLOWUP_INVALID'; end if;
  if p_treatment is not null then
    select * into t from public.treatments where id=p_treatment and clinic_id=previous.clinic_id and active for share;
    if not found then raise exception 'FOLLOWUP_INVALID'; end if;
  end if;
  insert into clinical_private.followup_proposals(clinic_id,patient_id,encounter_id,actor_id,create_key,create_hash,recommendation,treatment_id,treatment_name,quoted_price_cents,quoted_duration,quote_version,previous_proposal_id)
    values(previous.clinic_id,previous.patient_id,previous.encounter_id,auth.uid(),p_key,digest_value,trim(p_recommendation),t.id,t.name,t.price_cents,t.duration_min,previous.quote_version+1,previous.id)
    returning * into result;
  return jsonb_build_object('proposalId',result.id,'quoteVersion',result.quote_version,'treatmentName',result.treatment_name,'quotedPriceCents',result.quoted_price_cents,'quotedDuration',result.quoted_duration);
end $$;
revoke all on function public.followup_revise(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.followup_revise(uuid,uuid,text,uuid) to authenticated;

-- Locking the same prior row serializes a revision against its confirmation.
do $migration$
declare definition text;
  old_guard text := $old$if proposal.appointment_id is not null then$old$;
  new_guard text := $new$if exists(select 1 from clinical_private.followup_proposals child where child.previous_proposal_id=proposal.id) then raise exception 'FOLLOWUP_SUPERSEDED'; end if;
  if proposal.appointment_id is not null then$new$;
  old_list text := $old$'treatmentName',p.treatment_name,'quotedPriceCents',p.quoted_price_cents,'quotedDuration',p.quoted_duration,$old$;
  new_list text := $new$'treatmentId',p.treatment_id,'treatmentName',p.treatment_name,'quotedPriceCents',p.quoted_price_cents,'quotedDuration',p.quoted_duration,
    'quoteVersion',p.quote_version,'previousProposalId',p.previous_proposal_id,'hasNewer',exists(select 1 from clinical_private.followup_proposals child where child.previous_proposal_id=p.id),$new$;
begin
  select pg_get_functiondef('public.followup_confirm_appointment(uuid,uuid,uuid,uuid,timestamptz)'::regprocedure) into definition;
  if position(old_guard in definition)=0 then raise exception 'FOLLOWUP_BOOKING_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_guard,new_guard);
  select pg_get_functiondef('public.followup_list(uuid)'::regprocedure) into definition;
  if position(old_list in definition)=0 then raise exception 'FOLLOWUP_LIST_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_list,new_list);
end $migration$;
