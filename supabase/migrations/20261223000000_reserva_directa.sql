-- Reserva en un solo mensaje y ubicación vigente de la clínica.
set search_path = public, extensions;

-- El mensaje que pide la hora ya es el «sí»: deja la propuesta como anterior a él para que bot_confirm la acepte.
-- La plataforma decide cuándo llamarla (asksToBook); el modelo no tiene acceso.
create function public.bot_accept_proposal(p_proposal uuid, p_message uuid) returns void
language sql security definer set search_path = ''
as $$
  update public.wa_proposals q set created_at = m.created_at - interval '1 millisecond'
    from public.wa_messages m
   where q.id = p_proposal and m.id = p_message and m.conversation_id = q.conversation_id and q.status = 'pending'
$$;

-- Lo que el paciente escribió en la última media hora: la hora puede haberla dicho antes de dar su nombre.
create function public.bot_recent_inbound(p_message uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(x.body order by x.created_at desc), '[]'::jsonb) from (
    select w.body, w.created_at from public.wa_messages m
      join public.wa_messages w on w.conversation_id = m.conversation_id and w.direction = 'in'
       and w.created_at between m.created_at - interval '30 minutes' and m.created_at
     where m.id = p_message
     order by w.created_at desc limit 3
  ) x
$$;

revoke all on function public.bot_accept_proposal(uuid, uuid), public.bot_recent_inbound(uuid) from public, anon, authenticated;
grant execute on function public.bot_accept_proposal(uuid, uuid), public.bot_recent_inbound(uuid) to service_role;

update public.clinics set address = 'Av. Montenegro esquina Claudio Aliaga, Edificio Quiñovel, Piso 2 (arriba del Outlet), San Miguel, La Paz' where id = public.bot_clinic();
