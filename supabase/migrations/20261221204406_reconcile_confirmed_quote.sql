-- Reattach an already confirmed quote after an explicit professional choice.
-- The caller cannot select a price: the immutable quoted amount is used.
create table clinical_private.followup_quote_reconciliations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  patient_id uuid not null references public.patients(id),
  encounter_id uuid not null references public.encounters(id),
  proposal_id uuid not null references clinical_private.followup_proposals(id),
  plan_item_id uuid references public.treatment_plan_items(id) on delete set null,
  actor_id uuid not null references public.profiles(id),
  operation_key uuid not null,
  payload_hash bytea not null,
  previous_price_cents integer not null check(previous_price_cents>=0),
  quoted_price_cents integer not null check(quoted_price_cents>=0),
  reason text not null check(char_length(trim(reason)) between 3 and 500),
  response jsonb not null,
  created_at timestamptz not null default now(),
  unique(clinic_id,actor_id,operation_key)
);
alter table clinical_private.followup_quote_reconciliations enable row level security;
revoke all on clinical_private.followup_quote_reconciliations from public,anon,authenticated,service_role;

create function public.followup_reconcile_quote(p_encounter uuid,p_item uuid,p_key uuid,p_expected_price integer,p_expected_version integer,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.encounters; a public.appointments; q clinical_private.followup_proposals; item public.treatment_plan_items;
  prior clinical_private.followup_quote_reconciliations; role_value text; digest_value bytea; result jsonb; event_id uuid:=gen_random_uuid();
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null or p_encounter is null or p_item is null or p_key is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into e from public.encounters where id=p_encounter;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  perform 1 from public.patients where id=e.patient_id for update;
  select * into a from public.appointments where id=e.appointment_id for update;
  select * into e from public.encounters where id=p_encounter for update;
  select role::text into role_value from public.clinic_members where clinic_id=e.clinic_id and user_id=auth.uid() and active for share;
  if (a.clinic_id,a.patient_id,a.dentist_id) is distinct from (e.clinic_id,e.patient_id,e.dentist_id)
    or (role_value='clinic_admin' or (role_value='dentist' and e.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(e.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  digest_value:=sha256(convert_to(jsonb_build_array(p_encounter,p_item,p_key,p_expected_price,p_expected_version,p_reason)::text,'UTF8'));
  select * into prior from clinical_private.followup_quote_reconciliations where clinic_id=e.clinic_id and actor_id=auth.uid() and operation_key=p_key;
  if found then
    if prior.payload_hash<>digest_value then raise exception 'FOLLOWUP_KEY_CONFLICT'; end if;
    return prior.response;
  end if;
  if p_expected_price is null or p_expected_price<0 or p_expected_version is null or p_expected_version<1
    or char_length(trim(coalesce(p_reason,''))) not between 3 and 500 or e.status::text<>'in_progress' or a.status::text<>'in_progress'
    or exists(select 1 from public.invoices where encounter_id=e.id) then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  if (select count(*) from clinical_private.followup_proposals where appointment_id=a.id)>1 then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  select * into q from clinical_private.followup_proposals where appointment_id=a.id for update;
  if not found or q.clinic_id<>e.clinic_id or q.patient_id<>e.patient_id or q.treatment_id is null or q.quote_version<>p_expected_version
    or a.treatment_id is distinct from q.treatment_id then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  select * into item from public.treatment_plan_items where id=p_item for update;
  if not found or (item.clinic_id,item.patient_id,item.encounter_id,item.treatment_id) is distinct from (e.clinic_id,e.patient_id,e.id,q.treatment_id)
    or item.status<>'in_progress' or item.price_cents<>p_expected_price
    or (q.quote_plan_item_id is not null and q.quote_plan_item_id<>item.id) then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  update public.treatment_plan_items set price_cents=q.quoted_price_cents where id=item.id;
  update clinical_private.followup_proposals set quote_plan_item_id=item.id,quote_applied_at=coalesce(quote_applied_at,clock_timestamp()) where id=q.id;
  result:=jsonb_build_object('reconciliationId',event_id,'planItemId',item.id,'quotedPriceCents',q.quoted_price_cents,'quoteVersion',q.quote_version);
  insert into clinical_private.followup_quote_reconciliations(id,clinic_id,patient_id,encounter_id,proposal_id,plan_item_id,actor_id,operation_key,payload_hash,previous_price_cents,quoted_price_cents,reason,response)
    values(event_id,e.clinic_id,e.patient_id,e.id,q.id,item.id,auth.uid(),p_key,digest_value,item.price_cents,q.quoted_price_cents,trim(p_reason),result);
  return result;
end $$;
revoke all on function public.followup_reconcile_quote(uuid,uuid,uuid,integer,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.followup_reconcile_quote(uuid,uuid,uuid,integer,integer,text) to authenticated;
