-- Legacy entry points stay compatible until the new circuit is activated.
alter function public.finish_care(uuid,text) set schema clinical_private;
alter function clinical_private.finish_care(uuid,text) rename to finish_care_legacy;
alter function public.finish_encounter(uuid,text,public.payment_method,integer,integer,text,text) set schema clinical_private;
alter function clinical_private.finish_encounter(uuid,text,public.payment_method,integer,integer,text,text) rename to finish_encounter_legacy;
revoke all on function clinical_private.finish_care_legacy(uuid,text), clinical_private.finish_encounter_legacy(uuid,text,public.payment_method,integer,integer,text,text) from public,anon,authenticated,service_role;

-- The unified function alone calls the private implementation, in its transaction.
do $$ declare definition text; begin
  select pg_get_functiondef('public.finish_care_financial(uuid,text,public.payment_method,integer,integer,text,text)'::regprocedure) into definition;
  if position('public.finish_care(p_encounter,p_key)' in definition)=0 then raise exception 'FINISH_MIGRATION_MISMATCH'; end if;
  execute replace(definition,'public.finish_care(p_encounter,p_key)','clinical_private.finish_care_legacy(p_encounter,p_key)');
end $$;

create function public.finish_care(p_encounter uuid,p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if found then raise exception 'UNIFIED_FINISH_REQUIRED'; end if;
  return clinical_private.finish_care_legacy(p_encounter,p_idempotency_key);
end $$;
create function public.finish_encounter(p_encounter uuid,p_idempotency_key text,p_payment_method public.payment_method default null,
  p_payment_amount_cents integer default 0,p_discount_cents integer default 0,p_discount_reason text default null,p_reference text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if found then raise exception 'UNIFIED_FINISH_REQUIRED'; end if;
  return clinical_private.finish_encounter_legacy(p_encounter,p_idempotency_key,p_payment_method,p_payment_amount_cents,p_discount_cents,p_discount_reason,p_reference);
end $$;
revoke all on function public.finish_care(uuid,text),public.finish_encounter(uuid,text,public.payment_method,integer,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.finish_care(uuid,text),public.finish_encounter(uuid,text,public.payment_method,integer,integer,text,text) to authenticated;
