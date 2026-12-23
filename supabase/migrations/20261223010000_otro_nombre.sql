-- El paciente dio un nombre distinto al registrado en su celular: se pregunta antes de agendar.
set search_path = public, extensions;

create function public.bot_other_contact(p_conversation uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select split_part(public.bot_norm(c.contact_name), ' ', 1) <> split_part(public.bot_norm(p.full_name), ' ', 1)
      from public.wa_conversations c join public.patients p on p.id = c.patient_id
     where c.id = p_conversation
  ), false)
$$;

revoke all on function public.bot_other_contact(uuid) from public, anon, authenticated;
grant execute on function public.bot_other_contact(uuid) to service_role;
