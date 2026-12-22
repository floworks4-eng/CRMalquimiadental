-- Direct journal session writes bypass unified start/finish. Keep legacy behavior
-- while disabled; the guarded security-definer workflows bypass RLS as before.
create function public.clinical_legacy_journal_allowed() returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from clinical_private.runtime where singleton and enabled for share;
  return not found;
end $$;
revoke all on function public.clinical_legacy_journal_allowed() from public, anon, authenticated, service_role;
grant execute on function public.clinical_legacy_journal_allowed() to authenticated;

alter policy clinical_sessions_insert on public.clinical_sessions
  with check (public.can_read_clinical(patient_id) and created_by = (select auth.uid())
    and (select public.clinical_legacy_journal_allowed()));
alter policy clinical_sessions_close on public.clinical_sessions
  using (public.can_read_clinical(patient_id) and (select public.clinical_legacy_journal_allowed()))
  with check (public.can_read_clinical(patient_id) and (select public.clinical_legacy_journal_allowed()));

-- Session attachments have no registered pending-upload protocol yet.
alter trigger guard_legacy_message on public.clinical_messages rename to aa_guard_legacy_message;
create trigger aa_guard_legacy_session_attachment before insert on public.patient_files
  for each row when (new.session_id is not null)
  execute function clinical_private.reject_legacy_clinical_write();
