-- Preserve the reviewed declaration used at the moment the clinical session starts.
create table clinical_private.session_initial_review (
  session_id uuid primary key references public.clinical_sessions(id),
  submission_id uuid references public.patient_intake_submissions(id),
  review_id uuid references public.patient_intake_reviews(id),
  recorded_at timestamptz not null default clock_timestamp(),
  check ((submission_id is null) = (review_id is null))
);
alter table clinical_private.session_initial_review enable row level security;
revoke all on clinical_private.session_initial_review from public,anon,authenticated,service_role;
create trigger session_initial_review_immutable before update or delete on clinical_private.session_initial_review
  for each row execute function intake_private.immutable_record();
create function clinical_private.capture_session_review() returns trigger
language plpgsql security definer set search_path='' as $$
declare submission uuid; review uuid;
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if not found or new.encounter_id is null then return null; end if;
  select id into submission from public.patient_intake_submissions where patient_id=new.patient_id and clinic_id=new.clinic_id order by received_at desc,id desc limit 1;
  if submission is not null then
    select id into review from public.patient_intake_reviews where submission_id=submission order by version desc limit 1;
    if review is null then raise exception 'INTAKE_REVIEW_REQUIRED'; end if;
  end if;
  insert into clinical_private.session_initial_review(session_id,submission_id,review_id) values(new.id,submission,review);
  return null;
end $$;
revoke all on function clinical_private.capture_session_review() from public,anon,authenticated,service_role;
create trigger capture_session_initial_review after insert on public.clinical_sessions for each row execute function clinical_private.capture_session_review();
