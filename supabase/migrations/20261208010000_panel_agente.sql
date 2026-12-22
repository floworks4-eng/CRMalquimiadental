-- Panel «Agente»: descuentos vigentes, y avisar al equipo ya no pausa al asistente (no hay pantalla de conversaciones).

alter table public.bot_settings add column discounts text not null default '' check (char_length(discounts) <= 2000);

create or replace function public.bot_catalog() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'clinic', jsonb_build_object('name', c.name, 'address', c.address, 'phone', c.phone, 'timezone', c.timezone),
    'sharePrices', coalesce(s.share_prices, false),
    'ackComplaints', coalesce(s.ack_complaints, false),
    'info', coalesce(s.info, ''),
    'discounts', coalesce(s.discounts, ''),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'closed', h.is_closed, 'opens', h.opens_at, 'closes', h.closes_at) order by h.weekday), '[]')
              from public.clinic_hours h where h.clinic_id = c.id),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('date', h.date, 'name', h.name) order by h.date), '[]')
                 from public.clinic_holidays h where h.clinic_id = c.id and h.date between current_date and current_date + 60),
    'treatments', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'durationMin', t.duration_min,
                     'priceCents', case when coalesce(s.share_prices, false) and t.price_cents > 0 then t.price_cents end) order by t.sort, t.name), '[]')
                   from public.treatments t where t.clinic_id = c.id and t.active)
  )
  from public.clinics c left join public.bot_settings s on s.clinic_id = c.id
  where c.id = public.bot_clinic()
$$;

create or replace function public.bot_notify_staff(p_clinic uuid, p_kind public.notification_kind, p_title text, p_body text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.notifications (clinic_id, user_id, kind, title, body, href)
  select p_clinic, m.user_id, p_kind, p_title, p_body, '/agente'
  from public.clinic_members m where m.clinic_id = p_clinic and m.active and m.role in ('clinic_admin', 'reception')
$$;

create or replace function public.bot_handoff(p_conversation uuid, p_kind text, p_priority text, p_summary text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare c public.wa_conversations; v_case uuid; v_who text;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  update public.wa_proposals set status = 'void' where conversation_id = c.id and status = 'pending';
  select id into v_case from public.wa_cases where conversation_id = c.id and kind = p_kind and status = 'open' and created_at > now() - interval '1 hour' limit 1;
  if v_case is not null then return v_case; end if;
  insert into public.wa_cases (clinic_id, conversation_id, kind, priority, summary)
  values (c.clinic_id, c.id, p_kind, p_priority, left(coalesce(nullif(trim(p_summary), ''), 'Revisar conversación'), 1000))
  returning id into v_case;
  v_who := coalesce((select full_name from public.patients where id = c.patient_id), c.profile_name, c.phone_e164);
  perform public.bot_notify_staff(c.clinic_id, 'system',
    case p_kind when 'complaint' then 'Asistente: RECLAMO' when 'emergency' then 'Asistente: URGENCIA'
      when 'human_request' then 'Asistente: pide hablar con una persona' when 'technical' then 'Asistente: falla'
      else 'Asistente: caso por atender' end,
    v_who || ' · ' || c.phone_e164);
  return v_case;
end $$;

update public.wa_conversations set mode = 'bot' where mode = 'human';
