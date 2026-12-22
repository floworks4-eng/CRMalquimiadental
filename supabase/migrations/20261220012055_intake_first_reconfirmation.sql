-- A declaration received before rescheduling may be reconfirmed even if it had
-- not yet been reviewed. Keep the original event and require current identity,
-- answers and a changed appointment snapshot; never manufacture a prior review.
do $migration$
declare definition text; old_guard text := $old$if new.outcome = 'reconfirmed' and not exists(select 1 from public.patient_intake_reviews where submission_id = new.submission_id
      and version = previous and outcome in ('reviewed','reconfirmed')) then raise exception 'INVALID_RECONFIRMATION'; end if;$old$;
  new_guard text := $new$if new.outcome = 'reconfirmed' and not exists(select 1 from public.patient_intake_reviews where submission_id = new.submission_id
      and version = previous and outcome in ('reviewed','reconfirmed'))
      and not (previous = 0 and new.identity_confirmed and new.answers_reviewed and exists(select 1 from public.patient_intake_requests q
        where q.id=s.request_id and q.appointment_snapshot<>intake_private.appointment_snapshot(a))) then raise exception 'INVALID_RECONFIRMATION'; end if;$new$;
begin
  select pg_get_functiondef('intake_private.validate_record()'::regprocedure) into definition;
  definition := replace(definition,E'\r\n',E'\n');
  if position(old_guard in definition)=0 then raise exception 'INTAKE_TRIGGER_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_guard,new_guard);
end $migration$;
