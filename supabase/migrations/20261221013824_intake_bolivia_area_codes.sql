-- The validated phone field also accepts valid Bolivian geographic numbers.
-- Preserve the earlier refusal to guess unprefixed international numbers.
do $migration$
declare definition text;
begin
  select pg_get_functiondef('public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure) into definition;
  if position('^591[67][0-9]{7}$' in definition)=0 or position('^[67][0-9]{7}$' in definition)=0 then raise exception 'INTAKE_PHONE_MIGRATION_MISMATCH'; end if;
  definition:=replace(definition,'^591[67][0-9]{7}$','^591[2-7][0-9]{7}$');
  definition:=replace(definition,'^[67][0-9]{7}$','^[2-7][0-9]{7}$');
  execute definition;
end $migration$;
