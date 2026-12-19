-- Task 6, first increment. The runtime gate remains off by default.
create table clinical_private.financial_finish_receipts (
  encounter_id uuid primary key references public.encounters(id),
  operation_key text not null,
  actor_id uuid not null references public.profiles(id),
  payload_hash bytea not null,
  response jsonb not null
);
alter table clinical_private.financial_finish_receipts enable row level security;
revoke all on clinical_private.financial_finish_receipts from public, anon, authenticated, service_role;

create function public.finish_care_financial(
  p_encounter uuid, p_key text, p_method public.payment_method default null,
  p_amount integer default 0, p_discount integer default 0,
  p_reason text default null, p_reference text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.encounters; a public.appointments; inv public.invoices;
  prior clinical_private.financial_finish_receipts; role_value public.member_role;
  base jsonb; result jsonb; hash_value bytea; subtotal bigint;
begin
  perform clinical_private.enabled();
  if p_key is null or char_length(p_key) not between 8 and 100 or p_amount is null or p_discount is null
    or p_amount < 0 or p_discount < 0 then raise exception 'INVALID_PAYLOAD'; end if;
  select * into e from public.encounters where id=p_encounter;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform 1 from public.patients where id=e.patient_id for update;
  select * into a from public.appointments where id=e.appointment_id for update;
  select * into e from public.encounters where id=p_encounter for update;
  role_value:=public.role_in(e.clinic_id);
  if not public.can_read_clinical(e.patient_id) or (role_value='clinic_admin' or
     (role_value='dentist' and e.dentist_id=auth.uid() and a.dentist_id=auth.uid())) is not true
     then raise exception 'FORBIDDEN'; end if;
  if (a.clinic_id,a.patient_id) is distinct from (e.clinic_id,e.patient_id) then raise exception 'FORBIDDEN'; end if;
  hash_value:=sha256(convert_to(jsonb_build_array(p_encounter,p_key,p_method,p_amount,p_discount,p_reason,p_reference)::text,'UTF8'));
  select * into prior from clinical_private.financial_finish_receipts where encounter_id=e.id;
  if found then
    if prior.operation_key<>p_key or prior.payload_hash<>hash_value or prior.actor_id<>auth.uid() then raise exception 'FINISH_KEY_CONFLICT'; end if;
    return prior.response;
  end if;
  if p_discount>0 and role_value<>'clinic_admin' then raise exception 'FORBIDDEN'; end if;
  if p_discount>0 and char_length(coalesce(trim(p_reason),''))<3 then raise exception 'REASON_REQUIRED'; end if;
  select coalesce(sum(price_cents),0) into subtotal from public.treatment_plan_items
    where encounter_id=e.id and patient_id=e.patient_id and clinic_id=e.clinic_id and status='in_progress';
  if p_discount>subtotal or p_amount>subtotal-p_discount or (p_amount>0 and p_method is null) then raise exception 'INVALID_PAYLOAD'; end if;
  -- finish_care handles the visit-specific item set, deficits, stock and pending-editor check.
  -- Any subsequent failure rolls back that function in the same transaction.
  base:=public.finish_care(p_encounter,p_key);
  if base->>'invoiceId' is not null then
    update public.invoices set discount_cents=p_discount, discount_reason=nullif(trim(p_reason),''),
      total_cents=subtotal_cents-p_discount, status=public.invoice_status_for(subtotal_cents-p_discount,0)
      where id=(base->>'invoiceId')::uuid returning * into inv;
    if p_amount>0 then perform public.apply_payment(inv,p_amount,p_method,p_reference); end if;
    select * into inv from public.invoices where id=inv.id;
  elsif p_amount<>0 or p_discount<>0 then raise exception 'INVALID_PAYLOAD'; end if;
  result:=base||jsonb_build_object('totalCents',coalesce(inv.total_cents,0),'paidCents',coalesce(inv.paid_cents,0),
    'balanceCents',coalesce(inv.total_cents-inv.paid_cents,0),'invoiceNumber',inv.number);
  insert into clinical_private.financial_finish_receipts values(e.id,p_key,auth.uid(),hash_value,result);
  return result;
end $$;
revoke all on function public.finish_care_financial(uuid,text,public.payment_method,integer,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.finish_care_financial(uuid,text,public.payment_method,integer,integer,text,text) to authenticated;
