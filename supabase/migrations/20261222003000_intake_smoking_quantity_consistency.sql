-- Keep the server's versioned quantity rule at the persistence boundary too.
-- Historical anamneses without an intake submission remain unchanged.
create function intake_private.validate_smoking_quantity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  fields jsonb;
  quantity jsonb;
  period jsonb;
begin
  if new.intake_submission_id is null then return new; end if;
  select f.definition->'clinicalFields' into fields
    from public.patient_intake_submissions s
    join public.patient_intake_form_versions f on f.id = s.form_version_id
    where s.id = new.intake_submission_id;
  if not (fields ? 'cigaretteCount' and fields ? 'cigarettePeriod') then return new; end if;
  quantity := nullif(new.declared_answers->'cigaretteCount', 'null'::jsonb);
  period := nullif(new.declared_answers->'cigarettePeriod', 'null'::jsonb);
  if (quantity is null) <> (period is null)
     or (new.declared_answers->'smoking'->>'value' = 'yes' and quantity = '0'::jsonb) then
    raise exception 'INVALID_ANSWER_TYPE';
  end if;
  return new;
end $$;

revoke all on function intake_private.validate_smoking_quantity() from public, anon, authenticated, service_role;
create trigger zz_intake_smoking_quantity before insert or update on public.anamnesis_versions
  for each row execute function intake_private.validate_smoking_quantity();
