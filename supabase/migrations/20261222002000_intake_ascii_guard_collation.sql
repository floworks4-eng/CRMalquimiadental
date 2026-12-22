-- Keep the compatibility branch ASCII-only regardless of database locale.
do $migration$
declare definition text;
  old_guard constant text:=$old$declared_name !~ '^[ -~]+$'$old$;
  new_guard constant text:=$new$(declared_name collate "C") !~ '^[ -~]+$'$new$;
begin
  select pg_get_functiondef('public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure) into definition;
  if position(old_guard in definition)=0 then raise exception 'INTAKE_ASCII_GUARD_MISMATCH'; end if;
  execute replace(definition,old_guard,new_guard);
end $migration$;
