-- Replays of an existing attachment reservation remain available after closure.
-- New reservations still require an active session and the original editor.
do $migration$
declare definition text;
  before_text constant text:='s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);';
  after_text constant text:='s:=clinical_private.lock_context(p_session,p_patient,false,null);';
  guard_text constant text:='select * into g from public.clinical_edit_guards where id=p_guard and session_id=s.id and patient_id=p_patient for update;';
begin
  select pg_get_functiondef('public.clinical_attachment_reserve(uuid,uuid,uuid,bigint,uuid,text,text,integer,text,text,boolean,text)'::regprocedure) into definition;
  if position(before_text in definition)=0 or position(guard_text in definition)=0 then raise exception 'ATTACHMENT_REPLAY_MIGRATION_MISMATCH'; end if;
  definition:=replace(definition,before_text,after_text);
  definition:=replace(definition,guard_text,before_text||E'\n  '||guard_text);
  execute definition;
end $migration$;
