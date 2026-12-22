-- New uploads use the intervention reason already recorded on their editor,
-- so a recovered upload can reconstruct the exact command without guessing.
do $migration$
declare definition text;
  anchor constant text:='if not found or g.actor_id<>auth.uid() then raise exception ''ATTACHMENT_FORBIDDEN''; end if;';
  old_retry constant text:='''canRetry'',u.actor_id=auth.uid()';
  new_retry constant text:=$part$'canRetry',(u.actor_id=auth.uid() and u.payload_hash=sha256(convert_to(jsonb_build_array(u.session_id,u.patient_id,u.guard_id,u.generation,u.operation_key,u.original_name,u.mime,u.size_bytes,u.sha256,u.category,u.patient_visible,g.intervention_reason)::text,'UTF8')))$part$;
begin
  select pg_get_functiondef('public.clinical_attachment_reserve(uuid,uuid,uuid,bigint,uuid,text,text,integer,text,text,boolean,text)'::regprocedure) into definition;
  if position(anchor in definition)=0 then raise exception 'ATTACHMENT_REASON_MIGRATION_MISMATCH'; end if;
  execute replace(definition,anchor,anchor||E'\n  '||'if p_reason is distinct from g.intervention_reason then raise exception ''ATTACHMENT_REASON_CONFLICT''; end if;');
  select pg_get_functiondef('public.clinical_attachment_status(uuid,uuid)'::regprocedure) into definition;
  if position(old_retry in definition)=0 then raise exception 'ATTACHMENT_STATUS_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_retry,new_retry);
end $migration$;
