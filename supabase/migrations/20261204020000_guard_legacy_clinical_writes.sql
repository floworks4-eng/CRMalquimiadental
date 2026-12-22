-- Guard old clinical writers only when the unified circuit is enabled.
create function clinical_private.reject_legacy_clinical_write() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  if found then raise exception 'CLINICAL_EDITOR_REQUIRED'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function clinical_private.reject_legacy_clinical_write() from public,anon,authenticated,service_role;
create trigger guard_legacy_tooth_state before insert or update or delete on public.patient_tooth_states
  for each row execute function clinical_private.reject_legacy_clinical_write();
create trigger guard_legacy_tooth_finding before insert or update or delete on public.tooth_findings
  for each row execute function clinical_private.reject_legacy_clinical_write();
create trigger guard_legacy_message before insert on public.clinical_messages
  for each row when(new.observation_save_id is null) execute function clinical_private.reject_legacy_clinical_write();
create trigger guard_legacy_encounter_notes before update of notes,chief_complaint on public.encounters
  for each row when (old.notes is distinct from new.notes or old.chief_complaint is distinct from new.chief_complaint)
  execute function clinical_private.reject_legacy_clinical_write();
