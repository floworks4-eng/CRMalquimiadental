-- No historic association is inferred or rewritten. A conflicting environment
-- must be reconciled before this index can be applied.
do $$ begin
  if exists(select 1 from clinical_private.followup_proposals where appointment_id is not null group by appointment_id having count(*)>1) then
    raise exception 'FOLLOWUP_QUOTE_CONFLICT';
  end if;
end $$;
create unique index followup_proposals_one_quote_per_appointment on clinical_private.followup_proposals(appointment_id) where appointment_id is not null;
