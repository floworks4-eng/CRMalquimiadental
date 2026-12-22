-- Task 5. Dormant by default. No UI, public HTTP routes, start/finish-care replacement or shared deployment.
create schema clinical_private;
revoke all on schema clinical_private from public,anon,authenticated,service_role;
create table clinical_private.runtime(singleton boolean primary key default true check(singleton),enabled boolean not null default false);
insert into clinical_private.runtime values(true,false);
create table clinical_private.session_revisions(session_id uuid primary key references public.clinical_sessions(id),revision bigint not null default 1);
create table clinical_private.legacy_revisions(patient_id uuid primary key references public.patients(id) on delete cascade,revision bigint not null default 0);
create table clinical_private.editor_registrations(
  session_id uuid not null,actor_id uuid not null,operation_key uuid not null,payload_hash bytea not null,guard_id uuid not null references public.clinical_edit_guards(id),
  primary key(session_id,actor_id,operation_key)
);
create table clinical_private.editor_resolutions(
  guard_id uuid primary key references public.clinical_edit_guards(id),operation_key uuid not null,actor_id uuid not null,
  payload_hash bytea not null,result jsonb not null,created_at timestamptz not null default clock_timestamp()
);

create table public.clinical_observation_saves(
  id uuid primary key default gen_random_uuid(),clinic_id uuid not null,patient_id uuid not null,session_id uuid not null,
  guard_id uuid not null unique references public.clinical_edit_guards(id),generation bigint not null,
  operation_key uuid not null,actor_id uuid not null references public.profiles(id),payload_hash bytea not null check(octet_length(payload_hash)=32),
  message_id uuid unique,change_count integer not null check(change_count between 0 and 52),
  session_revision bigint not null,intervention_reason text check(char_length(intervention_reason)<=500),created_at timestamptz not null default clock_timestamp(),
  unique(session_id,operation_key),unique(id,patient_id,session_id),
  foreign key(session_id,patient_id) references public.clinical_sessions(id,patient_id),
  foreign key(patient_id,clinic_id) references public.patients(id,clinic_id)
);
alter table public.clinical_messages add column observation_save_id uuid unique
  references public.clinical_observation_saves(id) deferrable initially deferred;
alter table public.clinical_observation_saves add foreign key(message_id) references public.clinical_messages(id) deferrable initially deferred;

create table public.clinical_tooth_heads(
  patient_id uuid not null,clinic_id uuid not null,tooth_fdi integer not null,revision bigint not null check(revision>0),
  state jsonb not null check(jsonb_typeof(state)='object'),legacy_conflict boolean not null default false,
  last_save_id uuid not null references public.clinical_observation_saves(id) deferrable initially deferred,
  primary key(patient_id,tooth_fdi),foreign key(patient_id,clinic_id) references public.patients(id,clinic_id)
);
create table public.clinical_tooth_events(
  id uuid primary key default gen_random_uuid(),save_id uuid not null,clinic_id uuid not null,patient_id uuid not null,session_id uuid not null,
  encounter_id uuid not null references public.encounters(id),tooth_fdi integer not null,action text not null check(action in ('set','clear')),
  revision bigint not null,actor_id uuid not null references public.profiles(id),
  before_state jsonb not null,after_state jsonb not null,created_at timestamptz not null default clock_timestamp(),
  unique(patient_id,tooth_fdi,revision),
  foreign key(save_id,patient_id,session_id) references public.clinical_observation_saves(id,patient_id,session_id) deferrable initially deferred,
  foreign key(patient_id,clinic_id) references public.patients(id,clinic_id)
);
create index clinical_tooth_events_session on public.clinical_tooth_events(session_id,created_at,id);

