-- Unicode name projection is computed by the trusted application server using
-- the same function as search and ordinary patient writes. Historical rows stay
-- untouched. The old direct RPC remains available for ASCII-only name changes.
do $migration$
declare definition text; private_definition text; header text; replacement_header text;
  original_normalization constant text := $old$lower(trim(regexp_replace(regexp_replace(normalize(declared_name,NFD),U&'[\0300-\036F]','','g'),'[[:space:]]+',' ','g')))$old$;
  ascii_normalization constant text := $new$lower(trim(regexp_replace(regexp_replace(normalize(declared_name,NFD),U&'[\0300-\036F]','','g'),'[[:space:]]+',' ','g')) collate "C")$new$;
  name_line constant text := $line$declared_name:=trim(s.given_names)||' '||trim(s.family_names);$line$;
begin
  select pg_get_functiondef('public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure) into definition;
  header:=split_part(definition,E'\n',1);
  if position(original_normalization in definition)=0 or position(name_line in definition)=0 or right(header,14)<>'p_reason text)' then
    raise exception 'INTAKE_NORMALIZATION_MIGRATION_MISMATCH';
  end if;
  replacement_header:=replace(left(header,length(header)-1),'FUNCTION public.intake_review_resolve(', 'FUNCTION intake_private.intake_review_resolve_normalized(')||', p_name_normalized text)';
  private_definition:=replace(definition,header,replacement_header);
  private_definition:=replace(private_definition,original_normalization,'p_name_normalized');
  private_definition:=replace(private_definition,name_line,name_line||E'\n    '||'if p_decisions->>''name''=''apply'' and (p_name_normalized is null or char_length(p_name_normalized)>1000) then raise exception ''INTAKE_NORMALIZATION_INVALID''; end if;');
  execute private_definition;
  definition:=replace(definition,original_normalization,ascii_normalization);
  definition:=replace(definition,name_line,name_line||E'\n    '||'if p_decisions->>''name''=''apply'' and declared_name !~ ''^[ -~]+$'' then raise exception ''INTAKE_NORMALIZATION_SERVER_REQUIRED''; end if;');
  execute definition;
end $migration$;
revoke all on function intake_private.intake_review_resolve_normalized(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text) from public,anon,authenticated,service_role;

create function public.intake_review_resolve_server(p_appointment uuid,p_submission uuid,p_key uuid,p_patient_revision bigint,p_appointment_revision bigint,
  p_anamnesis_version integer,p_review_version integer,p_outcome text,p_identity_confirmed boolean,p_answers_reviewed boolean,
  p_decisions jsonb,p_acknowledgments jsonb,p_reason text,p_name_normalized text,p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare original_claims text; original_sub text; result jsonb;
begin
  if p_actor is null then raise exception 'INTAKE_FORBIDDEN'; end if;
  original_claims:=current_setting('request.jwt.claims',true);original_sub:=current_setting('request.jwt.claim.sub',true);
  perform set_config('request.jwt.claims',(coalesce(nullif(original_claims,''),'{}')::jsonb||jsonb_build_object('sub',p_actor))::text,true);
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  result:=intake_private.intake_review_resolve_normalized(p_appointment,p_submission,p_key,p_patient_revision,p_appointment_revision,
    p_anamnesis_version,p_review_version,p_outcome,p_identity_confirmed,p_answers_reviewed,p_decisions,p_acknowledgments,p_reason,p_name_normalized);
  perform set_config('request.jwt.claims',coalesce(original_claims,''),true);
  perform set_config('request.jwt.claim.sub',coalesce(original_sub,''),true);
  return result;
end $$;
revoke all on function public.intake_review_resolve_server(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.intake_review_resolve_server(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text,uuid) to service_role;
