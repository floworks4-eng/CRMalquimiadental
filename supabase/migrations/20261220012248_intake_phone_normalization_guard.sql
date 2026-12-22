-- Never prepend Bolivia twice or guess an unprefixed international number.
-- Unrecognized formats must be reconciled explicitly rather than misprojected.
do $migration$
declare definition text;
  old_line text := $old$normalized_phone:=case when left(raw_phone,1)='+' then raw_phone when left(raw_phone,2)='00' then '+'||substr(raw_phone,3) else '+591'||raw_phone end;$old$;
  new_line text := $new$normalized_phone:=case when left(raw_phone,1)='+' then raw_phone when left(raw_phone,2)='00' then '+'||substr(raw_phone,3)
        when raw_phone ~ '^591[67][0-9]{7}$' then '+'||raw_phone when raw_phone ~ '^[67][0-9]{7}$' then '+591'||raw_phone else null end;
      if normalized_phone is null then raise exception 'INTAKE_PHONE_INVALID'; end if;$new$;
begin
  select pg_get_functiondef('public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure) into definition;
  definition := replace(definition,E'\r\n',E'\n');
  if position(old_line in definition)=0 then raise exception 'INTAKE_PHONE_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_line,new_line);
end $migration$;