create function clinical_private.enabled() returns void language plpgsql security definer set search_path='' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found then raise exception 'OBS_DISABLED'; end if;
end $$;
create function clinical_private.lock_context(p_session uuid,p_patient uuid,p_write boolean,p_reason text)
returns public.clinical_sessions language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;e public.encounters;a public.appointments;r text;
begin
  perform clinical_private.enabled();
  select * into s from public.clinical_sessions where id=p_session and patient_id=p_patient;
  if not found or s.encounter_id is null then raise exception 'OBS_FORBIDDEN'; end if;
  select * into e from public.encounters where id=s.encounter_id;
  select role::text into r from public.clinic_members where clinic_id=s.clinic_id and user_id=auth.uid() and active for share;
  if r is null or r not in ('clinic_admin','dentist') or (r='dentist' and e.dentist_id<>auth.uid()) then raise exception 'OBS_FORBIDDEN'; end if;
  if p_write and r='clinic_admin' and e.dentist_id<>auth.uid() and nullif(trim(p_reason),'') is null then raise exception 'OBS_REASON_REQUIRED'; end if;
  if char_length(p_reason)>500 then raise exception 'OBS_INVALID'; end if;
  perform 1 from public.patients where id=p_patient for update;
  select * into a from public.appointments where id=e.appointment_id for update;
  select * into e from public.encounters where id=s.encounter_id for update;
  select * into s from public.clinical_sessions where id=p_session for update;
  if (e.patient_id,e.clinic_id,a.patient_id,a.clinic_id,a.dentist_id) is distinct from
    (s.patient_id,s.clinic_id,s.patient_id,s.clinic_id,e.dentist_id) or (r='dentist' and e.dentist_id<>auth.uid()) then raise exception 'OBS_FORBIDDEN'; end if;
  if p_write and (s.status<>'open' or e.status::text<>'in_progress' or a.status::text<>'in_progress') then raise exception 'OBS_SESSION_CLOSED'; end if;
  if p_write and exists(select 1 from public.clinical_sessions where patient_id=p_patient and status='open' and id<>p_session) then raise exception 'OBS_MULTIPLE_SESSIONS'; end if;
  if p_write and exists(select 1 from public.patients where id=p_patient and (status='inactive' or archived_at is not null)) then raise exception 'OBS_FORBIDDEN'; end if;
  return s;
