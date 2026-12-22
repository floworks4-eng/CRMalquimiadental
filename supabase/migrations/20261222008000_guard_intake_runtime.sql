-- Intake is an experimental part of the guarded clinical flow. Lock the same
-- runtime row for the entire transaction so disabling cannot overtake an active
-- operation. Missing configuration fails closed as well.
do $migration$
declare target regprocedure; definition text;
  marker constant text := E'\nbegin\n';
  guarded constant text := E'\nbegin\n  perform 1 from clinical_private.runtime where singleton and enabled for share;\n  if not found then raise exception ''INTAKE_DISABLED''; end if;\n';
begin
  foreach target in array array[
    'public.intake_manage(text,uuid,uuid,uuid,uuid,bigint,bigint,text,uuid)'::regprocedure,
    'public.intake_wait(uuid)'::regprocedure,
    'public.intake_rate(bytea,bytea,integer,integer,text)'::regprocedure,
    'public.intake_contract(bytea,jsonb,boolean)'::regprocedure,
    'public.intake_receive(bytea,jsonb,boolean)'::regprocedure,
    'public.intake_review_context(uuid,uuid)'::regprocedure,
    'public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure,
    'public.intake_review_resolve_server(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text,uuid)'::regprocedure,
    'public.intake_name_projection_source(uuid,uuid)'::regprocedure,
    'intake_private.intake_review_resolve_normalized(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text)'::regprocedure
  ] loop
    select replace(pg_get_functiondef(target),E'\r\n',E'\n') into definition;
    if position(marker in definition)=0 or position('INTAKE_DISABLED' in definition)>0 then
      raise exception 'INTAKE_RUNTIME_GUARD_MIGRATION_MISMATCH';
    end if;
    execute replace(definition,marker,guarded);
  end loop;
end $migration$;
