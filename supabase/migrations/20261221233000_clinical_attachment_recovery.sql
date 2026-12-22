-- Local attachment recovery. The assigned dentist and an administrator can
-- inspect and explicitly abandon pending uploads for their authorized session.
create function public.clinical_attachment_status(p_session uuid,p_patient uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions; result jsonb;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  select coalesce(jsonb_agg(jsonb_build_object('uploadId',u.id,'guardId',u.guard_id,'generation',u.generation,
    'actorId',u.actor_id,'key',u.operation_key,'status',u.status,'name',u.original_name,'mime',u.mime,
    'size',u.size_bytes,'category',u.category,'visible',u.patient_visible,'reason',g.intervention_reason,'canRetry',u.actor_id=auth.uid(),
    'fileId',f.id) order by u.created_at,u.id),'[]'::jsonb) into result
  from clinical_private.attachment_uploads u join public.clinical_edit_guards g on g.id=u.guard_id
  left join public.patient_files f on f.protected_upload_id=u.id
  where u.session_id=s.id and u.patient_id=p_patient and g.state<>'resolved' and u.status in ('pending','committed');
  return result;
end $$;
revoke all on function public.clinical_attachment_status(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.clinical_attachment_status(uuid,uuid) to authenticated;

-- lock_context already restricts the caller to the assigned dentist or admin.
-- Either may recover an interrupted upload, with a reason and acknowledgement.
do $migration$
declare definition text;
  old_check constant text:='if (u.actor_id=auth.uid() or role_value=''clinic_admin'') is not true then raise exception ''ATTACHMENT_FORBIDDEN''; end if;';
begin
  select pg_get_functiondef('public.clinical_attachment_abandon(uuid,uuid,uuid,text,boolean)'::regprocedure) into definition;
  if position(old_check in definition)=0 then raise exception 'ATTACHMENT_RECOVERY_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_check,'if (role_value in (''dentist'',''clinic_admin'')) is not true then raise exception ''ATTACHMENT_FORBIDDEN''; end if;');
end $migration$;