end $$;
create function clinical_private.current_tooth(p_patient uuid,p_tooth integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare h public.clinical_tooth_heads;v jsonb;
begin
  select * into h from public.clinical_tooth_heads where patient_id=p_patient and tooth_fdi=p_tooth;
  if found then return h.state||jsonb_build_object('revision',h.revision,'legacyConflict',h.legacy_conflict); end if;
  -- A direct-chart deletion is not permission to fall back to an old encounter finding.
  if not exists(select 1 from public.patient_tooth_states where patient_id=p_patient and tooth_fdi=p_tooth)
    and exists(select 1 from public.audit_log where patient_id=p_patient and entity_type='patient_tooth_states'
      and action='patient_tooth_states.delete' and "before"->>'tooth_fdi'=p_tooth::text) then
    return jsonb_build_object('kind','unrecorded','condition',null,'surfaces','[]'::jsonb,'notes',null,'origin','legacy_clear','revision',0,'legacyConflict',false);
  end if;
  select candidate into v from (
    select jsonb_build_object('kind',case when condition::text='sano' then 'healthy' else 'marked' end,
      'condition',condition,'surfaces',surfaces,'notes',notes,'origin','legacy_direct') candidate,updated_at at,3 priority
      from public.patient_tooth_states where patient_id=p_patient and tooth_fdi=p_tooth
    union all
    select jsonb_build_object('kind',case when condition::text='sano' then 'healthy' else 'marked' end,
      'condition',condition,'surfaces',surfaces,'notes',notes,'origin','legacy_finding'),recorded_at,2
      from public.tooth_findings where patient_id=p_patient and tooth_fdi=p_tooth
    union all
    select jsonb_build_object('kind','unrecorded','condition',null,'surfaces','[]'::jsonb,'notes',null,'origin','legacy_clear'),at,4
      from public.audit_log where patient_id=p_patient and entity_type='patient_tooth_states'
        and action='patient_tooth_states.delete' and "before"->>'tooth_fdi'=p_tooth::text
  ) candidates order by at desc,priority desc limit 1;
  return coalesce(v,jsonb_build_object('kind','unrecorded','condition',null,'surfaces','[]'::jsonb,'notes',null,'origin','unknown'))
    ||jsonb_build_object('revision',0,'legacyConflict',false);
end $$;
create function clinical_private.legacy_dental_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare x record;
begin
  for x in select distinct (v->>'patient_id')::uuid patient,(v->>'tooth_fdi')::integer tooth
    from jsonb_array_elements(case when tg_op='INSERT' then jsonb_build_array(to_jsonb(new)) when tg_op='DELETE' then jsonb_build_array(to_jsonb(old))
      else jsonb_build_array(to_jsonb(old),to_jsonb(new)) end) v order by patient,tooth loop
    perform 1 from public.patients where id=x.patient for update;
    if not found then continue; end if;
    insert into clinical_private.legacy_revisions values(x.patient,1) on conflict(patient_id) do update set revision=legacy_revisions.revision+1;
    update public.clinical_tooth_heads set revision=revision+1,legacy_conflict=true where patient_id=x.patient and tooth_fdi=x.tooth;
  end loop;
  return null;
end $$;
create trigger observe_legacy_dental after insert or update or delete on public.patient_tooth_states for each row execute function clinical_private.legacy_dental_changed();
create trigger observe_legacy_findings after insert or update or delete on public.tooth_findings for each row execute function clinical_private.legacy_dental_changed();
create function clinical_private.legacy_note_changed() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into clinical_private.session_revisions values(new.session_id,2) on conflict(session_id) do update set revision=session_revisions.revision+1;
  return null;
end $$;
create trigger observe_legacy_note after insert on public.clinical_messages for each row when(new.observation_save_id is null)
  execute function clinical_private.legacy_note_changed();

create function clinical_private.audit_metadata() returns trigger language plpgsql security definer set search_path='' as $$
declare v jsonb:=to_jsonb(new);
begin
  insert into public.audit_log(clinic_id,actor_id,actor_role,action,entity_type,entity_id,patient_id,"after")
  values((v->>'clinic_id')::uuid,auth.uid(),public.role_in((v->>'clinic_id')::uuid),tg_table_name||'.'||lower(tg_op),tg_table_name,(v->>'id')::uuid,
    (v->>'patient_id')::uuid,jsonb_strip_nulls(jsonb_build_object('saveId',coalesce(v->>'save_id',v->>'observation_save_id'),'sessionId',v->>'session_id',
      'tooth',v->'tooth_fdi','revision',v->'revision','actor',v->>'actor_id')));
  return null;
end $$;
drop trigger audit_clinical_messages on public.clinical_messages;
create trigger audit_clinical_messages after insert or update on public.clinical_messages for each row when(new.observation_save_id is null) execute function public.audit_row();
create trigger audit_observation_messages after insert or update on public.clinical_messages for each row when(new.observation_save_id is not null) execute function clinical_private.audit_metadata();

create function public.clinical_observation_context(p_session uuid,p_patient uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;states jsonb;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  insert into clinical_private.session_revisions values(s.id,1) on conflict do nothing;
  insert into clinical_private.legacy_revisions values(p_patient,0) on conflict do nothing;
  select jsonb_agg(jsonb_build_object('tooth',tooth,'state',clinical_private.current_tooth(p_patient,tooth)) order by tooth) into states
    from generate_series(11,85) tooth where tooth between 11 and 18 or tooth between 21 and 28 or tooth between 31 and 38 or tooth between 41 and 48
      or tooth between 51 and 55 or tooth between 61 and 65 or tooth between 71 and 75 or tooth between 81 and 85;
  return jsonb_build_object('sessionRevision',(select revision from clinical_private.session_revisions where session_id=s.id),
    'legacyRevision',(select revision from clinical_private.legacy_revisions where patient_id=p_patient),'teeth',states);
end $$;
create function public.clinical_editor_open(p_session uuid,p_patient uuid,p_editor uuid,p_key uuid,p_expected_revision bigint,p_expected_legacy bigint,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;h bytea;g public.clinical_edit_guards;registered clinical_private.editor_registrations;
begin
  s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);
  if p_editor is null or p_key is null or p_expected_revision is null or p_expected_legacy is null then raise exception 'OBS_INVALID'; end if;
  h:=sha256(convert_to(jsonb_build_array(p_session,p_patient,p_editor,p_expected_revision,p_expected_legacy,p_reason)::text,'UTF8'));
  select * into registered from clinical_private.editor_registrations where session_id=s.id and actor_id=auth.uid() and operation_key=p_key;
  if found then
    if registered.payload_hash<>h then raise exception 'OBS_KEY_CONFLICT'; end if;
    select * into g from public.clinical_edit_guards where id=registered.guard_id;
  else
    insert into clinical_private.session_revisions values(s.id,1) on conflict do nothing;
    insert into clinical_private.legacy_revisions values(p_patient,0) on conflict do nothing;
    if p_expected_revision<>(select revision from clinical_private.session_revisions where session_id=s.id)
      or p_expected_legacy<>(select revision from clinical_private.legacy_revisions where patient_id=p_patient) then raise exception 'OBS_REVISION_CONFLICT'; end if;
    if exists(select 1 from public.clinical_edit_guards where session_id=s.id and editor_id=p_editor) then raise exception 'OBS_EDITOR_CONFLICT'; end if;
    insert into public.clinical_edit_guards(clinic_id,patient_id,session_id,editor_id,actor_id,base_revision,intervention_reason)
      values(s.clinic_id,p_patient,s.id,p_editor,auth.uid(),p_expected_revision,p_reason) returning * into g;
    insert into clinical_private.editor_registrations values(s.id,auth.uid(),p_key,h,g.id);
  end if;
  return jsonb_build_object('guardId',g.id,'generation',g.generation,'state',g.state,'sessionRevision',g.base_revision);
end $$;

create function public.clinical_observations_save(p_session uuid,p_patient uuid,p_guard uuid,p_generation bigint,p_expected_revision bigint,
  p_expected_legacy bigint,p_key uuid,p_note text,p_changes jsonb,p_reason text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;g public.clinical_edit_guards;saved public.clinical_observation_saves;
  h bytea;sid uuid:=gen_random_uuid();mid uuid;item jsonb;tooth integer;before_value jsonb;after_value jsonb;next_revision bigint;surfaces text[];condition_value text;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  h:=sha256(convert_to(jsonb_build_array(p_session,p_patient,p_guard,p_generation,p_expected_revision,p_expected_legacy,p_key,p_note,p_changes,p_reason)::text,'UTF8'));
  select * into saved from public.clinical_observation_saves where session_id=s.id and operation_key=p_key;
  if found then
    if saved.actor_id<>auth.uid() or saved.payload_hash<>h then raise exception 'OBS_KEY_CONFLICT'; end if;
    return jsonb_build_object('receipt',saved.id,'sessionRevision',saved.session_revision,'messageId',saved.message_id,'changeCount',saved.change_count);
  end if;
  s:=clinical_private.lock_context(p_session,p_patient,true,p_reason);
  select * into g from public.clinical_edit_guards where id=p_guard and session_id=s.id and patient_id=p_patient for update;
  if not found or g.actor_id<>auth.uid() then raise exception 'OBS_EDITOR_FORBIDDEN'; end if;
  if g.generation is distinct from p_generation or g.state<>'editing' or g.operation_key is not null then raise exception 'OBS_EDITOR_INVALIDATED'; end if;
  if p_key is null or p_expected_revision is null or p_expected_legacy is null or jsonb_typeof(p_changes) is distinct from 'array'
    or jsonb_array_length(p_changes)>52 or octet_length(p_changes::text)>64000 or char_length(p_note)>12000
    or (p_note is not null and nullif(trim(p_note),'') is null)
    or (p_note is null and jsonb_array_length(p_changes)=0) then raise exception 'OBS_INVALID'; end if;
  if g.base_revision<>p_expected_revision or p_expected_revision<>(select revision from clinical_private.session_revisions where session_id=s.id)
    or p_expected_legacy<>(select revision from clinical_private.legacy_revisions where patient_id=p_patient) then raise exception 'OBS_REVISION_CONFLICT'; end if;
  if (select count(*) from jsonb_array_elements(p_changes))<>(select count(distinct v->>'tooth') from jsonb_array_elements(p_changes) v) then raise exception 'OBS_INVALID'; end if;
  update public.clinical_edit_guards set state='saving',operation_key=p_key where id=g.id;
  if p_note is not null then
    mid:=gen_random_uuid();
    insert into public.clinical_messages(id,clinic_id,patient_id,session_id,body,created_by,observation_save_id)
      values(mid,s.clinic_id,p_patient,s.id,p_note,auth.uid(),sid);
  end if;
  for item in select v from jsonb_array_elements(p_changes) v order by v->>'tooth' loop
    if jsonb_typeof(item) is distinct from 'object' then raise exception 'OBS_INVALID'; end if;
    if exists(select 1 from jsonb_object_keys(item) k where k not in ('tooth','action','expectedRevision','condition','surfaces','notes'))
      or jsonb_typeof(item->'tooth') is distinct from 'number' or (item->>'tooth')::numeric<>trunc((item->>'tooth')::numeric)
      or (item->>'tooth')::numeric not between 11 and 85
      or jsonb_typeof(item->'expectedRevision') is distinct from 'number' or (item->>'expectedRevision')::numeric<0
      or (item->>'expectedRevision')::numeric>9223372036854775807
      or (item->>'expectedRevision')::numeric<>trunc((item->>'expectedRevision')::numeric)
      or item->>'action' is null or item->>'action' not in ('set','clear') then raise exception 'OBS_INVALID'; end if;
    tooth:=(item->>'tooth')::integer;
    if not (tooth between 11 and 18 or tooth between 21 and 28 or tooth between 31 and 38 or tooth between 41 and 48
      or tooth between 51 and 55 or tooth between 61 and 65 or tooth between 71 and 75 or tooth between 81 and 85) then raise exception 'OBS_INVALID'; end if;
    before_value:=clinical_private.current_tooth(p_patient,tooth);
    if (before_value->>'legacyConflict')::boolean then raise exception 'OBS_LEGACY_CONFLICT'; end if;
    if (item->>'expectedRevision')::bigint<>(before_value->>'revision')::bigint then raise exception 'OBS_REVISION_CONFLICT'; end if;
    next_revision:=(before_value->>'revision')::bigint+1;
    if item->>'action'='clear' then
      if item ?| array['condition','surfaces','notes'] then raise exception 'OBS_INVALID'; end if;
      after_value:=jsonb_build_object('kind','unrecorded','condition',null,'surfaces','[]'::jsonb,'notes',null,'origin','session');
    else
      condition_value:=item->>'condition';
      if jsonb_typeof(item->'condition') is distinct from 'string' or not(condition_value=any(enum_range(null::public.tooth_condition)::text[]))
        or jsonb_typeof(item->'surfaces') is distinct from 'array' or jsonb_array_length(item->'surfaces')>6
        or (item->'notes' is not null and jsonb_typeof(item->'notes') not in ('string','null')) or char_length(item->>'notes')>2000 then raise exception 'OBS_INVALID'; end if;
      if exists(select 1 from jsonb_array_elements(item->'surfaces') v where jsonb_typeof(v)<>'string' or v#>>'{}' not in ('M','D','V','L','O','I')) then raise exception 'OBS_INVALID'; end if;
      select coalesce(array_agg(v order by v),'{}'::text[]) into surfaces from jsonb_array_elements_text(item->'surfaces') v;
      if cardinality(surfaces)<>(select count(distinct v) from unnest(surfaces) v) or (condition_value='sano' and cardinality(surfaces)>0) then raise exception 'OBS_INVALID'; end if;
      after_value:=jsonb_build_object('kind',case when condition_value='sano' then 'healthy' else 'marked' end,'condition',condition_value,'surfaces',surfaces,'notes',item->>'notes','origin','session');
    end if;
    insert into public.clinical_tooth_events(save_id,clinic_id,patient_id,session_id,encounter_id,tooth_fdi,action,revision,actor_id,before_state,after_state)
      values(sid,s.clinic_id,p_patient,s.id,s.encounter_id,tooth,item->>'action',next_revision,auth.uid(),before_value,after_value);
    insert into public.clinical_tooth_heads(patient_id,clinic_id,tooth_fdi,revision,state,last_save_id)
      values(p_patient,s.clinic_id,tooth,next_revision,after_value,sid)
      on conflict(patient_id,tooth_fdi) do update set revision=excluded.revision,state=excluded.state,last_save_id=excluded.last_save_id;
  end loop;
  update clinical_private.session_revisions set revision=revision+1 where session_id=s.id;
  insert into public.clinical_observation_saves(id,clinic_id,patient_id,session_id,guard_id,generation,operation_key,actor_id,payload_hash,message_id,change_count,session_revision,intervention_reason)
    values(sid,s.clinic_id,p_patient,s.id,g.id,p_generation,p_key,auth.uid(),h,mid,jsonb_array_length(p_changes),p_expected_revision+1,p_reason);
  set constraints all immediate;
  return jsonb_build_object('receipt',sid,'sessionRevision',p_expected_revision+1,'messageId',mid,'changeCount',jsonb_array_length(p_changes));
exception when others then
  if sqlerrm=any(array['OBS_DISABLED','OBS_FORBIDDEN','OBS_REASON_REQUIRED','OBS_SESSION_CLOSED','OBS_MULTIPLE_SESSIONS','OBS_KEY_CONFLICT','OBS_EDITOR_FORBIDDEN','OBS_EDITOR_INVALIDATED','OBS_INVALID','OBS_REVISION_CONFLICT','OBS_LEGACY_CONFLICT']) then
    raise exception using message=sqlerrm,detail='',hint='';
  end if;
  raise exception 'OBS_STORAGE_FAILURE' using detail='',hint='';
end $$;

create function public.clinical_observation_receipt(p_session uuid,p_patient uuid,p_guard uuid,p_key uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;r public.clinical_observation_saves;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  select * into r from public.clinical_observation_saves where session_id=s.id and guard_id=p_guard and operation_key=p_key;
  if not found then return jsonb_build_object('state','not_committed'); end if;
  return jsonb_build_object('state','committed','receipt',r.id,'sessionRevision',r.session_revision,'messageId',r.message_id,'changeCount',r.change_count);
end $$;
create function public.clinical_editor_status(p_session uuid,p_patient uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;result jsonb;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  select coalesce(jsonb_agg(jsonb_build_object('guardId',g.id,'editorId',g.editor_id,'actorId',g.actor_id,'generation',g.generation,
    'state',g.state,'saveKey',g.operation_key,'receipt',r.id,'resolution',g.resolution) order by g.created_at,g.id),'[]'::jsonb)
    into result from public.clinical_edit_guards g left join public.clinical_observation_saves r on r.guard_id=g.id where g.session_id=s.id;
  return result;
end $$;
create function public.clinical_editor_resolve(p_session uuid,p_patient uuid,p_guard uuid,p_generation bigint,p_action text,p_save_key uuid,
  p_key uuid,p_reason text,p_warning_ack boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.clinical_sessions;g public.clinical_edit_guards;r public.clinical_observation_saves;done clinical_private.editor_resolutions;h bytea;result jsonb;
begin
  s:=clinical_private.lock_context(p_session,p_patient,false,null);
  if nullif(trim(p_reason),'') is null or char_length(p_reason)>500 then raise exception 'OBS_REASON_REQUIRED'; end if;
  if p_key is null or p_generation is null or p_action is null or p_action not in ('confirm_saved','abandon') then raise exception 'OBS_INVALID'; end if;
  h:=sha256(convert_to(jsonb_build_array(p_session,p_patient,p_guard,p_generation,p_action,p_save_key,p_key,p_reason,p_warning_ack)::text,'UTF8'));
  select * into done from clinical_private.editor_resolutions where guard_id=p_guard;
  if found then
    if done.actor_id<>auth.uid() or done.operation_key<>p_key or done.payload_hash<>h then raise exception 'OBS_KEY_CONFLICT'; end if;
    return done.result;
  end if;
  select * into g from public.clinical_edit_guards where id=p_guard and session_id=s.id and patient_id=p_patient for update;
  if not found then raise exception 'OBS_EDITOR_FORBIDDEN'; end if;
  if g.generation<>p_generation or g.state='resolved' then raise exception 'OBS_EDITOR_INVALIDATED'; end if;
  select * into r from public.clinical_observation_saves where guard_id=g.id;
  if p_action='abandon' and r.id is not null then raise exception 'OBS_ALREADY_COMMITTED'; end if;
  if p_action='abandon' and p_warning_ack is distinct from true then raise exception 'OBS_WARNING_REQUIRED'; end if;
  if p_action='confirm_saved' and (r.id is null or r.operation_key is distinct from p_save_key) then raise exception 'OBS_NOT_COMMITTED'; end if;
  update public.clinical_edit_guards set state='resolved',resolved_at=clock_timestamp(),resolved_by=auth.uid(),
    resolution=case when p_action='abandon' then 'abandoned' else 'saved' end,resolution_reason=p_reason,
    abandonment_acknowledged=(p_action='abandon') where id=g.id returning * into g;
  result:=jsonb_build_object('guardId',g.id,'generation',g.generation,'state','resolved','resolution',g.resolution,'receipt',r.id);
  insert into clinical_private.editor_resolutions values(g.id,p_key,auth.uid(),h,result,clock_timestamp());
  return result;
end $$;

create function clinical_private.check_save_complete() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.message_id is not null and not exists(select 1 from public.clinical_messages where id=new.message_id and observation_save_id=new.id
    and session_id=new.session_id and patient_id=new.patient_id and created_by=new.actor_id) then raise exception 'OBS_INCOMPLETE_SAVE'; end if;
  if (select count(*) from public.clinical_tooth_events where save_id=new.id)<>new.change_count then raise exception 'OBS_INCOMPLETE_SAVE'; end if;
  return null;
end $$;
create constraint trigger clinical_save_complete after insert on public.clinical_observation_saves
  deferrable initially deferred for each row execute function clinical_private.check_save_complete();

-- Evidence is append-only. Only RPC owners can update projections/metadata; no new direct staff writes.
do $$ declare t text; begin
  foreach t in array array['clinical_observation_saves','clinical_tooth_heads','clinical_tooth_events'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy clinical_read on public.%I for select to authenticated using(public.can_read_clinical(patient_id))',t);
    if t<>'clinical_tooth_heads' then
      execute format('create trigger clinical_evidence_immutable before update or delete on public.%I for each row execute function intake_private.immutable_record()',t);
      execute format('create trigger clinical_metadata_audit after insert on public.%I for each row execute function clinical_private.audit_metadata()',t);
    end if;
  end loop;
end $$;
alter table clinical_private.runtime enable row level security;
alter table clinical_private.session_revisions enable row level security;
alter table clinical_private.legacy_revisions enable row level security;
alter table clinical_private.editor_registrations enable row level security;
alter table clinical_private.editor_resolutions enable row level security;
revoke all on all tables in schema clinical_private from public,anon,authenticated,service_role;
revoke all on all functions in schema clinical_private from public,anon,authenticated,service_role;
revoke all on function public.clinical_observation_context(uuid,uuid),public.clinical_editor_open(uuid,uuid,uuid,uuid,bigint,bigint,text),
  public.clinical_observations_save(uuid,uuid,uuid,bigint,bigint,bigint,uuid,text,jsonb,text),public.clinical_observation_receipt(uuid,uuid,uuid,uuid),
  public.clinical_editor_resolve(uuid,uuid,uuid,bigint,text,uuid,uuid,text,boolean) from public,anon,authenticated,service_role;
revoke all on function public.clinical_editor_status(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.clinical_observation_context(uuid,uuid),public.clinical_editor_open(uuid,uuid,uuid,uuid,bigint,bigint,text),
  public.clinical_observations_save(uuid,uuid,uuid,bigint,bigint,bigint,uuid,text,jsonb,text),public.clinical_observation_receipt(uuid,uuid,uuid,uuid),
  public.clinical_editor_resolve(uuid,uuid,uuid,bigint,text,uuid,uuid,text,boolean) to authenticated;
grant execute on function public.clinical_editor_status(uuid,uuid) to authenticated;
