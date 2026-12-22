-- A separate follow-up proposal can be recorded after finishing without editing
-- the closed encounter or creating an invoice, payment, or reservation.
do $migration$
declare definition text;
  before_guard text := $old$if e.status::text<>'in_progress' or nullif(trim(p_recommendation),'') is null$old$;
  after_guard text := $new$if e.status::text not in ('in_progress','finished') or nullif(trim(p_recommendation),'') is null$new$;
begin
  select pg_get_functiondef('public.followup_propose(uuid,uuid,text,uuid)'::regprocedure) into definition;
  if position(before_guard in definition)=0 then raise exception 'FOLLOWUP_MIGRATION_MISMATCH'; end if;
  execute replace(definition,before_guard,after_guard);
end $migration$;
