-- Only the immediately preceding version is shown. Legacy structures remain
-- distinct; empty historical arrays are never interpreted as negative answers.
create function intake_private.review_previous_context(p_submission uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('version',previous.version,'source',previous.source::text,'submittedAt',previous.submitted_at,
    'formVersion',f.version,'definition',f.definition->'clinicalFields','answers',previous.declared_answers,
    'legacy',case when previous.intake_submission_id is null then jsonb_build_object(
      'allergies',previous.allergies,'allergyOther',previous.allergy_other,'conditions',previous.conditions,
      'medications',previous.medications,'reason',previous.reason,'pregnancy',previous.pregnancy,
      'anticoagulants',previous.anticoagulants,'notes',previous.notes) else null end)
  from public.patient_intake_submissions current_submission
  join public.anamnesis_versions current_version on current_version.id=current_submission.anamnesis_id
  join lateral (select a.* from public.anamnesis_versions a
    where a.patient_id=current_submission.patient_id and a.clinic_id=current_submission.clinic_id
      and a.version<current_version.version order by a.version desc limit 1) previous on true
  left join public.patient_intake_submissions old_submission on old_submission.id=previous.intake_submission_id
  left join public.patient_intake_form_versions f on f.id=old_submission.form_version_id
  where current_submission.id=p_submission
$$;
revoke all on function intake_private.review_previous_context(uuid) from public,anon,authenticated,service_role;

-- Compare only present, non-null values whose exact field definitions match.
-- A difference is a request for human review, not a clinical interpretation.
create function intake_private.review_changed_keys(p_submission uuid)
returns setof text language sql stable security definer set search_path='' as $$
  select field.key from public.patient_intake_submissions s
  join public.patient_intake_form_versions f on f.id=s.form_version_id
  cross join lateral jsonb_each(f.definition->'clinicalFields') field
  cross join lateral (select intake_private.review_previous_context(s.id) as data) previous
  where s.id=p_submission and previous.data->'definition'->field.key=field.value
    and nullif(previous.data->'answers'->field.key,'null'::jsonb) is not null
    and nullif(s.original_payload->'clinicalAnswers'->field.key,'null'::jsonb) is not null
    and previous.data->'answers'->field.key is distinct from s.original_payload->'clinicalAnswers'->field.key
$$;
revoke all on function intake_private.review_changed_keys(uuid) from public,anon,authenticated,service_role;

-- Retain the existing authorization path and return prior information only to
-- callers already authorized to read this patient's review context.
do $migration$
declare definition text;
  old_clause constant text := $old$return jsonb_build_object($old$;
  new_clause constant text := $new$return jsonb_build_object('previous',intake_private.review_previous_context(s.id),
    'changes',coalesce((select jsonb_agg(k order by k) from intake_private.review_changed_keys(s.id) k),'[]'::jsonb),$new$;
begin
  select pg_get_functiondef('public.intake_review_context(uuid,uuid)'::regprocedure) into definition;
  if position(old_clause in definition)=0 then raise exception 'INTAKE_PREVIOUS_CONTEXT_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_clause,new_clause);
end $migration$;

create function intake_private.validate_review_history() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.outcome in ('reviewed','reconfirmed') and exists(
    select 1 from intake_private.review_changed_keys(new.submission_id) key
    where not coalesce((new.resolutions->'acknowledgments') ? key,false)
  ) then raise exception 'INTAKE_ACK_REQUIRED'; end if;
  return new;
end $$;
revoke all on function intake_private.validate_review_history() from public,anon,authenticated,service_role;
create trigger zz_intake_review_history before insert on public.patient_intake_reviews
  for each row execute function intake_private.validate_review_history();
