-- Serialize legacy entry points with changes to the clinical runtime flag in both states.
-- Missing configuration fails closed; the ordinary disabled path keeps legacy behavior.
create or replace function clinical_private.reject_legacy_clinical_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare gate_enabled boolean;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  if gate_enabled is distinct from false then raise exception 'CLINICAL_EDITOR_REQUIRED'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

create or replace function public.clinical_legacy_journal_allowed() returns boolean
language plpgsql security definer set search_path='' as $$
declare gate_enabled boolean;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  return gate_enabled is false;
end $$;

create or replace function public.start_encounter(p_appointment uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare result jsonb; gate_enabled boolean;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  if gate_enabled is false then return clinical_private.start_encounter_legacy(p_appointment); end if;
  if gate_enabled is null then raise exception 'CLINICAL_RUNTIME_UNAVAILABLE'; end if;
  result:=public.start_care(p_appointment);
  return (result->>'encounterId')::uuid;
end $$;

create or replace function public.finish_care(p_encounter uuid,p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare gate_enabled boolean;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  if gate_enabled is distinct from false then raise exception 'UNIFIED_FINISH_REQUIRED'; end if;
  return clinical_private.finish_care_legacy(p_encounter,p_idempotency_key);
end $$;

create or replace function public.finish_encounter(p_encounter uuid,p_idempotency_key text,p_payment_method public.payment_method default null,
  p_payment_amount_cents integer default 0,p_discount_cents integer default 0,p_discount_reason text default null,p_reference text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare gate_enabled boolean;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  if gate_enabled is distinct from false then raise exception 'UNIFIED_FINISH_REQUIRED'; end if;
  return clinical_private.finish_encounter_legacy(p_encounter,p_idempotency_key,p_payment_method,p_payment_amount_cents,p_discount_cents,p_discount_reason,p_reference);
end $$;
