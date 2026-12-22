-- A quoted item moved out of today's plan must not allow a second item of the
-- same treatment to be billed at another price without reconciliation.
create or replace function clinical_private.assert_followup_quote_for_finish(p_encounter public.encounters) returns void
language plpgsql security definer set search_path='' as $$
declare q clinical_private.followup_proposals;
begin
  if (select count(*) from clinical_private.followup_proposals where appointment_id=p_encounter.appointment_id)>1 then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  select * into q from clinical_private.followup_proposals where appointment_id=p_encounter.appointment_id for update;
  if not found or q.treatment_id is null then return; end if;
  if q.clinic_id<>p_encounter.clinic_id or q.patient_id<>p_encounter.patient_id or q.quote_applied_at is null then raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED'; end if;
  if q.quote_plan_item_id is not null and not exists(select 1 from public.treatment_plan_items
      where id=q.quote_plan_item_id and encounter_id=p_encounter.id and patient_id=q.patient_id and treatment_id=q.treatment_id and price_cents=q.quoted_price_cents) then
    raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED';
  end if;
  if q.quote_plan_item_id is null and exists(select 1 from public.treatment_plan_items
      where encounter_id=p_encounter.id and patient_id=q.patient_id and treatment_id=q.treatment_id and status='in_progress') then
    raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED';
  end if;
  if q.quote_plan_item_id is not null and exists(select 1 from public.treatment_plan_items where id=q.quote_plan_item_id and status<>'in_progress')
    and exists(select 1 from public.treatment_plan_items where encounter_id=p_encounter.id and patient_id=q.patient_id
      and treatment_id=q.treatment_id and id<>q.quote_plan_item_id and status='in_progress') then
    raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED';
  end if;
end $$;
