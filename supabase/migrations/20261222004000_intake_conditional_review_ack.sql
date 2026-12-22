-- Active conditional fields require explicit professional review, including
-- fields left unanswered. The immutable form definition determines activity.
create function intake_private.conditional_review_keys(p_submission uuid)
returns setof text language sql stable security definer set search_path='' as $$
  select field.key
  from public.patient_intake_submissions s
  join public.patient_intake_form_versions f on f.id=s.form_version_id
  cross join lateral jsonb_each(f.definition->'clinicalFields') field
  cross join lateral (select s.original_payload->'clinicalAnswers'->(field.value->'when'->>'field') as value) dependency
  where s.id=p_submission and field.value ? 'when'
    and coalesce((field.value->'when'->'values') @> jsonb_build_array(
      case when jsonb_typeof(dependency.value)='object' then dependency.value->'value' else dependency.value end),false)
$$;
revoke all on function intake_private.conditional_review_keys(uuid) from public,anon,authenticated,service_role;

-- Both existing review implementations validate acknowledgments. Expand only
-- their admissible keys to include active, unanswered conditional fields.
do $migration$
declare definition text; target regprocedure;
  old_clause constant text := $old$or exists(select 1 from jsonb_array_elements_text(p_acknowledgments) x where not ((s.original_payload->'clinicalAnswers') ? x)) then raise exception 'INTAKE_REVIEW_INVALID'; end if;$old$;
  new_clause constant text := $new$or exists(select 1 from jsonb_array_elements_text(p_acknowledgments) x where not ((s.original_payload->'clinicalAnswers') ? x) and x not in (select intake_private.conditional_review_keys(s.id))) then raise exception 'INTAKE_REVIEW_INVALID'; end if;$new$;
begin
  foreach target in array array[
    'public.intake_review_resolve(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text)'::regprocedure,
    'intake_private.intake_review_resolve_normalized(uuid,uuid,uuid,bigint,bigint,integer,integer,text,boolean,boolean,jsonb,jsonb,text,text)'::regprocedure
  ] loop
    select pg_get_functiondef(target) into definition;
    if position(old_clause in definition)=0 then raise exception 'INTAKE_CONDITIONAL_REVIEW_MIGRATION_MISMATCH'; end if;
    execute replace(definition,old_clause,new_clause);
  end loop;
end $migration$;

create function intake_private.validate_conditional_review() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.outcome in ('reviewed','reconfirmed') and exists(
    select 1 from intake_private.conditional_review_keys(new.submission_id) key
    where not coalesce((new.resolutions->'acknowledgments') ? key,false)
  ) then raise exception 'INTAKE_ACK_REQUIRED'; end if;
  return new;
end $$;
revoke all on function intake_private.validate_conditional_review() from public,anon,authenticated,service_role;
create trigger zz_intake_conditional_review before insert on public.patient_intake_reviews
  for each row execute function intake_private.validate_conditional_review();
