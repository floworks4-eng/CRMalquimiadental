-- Authorized read of the quote attached to this future appointment. A quote is
-- not an invoice and this read does not alter any treatment price.
create function public.followup_appointment_quote_context(p_appointment uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.appointments; q clinical_private.followup_proposals; member_role text;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or auth.uid() is null then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select * into a from public.appointments where id=p_appointment;
  if not found then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  select role::text into member_role from public.clinic_members where clinic_id=a.clinic_id and user_id=auth.uid() and active;
  if (member_role='clinic_admin' or (member_role='dentist' and a.dentist_id=auth.uid())) is not true
    or not coalesce(public.can_read_clinical(a.patient_id),false) then raise exception 'FOLLOWUP_FORBIDDEN'; end if;
  if (select count(*) from clinical_private.followup_proposals where appointment_id=a.id)>1 then raise exception 'FOLLOWUP_QUOTE_CONFLICT'; end if;
  select * into q from clinical_private.followup_proposals where appointment_id=a.id and patient_id=a.patient_id and clinic_id=a.clinic_id;
  if not found then return null; end if;
  return jsonb_build_object('treatmentId',q.treatment_id,'treatmentName',q.treatment_name,'quotedPriceCents',q.quoted_price_cents,'quoteVersion',q.quote_version);
end $$;
revoke all on function public.followup_appointment_quote_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.followup_appointment_quote_context(uuid) to authenticated;
