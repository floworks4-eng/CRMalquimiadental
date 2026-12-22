-- Residence and the existing zone are distinct concepts. Do not infer or
-- backfill one from the other; leave existing patient data untouched.
alter table public.patients add column residence text check (residence is null or char_length(residence)<=80);

do $migration$
declare definition text;
  old_projection text := $old$zone=case when p_decisions->>'residence'='apply' then trim(s.identification->>'residence') else zone end,$old$;
  new_projection text := $new$residence=case when p_decisions->>'residence'='apply' then trim(s.identification->>'residence') else residence end,$new$;
begin
  select pg_get_functiondef('public.intake_review_context(uuid,uuid)'::regprocedure) into definition;
  if position($old$'residence',p.zone$old$ in definition)=0 then raise exception 'INTAKE_RESIDENCE_READ_MISMATCH'; end if;
  execute replace(definition,$old$'residence',p.zone$old$,$new$'residence',p.residence$new$);
  select pg_get_functiondef('public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure) into definition;
  if position(old_projection in definition)=0 then raise exception 'INTAKE_RESIDENCE_WRITE_MISMATCH'; end if;
  execute replace(definition,old_projection,new_projection);
end $migration$;
