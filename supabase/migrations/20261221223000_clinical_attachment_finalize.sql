-- Local development: commit an already verified reserved object once.
-- The service-only RPC trusts the server to verify the object's bytes before calling it.
alter table public.patient_files add column protected_upload_id uuid unique references clinical_private.attachment_uploads(id);
revoke insert (protected_upload_id) on public.patient_files from public,anon,authenticated,service_role;

create function clinical_private.guard_session_attachment() returns trigger
language plpgsql security definer set search_path='' as $$
declare gate_enabled boolean; u clinical_private.attachment_uploads;
begin
  select enabled into gate_enabled from clinical_private.runtime where singleton for share;
  if gate_enabled is false and new.protected_upload_id is null then return new; end if;
  if gate_enabled is distinct from true or new.protected_upload_id is null then raise exception 'CLINICAL_EDITOR_REQUIRED'; end if;
  select * into u from clinical_private.attachment_uploads where id=new.protected_upload_id;
  if not found or u.status<>'pending' or (new.clinic_id,new.patient_id,new.session_id,new.storage_path,new.original_name,new.mime,new.size_bytes,new.sha256,new.category,new.patient_visible,new.uploaded_by)
    is distinct from (u.clinic_id,u.patient_id,u.session_id,u.storage_path,u.original_name,u.mime,u.size_bytes::bigint,u.sha256,u.category,u.patient_visible,u.actor_id)
    then raise exception 'ATTACHMENT_INVALID'; end if;
  return new;
end $$;
revoke all on function clinical_private.guard_session_attachment() from public,anon,authenticated,service_role;
drop trigger aa_guard_legacy_session_attachment on public.patient_files;
create trigger aa_guard_legacy_session_attachment before insert on public.patient_files
  for each row when (new.session_id is not null) execute function clinical_private.guard_session_attachment();

create function public.clinical_attachment_finalize_verified(p_session uuid,p_patient uuid,p_upload uuid,p_actor uuid,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions; u clinical_private.attachment_uploads; g public.clinical_edit_guards;
  file_id uuid; kind_value text; expected_hash bytea; original_claims text; original_sub text;
begin
  if p_actor is null or p_upload is null then raise exception 'ATTACHMENT_FORBIDDEN'; end if;
  original_claims:=current_setting('request.jwt.claims',true); original_sub:=current_setting('request.jwt.claim.sub',true);
  perform set_config('request.jwt.claims',(coalesce(nullif(original_claims,''),'{}')::jsonb||jsonb_build_object('sub',p_actor))::text,true);
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  select * into u from clinical_private.attachment_uploads where id=p_upload and session_id=s.id and patient_id=p_patient;
  if not found or u.actor_id<>p_actor then raise exception 'ATTACHMENT_FORBIDDEN'; end if;
  expected_hash:=sha256(convert_to(jsonb_build_array(p_session,p_patient,u.guard_id,u.generation,u.operation_key,u.original_name,u.mime,u.size_bytes,u.sha256,u.category,u.patient_visible,p_reason)::text,'UTF8'));
  if u.payload_hash<>expected_hash then raise exception 'ATTACHMENT_KEY_CONFLICT'; end if;
  if u.status='committed' then
    select id into file_id from public.patient_files where protected_upload_id=u.id;
    if file_id is null then raise exception 'ATTACHMENT_INCOMPLETE'; end if;
  else
    s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);
    select * into g from public.clinical_edit_guards where id=u.guard_id for update;
    select * into u from clinical_private.attachment_uploads where id=p_upload for update;
    if u.status<>'pending' or g.state='resolved' or g.generation<>u.generation then raise exception 'ATTACHMENT_EDITOR_INVALIDATED'; end if;
    if not exists(select 1 from storage.objects where bucket_id='clinical' and name=u.storage_path) then raise exception 'ATTACHMENT_OBJECT_MISSING'; end if;
    kind_value:=case when u.mime like 'audio/%' then 'audio' when u.category='radiograph' then 'radiograph'
      when u.category='surgical_contract' then 'consent' when u.mime like 'image/%' then 'photo' else 'document' end;
    insert into public.patient_files(clinic_id,patient_id,session_id,original_name,category,patient_visible,kind,storage_path,mime,size_bytes,sha256,uploaded_by,protected_upload_id)
    values(u.clinic_id,u.patient_id,u.session_id,u.original_name,u.category,u.patient_visible,kind_value,u.storage_path,u.mime,u.size_bytes,u.sha256,u.actor_id,u.id)
    returning id into file_id;
    update clinical_private.attachment_uploads set status='committed',resolved_at=clock_timestamp(),resolved_by=p_actor where id=u.id;
  end if;
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  return jsonb_build_object('uploadId',u.id,'fileId',file_id,'status','committed');
end $$;
revoke all on function public.clinical_attachment_finalize_verified(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.clinical_attachment_finalize_verified(uuid,uuid,uuid,uuid,text) to service_role;
