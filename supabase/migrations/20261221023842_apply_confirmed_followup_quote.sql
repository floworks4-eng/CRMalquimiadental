-- A confirmed future appointment carries the exact quoted price into its one
-- automatically created plan item. Existing encounters are never rewritten.
alter table clinical_private.followup_proposals
  add column quote_plan_item_id uuid unique references public.treatment_plan_items(id) on delete set null,
  add column quote_applied_at timestamptz,
  add constraint followup_quote_application_shape check (quote_plan_item_id is null or quote_applied_at is not null);

alter function public.start_care(uuid) set schema clinical_private;
alter function clinical_private.start_care(uuid) rename to start_care_before_quote;
revoke all on function clinical_private.start_care_before_quote(uuid) from public,anon,authenticated,service_role;

create function public.start_care(p_appointment uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare enabled boolean; existed boolean; result jsonb; q clinical_private.followup_proposals;
  a public.appointments; e public.encounters; item_id uuid; matching integer;
begin
  -- Lock the flag in both states so activation cannot overtake a legacy start.
  select runtime.enabled into enabled from clinical_private.runtime runtime where singleton for share;
  if enabled is distinct from true then return clinical_private.start_care_before_quote(p_appointment); end if;
  select exists(select 1 from public.encounters where appointment_id=p_appointment) into existed;
  result:=clinical_private.start_care_before_quote(p_appointment);
  select * into a from public.appointments where id=p_appointment;
  select * into e from public.encounters where id=(result->>'encounterId')::uuid;
  if (select count(*) from clinical_private.followup_proposals where appointment_id=a.id)>1 then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  select * into q from clinical_private.followup_proposals where appointment_id=a.id for update;
  if not found or q.treatment_id is null then return result; end if;
  if (q.clinic_id,q.patient_id,q.treatment_id) is distinct from (a.clinic_id,a.patient_id,a.treatment_id)
    or e.clinic_id<>q.clinic_id or e.patient_id<>q.patient_id then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  if q.quote_applied_at is null then
    if existed then raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED'; end if;
    select count(*) into matching from public.treatment_plan_items where encounter_id=e.id and patient_id=e.patient_id
      and clinic_id=e.clinic_id and treatment_id=q.treatment_id and status='in_progress';
    if matching<>1 then raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED'; end if;
    select id into item_id from public.treatment_plan_items where encounter_id=e.id and patient_id=e.patient_id
      and clinic_id=e.clinic_id and treatment_id=q.treatment_id and status='in_progress' for update;
    update public.treatment_plan_items set price_cents=q.quoted_price_cents where id=item_id;
    update clinical_private.followup_proposals set quote_plan_item_id=item_id,quote_applied_at=clock_timestamp() where id=q.id;
  elsif q.quote_plan_item_id is not null and not exists(select 1 from public.treatment_plan_items
      where id=q.quote_plan_item_id and encounter_id=e.id and patient_id=e.patient_id and treatment_id=q.treatment_id and price_cents=q.quoted_price_cents) then
    raise exception 'FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED';
  end if;
  return result;
end $$;
revoke all on function public.start_care(uuid) from public,anon,authenticated,service_role;
grant execute on function public.start_care(uuid) to authenticated;

do $migration$
declare definition text;
begin
  select pg_get_functiondef('public.followup_appointment_quote_context(uuid)'::regprocedure) into definition;
  if position($needle$'quotedPriceCents',q.quoted_price_cents,'quoteVersion',q.quote_version$needle$ in definition)=0 then raise exception 'FOLLOWUP_CONTEXT_MIGRATION_MISMATCH'; end if;
  execute replace(definition,$needle$'quotedPriceCents',q.quoted_price_cents,'quoteVersion',q.quote_version$needle$,
    $replacement$'quotedPriceCents',q.quoted_price_cents,'quoteVersion',q.quote_version,'applied',q.quote_applied_at is not null,'planItemId',q.quote_plan_item_id$replacement$);
end $migration$;
