-- Flag declared combinations for human review; never rewrite the answers.
create function intake_private.validate_review_clarifications() returns trigger
language plpgsql security definer set search_path='' as $$
declare answers jsonb;
begin
  if new.outcome not in ('reviewed','reconfirmed') then return new; end if;
  select s.original_payload->'clinicalAnswers' into answers
    from public.patient_intake_submissions s where s.id=new.submission_id;
  if exists(
    select 1 from jsonb_each(answers) item
    where jsonb_typeof(item.value)='object' and item.value->>'value' in ('no','not_applicable')
      and jsonb_typeof(item.value->'detail')='string' and char_length(item.value->>'detail')>0
      and not coalesce((new.resolutions->'acknowledgments') ? item.key,false)
  ) then raise exception 'INTAKE_ACK_REQUIRED'; end if;
  if answers->'previousDentalAnesthesia'->>'value'='no' and answers->'anesthesiaReaction'->>'value'='yes'
    and (not coalesce((new.resolutions->'acknowledgments') ? 'previousDentalAnesthesia',false)
      or not coalesce((new.resolutions->'acknowledgments') ? 'anesthesiaReaction',false)) then
    raise exception 'INTAKE_ACK_REQUIRED';
  end if;
  return new;
end $$;
revoke all on function intake_private.validate_review_clarifications() from public,anon,authenticated,service_role;
create trigger zz_intake_review_clarifications before insert on public.patient_intake_reviews
  for each row execute function intake_private.validate_review_clarifications();
