-- A missing runtime row must never silently select the legacy start path.
-- Preserve the surrounding quote/start implementation and its privileges.
do $$
declare
  definition text;
  old_branch constant text := 'if enabled is distinct from true then return clinical_private.start_care_before_quote(p_appointment); end if;';
  new_branch constant text := 'if enabled is null then raise exception ''CLINICAL_RUNTIME_UNAVAILABLE''; end if; if enabled is false then return clinical_private.start_care_before_quote(p_appointment); end if;';
begin
  select pg_get_functiondef('public.start_care(uuid)'::regprocedure) into definition;
  if position(old_branch in definition)=0 then raise exception 'START_RUNTIME_MIGRATION_MISMATCH'; end if;
  execute replace(definition,old_branch,new_branch);
end $$;
