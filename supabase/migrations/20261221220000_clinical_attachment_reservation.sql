-- Local development: durable reservation for an attachment tied to an editor.
-- This migration does not enable an upload route or release existing guards.
create table clinical_private.attachment_uploads (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id),
  patient_id uuid not null references public.patients(id),
  session_id uuid not null,
  guard_id uuid not null references public.clinical_edit_guards(id),
  generation bigint not null,
  actor_id uuid not null references public.profiles(id),
  operation_key uuid not null,
  payload_hash bytea not null,
  storage_path text not null unique,
  original_name text not null,
  mime text not null,
  size_bytes integer not null,
  sha256 text not null,
  category text not null,
  patient_visible boolean not null,
  status text not null default 'pending' check(status in ('pending','abandoned','committed')),
  created_at timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id),
  resolution_reason text,
  unique(session_id,actor_id,operation_key),
  foreign key(session_id,patient_id) references public.clinical_sessions(id,patient_id),
  check ((status='pending' and resolved_at is null and resolved_by is null and resolution_reason is null)
      or (status='abandoned' and resolved_at is not null and resolved_by is not null and nullif(trim(resolution_reason),'') is not null)
      or status='committed')
);
alter table clinical_private.attachment_uploads enable row level security;
revoke all on clinical_private.attachment_uploads from public,anon,authenticated,service_role;

create function clinical_private.block_pending_attachment_resolution() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.state='resolved' and old.state<>'resolved' and exists
    (select 1 from clinical_private.attachment_uploads where guard_id=old.id and status='pending') then
    raise exception 'ATTACHMENT_PENDING';
  end if;
  return new;
end $$;
revoke all on function clinical_private.block_pending_attachment_resolution() from public,anon,authenticated,service_role;
create trigger aa_pending_attachment_resolution before update of state on public.clinical_edit_guards
  for each row execute function clinical_private.block_pending_attachment_resolution();

create function public.clinical_attachment_reserve(p_session uuid,p_patient uuid,p_guard uuid,p_generation bigint,p_key uuid,
  p_name text,p_mime text,p_size integer,p_sha256 text,p_category text,p_visible boolean,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions; g public.clinical_edit_guards; u clinical_private.attachment_uploads;
  h bytea; ext text; new_id uuid:=gen_random_uuid();
begin
  s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);
  if p_guard is null or p_generation is null or p_key is null or p_name is null or char_length(p_name) not between 1 and 240
    or p_size is null or p_size not between 1 and 3145728 or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_visible is null or p_category not in ('radiograph','history','surgical_contract','image','document','audio') or p_category is null
    then raise exception 'ATTACHMENT_INVALID'; end if;
  ext:=case p_mime when 'application/pdf' then 'pdf' when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
    when 'image/webp' then 'webp' when 'audio/webm' then 'webm' when 'audio/mp4' then 'm4a'
    when 'audio/mpeg' then 'mp3' when 'audio/ogg' then 'ogg' when 'audio/wav' then 'wav' else null end;
  if ext is null or ((p_mime like 'audio/%') is distinct from (p_category='audio')) then raise exception 'ATTACHMENT_INVALID'; end if;
  h:=sha256(convert_to(jsonb_build_array(p_session,p_patient,p_guard,p_generation,p_key,p_name,p_mime,p_size,p_sha256,p_category,p_visible,p_reason)::text,'UTF8'));
  select * into u from clinical_private.attachment_uploads where session_id=s.id and actor_id=auth.uid() and operation_key=p_key;
  if found then
    if u.payload_hash<>h then raise exception 'ATTACHMENT_KEY_CONFLICT'; end if;
    return jsonb_build_object('uploadId',u.id,'status',u.status,'path',u.storage_path);
  end if;
  select * into g from public.clinical_edit_guards where id=p_guard and session_id=s.id and patient_id=p_patient for update;
  if not found or g.actor_id<>auth.uid() then raise exception 'ATTACHMENT_FORBIDDEN'; end if;
  if g.generation<>p_generation or g.state<>'editing' or g.operation_key is not null then raise exception 'ATTACHMENT_EDITOR_INVALIDATED'; end if;
  insert into clinical_private.attachment_uploads(id,clinic_id,patient_id,session_id,guard_id,generation,actor_id,operation_key,payload_hash,
    storage_path,original_name,mime,size_bytes,sha256,category,patient_visible)
  values(new_id,s.clinic_id,p_patient,s.id,g.id,p_generation,auth.uid(),p_key,h,
    s.clinic_id::text||'/'||p_patient::text||'/'||new_id::text||'.'||ext,p_name,p_mime,p_size,p_sha256,p_category,p_visible)
  returning * into u;
  return jsonb_build_object('uploadId',u.id,'status',u.status,'path',u.storage_path);
end $$;

create function public.clinical_attachment_abandon(p_session uuid,p_patient uuid,p_upload uuid,p_reason text,p_warning_ack boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions; u clinical_private.attachment_uploads; g public.clinical_edit_guards; role_value text;
begin
  s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);
  if p_upload is null or nullif(trim(p_reason),'') is null or char_length(p_reason)>500 or p_warning_ack is distinct from true then raise exception 'ATTACHMENT_REASON_REQUIRED'; end if;
  select * into u from clinical_private.attachment_uploads where id=p_upload and session_id=s.id and patient_id=p_patient;
  if not found then raise exception 'ATTACHMENT_FORBIDDEN'; end if;
  select * into g from public.clinical_edit_guards where id=u.guard_id for update;
  select role::text into role_value from public.clinic_members where clinic_id=s.clinic_id and user_id=auth.uid() and active;
  if (u.actor_id=auth.uid() or role_value='clinic_admin') is not true then raise exception 'ATTACHMENT_FORBIDDEN'; end if;
  select * into u from clinical_private.attachment_uploads where id=p_upload for update;
  if u.status='abandoned' then
    if u.resolved_by<>auth.uid() or u.resolution_reason<>trim(p_reason) then raise exception 'ATTACHMENT_KEY_CONFLICT'; end if;
    return jsonb_build_object('uploadId',u.id,'status',u.status);
  end if;
  if u.status<>'pending' or g.state='resolved' or g.generation<>u.generation then raise exception 'ATTACHMENT_EDITOR_INVALIDATED'; end if;
  update clinical_private.attachment_uploads set status='abandoned',resolved_at=clock_timestamp(),resolved_by=auth.uid(),resolution_reason=trim(p_reason) where id=u.id;
  return jsonb_build_object('uploadId',u.id,'status','abandoned');
end $$;
revoke all on function public.clinical_attachment_reserve(uuid,uuid,uuid,bigint,uuid,text,text,integer,text,text,boolean,text),public.clinical_attachment_abandon(uuid,uuid,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.clinical_attachment_reserve(uuid,uuid,uuid,bigint,uuid,text,text,integer,text,text,boolean,text),public.clinical_attachment_abandon(uuid,uuid,uuid,text,boolean) to authenticated;
