-- Asistente de WhatsApp. Los pacientes siguen sin entrar al sistema: n8n habla con /api/bot/* (Next), y solo
-- ese servidor (service_role) puede llamar a las funciones bot_*. Ninguna de ellas lee historia clinica.
-- El personal (admin y recepcion) ve conversaciones, casos e interesados desde /whatsapp.
set search_path = public, extensions;

create table public.bot_settings (
  clinic_id uuid primary key references public.clinics (id) on delete cascade,
  enabled boolean not null default false,            -- apagado hasta que el administrador lo active
  test_phones text[] not null default '{}',          -- con el bot apagado, solo responde a estos numeros
  share_prices boolean not null default false,       -- precios del catalogo: solo si el Doc lo autoriza
  ack_complaints boolean not null default false,     -- reclamos: por defecto no se contesta nada
  info text not null default '' check (char_length(info) <= 6000),
  updated_at timestamptz not null default now()
);

create table public.wa_conversations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  business_number text,
  profile_name text,
  patient_id uuid references public.patients (id) on delete set null,
  mode text not null default 'bot' check (mode in ('bot', 'human')),
  opted_out_at timestamptz,
  lead_stage text not null default 'new' check (lead_stage in ('new', 'interested', 'hot', 'booked', 'lost')),
  lead_score integer not null default 0 check (lead_score between 0 and 100),
  lead_interest text,
  lead_note text,
  referral jsonb,                                    -- anuncio de clic a WhatsApp que trajo el contacto
  last_inbound_at timestamptz,
  followup_sent_at timestamptz,
  lock_message_id uuid,                              -- un solo turno a la vez por conversacion
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clinic_id, phone_e164)
);
create index wa_conversations_recent_idx on public.wa_conversations (clinic_id, last_inbound_at desc);

create table public.wa_messages (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  provider_id text,                                  -- id de YCloud (entrada) o clave de envio unico (salida)
  kind text not null default 'text' check (kind in ('text', 'audio', 'image', 'other')),
  body text,
  ready boolean not null default true,               -- false mientras se transcribe o describe
  answered boolean not null default false,
  agent text,
  status text,
  created_at timestamptz not null default clock_timestamp()
);
create unique index wa_messages_provider_idx on public.wa_messages (clinic_id, provider_id) where provider_id is not null;
create index wa_messages_conversation_idx on public.wa_messages (conversation_id, created_at desc);
create index wa_messages_pending_idx on public.wa_messages (clinic_id, created_at) where direction = 'in' and not answered;

create table public.wa_cases (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations (id) on delete cascade,
  kind text not null check (kind in ('complaint', 'emergency', 'human_request', 'billing', 'appointment', 'clinical', 'technical', 'other')),
  priority text not null default 'normal' check (priority in ('urgent', 'high', 'normal')),
  summary text not null check (char_length(summary) between 1 and 1000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id)
);
create index wa_cases_open_idx on public.wa_cases (clinic_id, status, created_at desc);

-- Una reserva, cambio o cancelacion primero se propone; solo se ejecuta si el paciente responde DESPUES.
create table public.wa_proposals (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics (id) on delete cascade,
  conversation_id uuid not null references public.wa_conversations (id) on delete cascade,
  action text not null check (action in ('book', 'reschedule', 'cancel')),
  treatment_id uuid references public.treatments (id),
  appointment_id uuid references public.appointments (id),
  starts_at timestamptz,
  patient_name text,
  note text,
  status text not null default 'pending' check (status in ('pending', 'done', 'void')),
  confirm_message_id uuid references public.wa_messages (id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create unique index wa_proposals_one_pending on public.wa_proposals (conversation_id) where status = 'pending';

create trigger wa_conversations_updated before update on public.wa_conversations for each row execute function public.set_updated_at();
create trigger bot_settings_updated before update on public.bot_settings for each row execute function public.set_updated_at();
create trigger audit_wa_cases after insert or update or delete on public.wa_cases for each row execute function public.audit_row();

/* ───────── Permisos del personal ───────── */
create function public.can_use_whatsapp(p_clinic uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select public.is_staff(p_clinic) and public.role_in(p_clinic) in ('clinic_admin', 'reception') $$;
revoke all on function public.can_use_whatsapp(uuid) from public, anon;
grant execute on function public.can_use_whatsapp(uuid) to authenticated;

alter table public.bot_settings enable row level security;
alter table public.wa_conversations enable row level security;
alter table public.wa_messages enable row level security;
alter table public.wa_cases enable row level security;
alter table public.wa_proposals enable row level security;
revoke all on public.bot_settings, public.wa_conversations, public.wa_messages, public.wa_cases, public.wa_proposals from public, anon, authenticated;
grant select on public.bot_settings, public.wa_conversations, public.wa_messages, public.wa_cases to authenticated;
grant insert, update on public.bot_settings to authenticated;
create policy bot_settings_read on public.bot_settings for select to authenticated using (public.can_use_whatsapp(clinic_id));
create policy bot_settings_insert on public.bot_settings for insert to authenticated with check (public.is_admin(clinic_id));
create policy bot_settings_update on public.bot_settings for update to authenticated using (public.is_admin(clinic_id)) with check (public.is_admin(clinic_id));
create policy wa_conversations_read on public.wa_conversations for select to authenticated using (public.can_use_whatsapp(clinic_id));
create policy wa_messages_read on public.wa_messages for select to authenticated using (public.can_use_whatsapp(clinic_id));
create policy wa_cases_read on public.wa_cases for select to authenticated using (public.can_use_whatsapp(clinic_id));

create function public.wa_set_mode(p_conversation uuid, p_mode text) returns void
language plpgsql security definer set search_path = ''
as $$
declare c public.wa_conversations;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found or not public.can_use_whatsapp(c.clinic_id) then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if p_mode not in ('bot', 'human') then raise exception 'INVALID_PAYLOAD' using errcode = 'P0001'; end if;
  update public.wa_conversations set mode = p_mode, lock_message_id = null, locked_at = null where id = p_conversation;
  -- Lo que escribio mientras lo atendia una persona no lo contesta el bot al volver.
  update public.wa_messages set answered = true where conversation_id = p_conversation and direction = 'in' and not answered;
  update public.wa_proposals set status = 'void' where conversation_id = p_conversation and status = 'pending';
end $$;

create function public.wa_resolve_case(p_case uuid, p_return_to_bot boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare k public.wa_cases;
begin
  select * into k from public.wa_cases where id = p_case for update;
  if not found or not public.can_use_whatsapp(k.clinic_id) then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  update public.wa_cases set status = 'resolved', resolved_at = now(), resolved_by = (select auth.uid()) where id = p_case and status = 'open';
  if p_return_to_bot and not exists (select 1 from public.wa_cases where conversation_id = k.conversation_id and status = 'open') then
    perform public.wa_set_mode(k.conversation_id, 'bot');
  end if;
end $$;
revoke all on function public.wa_set_mode(uuid, text), public.wa_resolve_case(uuid, boolean) from public, anon;
grant execute on function public.wa_set_mode(uuid, text), public.wa_resolve_case(uuid, boolean) to authenticated;

/* ───────── Funciones del asistente (solo service_role) ───────── */
create function public.bot_clinic() returns uuid
language sql stable security definer set search_path = ''
as $$ select id from public.clinics order by created_at limit 1 $$;

create function public.bot_norm(p text) returns text
language sql immutable set search_path = ''
as $$ select trim(regexp_replace(lower(translate(coalesce(p, ''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '\s+', ' ', 'g')) $$;

create function public.bot_notify_staff(p_clinic uuid, p_kind public.notification_kind, p_title text, p_body text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.notifications (clinic_id, user_id, kind, title, body, href)
  select p_clinic, m.user_id, p_kind, p_title, p_body, '/whatsapp'
  from public.clinic_members m where m.clinic_id = p_clinic and m.active and m.role in ('clinic_admin', 'reception')
$$;

create function public.bot_inbound(
  p_phone text, p_name text, p_provider_id text, p_kind text, p_body text, p_ready boolean, p_referral jsonb, p_business text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_clinic uuid := public.bot_clinic(); c public.wa_conversations; v_msg uuid;
begin
  if v_clinic is null then raise exception 'NOT_CONFIGURED' using errcode = 'P0001'; end if;
  insert into public.wa_conversations (clinic_id, phone_e164, profile_name, business_number, referral)
  values (v_clinic, p_phone, left(p_name, 120), p_business, p_referral)
  on conflict (clinic_id, phone_e164) do update
    set profile_name = coalesce(excluded.profile_name, public.wa_conversations.profile_name),
        business_number = coalesce(excluded.business_number, public.wa_conversations.business_number),
        referral = coalesce(public.wa_conversations.referral, excluded.referral)
  returning * into c;

  -- Freno contra abuso o bucles con otro bot: 40 mensajes por hora y por numero.
  if (select count(*) from public.wa_messages where conversation_id = c.id and direction = 'in' and created_at > now() - interval '1 hour') >= 40 then
    return jsonb_build_object('duplicate', false, 'throttled', true, 'conversationId', c.id);
  end if;

  insert into public.wa_messages (clinic_id, conversation_id, direction, provider_id, kind, body, ready)
  values (v_clinic, c.id, 'in', p_provider_id, p_kind, left(p_body, 4000), p_ready)
  on conflict (clinic_id, provider_id) where provider_id is not null do nothing
  returning id into v_msg;
  if v_msg is null then return jsonb_build_object('duplicate', true, 'throttled', false, 'conversationId', c.id); end if;

  update public.wa_conversations
     set last_inbound_at = clock_timestamp(),
         patient_id = coalesce(patient_id, (select p.id from public.patients p where p.clinic_id = v_clinic and p.phone_e164 = p_phone and p.archived_at is null))
   where id = c.id;
  return jsonb_build_object('duplicate', false, 'throttled', false, 'conversationId', c.id, 'messageId', v_msg);
end $$;

create function public.bot_set_content(p_message uuid, p_body text) returns void
language sql security definer set search_path = ''
as $$ update public.wa_messages set body = left(p_body, 4000), ready = true where id = p_message and direction = 'in' and not ready $$;

-- Toma el turno de responder. Agrupa rafagas: solo la ejecucion del ultimo mensaje contesta.
create function public.bot_claim_turn(p_message uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare m public.wa_messages; c public.wa_conversations; s public.bot_settings; v_enabled boolean;
begin
  select * into m from public.wa_messages where id = p_message and direction = 'in';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  select * into c from public.wa_conversations where id = m.conversation_id for update;
  if m.answered then return jsonb_build_object('proceed', false, 'reason', 'answered'); end if;
  if exists (select 1 from public.wa_messages x where x.conversation_id = c.id and x.direction = 'in' and x.created_at > m.created_at) then
    return jsonb_build_object('proceed', false, 'reason', 'superseded');
  end if;
  if c.mode = 'human' then return jsonb_build_object('proceed', false, 'reason', 'human'); end if;
  select * into s from public.bot_settings where clinic_id = c.clinic_id;
  v_enabled := coalesce(s.enabled, false) or c.phone_e164 = any (coalesce(s.test_phones, '{}'));
  if not v_enabled then
    update public.wa_messages set answered = true where conversation_id = c.id and direction = 'in' and not answered;
    return jsonb_build_object('proceed', false, 'reason', 'disabled');
  end if;
  if c.lock_message_id is distinct from m.id and c.locked_at > now() - interval '90 seconds' then
    return jsonb_build_object('proceed', false, 'reason', 'busy', 'retry', true);
  end if;
  if exists (select 1 from public.wa_messages x where x.conversation_id = c.id and x.direction = 'in' and not x.answered
             and not x.ready and x.created_at > now() - interval '60 seconds') then
    return jsonb_build_object('proceed', false, 'reason', 'media_pending', 'retry', true);
  end if;
  update public.wa_conversations set lock_message_id = m.id, locked_at = now() where id = c.id;

  return jsonb_build_object(
    'proceed', true,
    'conversationId', c.id,
    'phone', c.phone_e164,
    'businessNumber', c.business_number,
    'profileName', c.profile_name,
    'patientName', (select p.full_name from public.patients p where p.id = c.patient_id),
    'leadStage', c.lead_stage,
    'fromAd', c.referral ->> 'headline',
    'pending', (select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'body', x.body) order by x.created_at), '[]')
                from public.wa_messages x where x.conversation_id = c.id and x.direction = 'in' and not x.answered),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('direction', h.direction, 'body', h.body, 'at', h.created_at) order by h.created_at), '[]')
                from (select * from public.wa_messages x where x.conversation_id = c.id and (x.direction = 'out' or x.answered) and x.body is not null
                      order by x.created_at desc limit 16) h),
    'proposal', (select jsonb_build_object('action', q.action, 'startsAt', q.starts_at, 'patientName', q.patient_name,
                   'treatment', (select t.name from public.treatments t where t.id = q.treatment_id))
                 from public.wa_proposals q where q.conversation_id = c.id and q.status = 'pending' and q.created_at > now() - interval '12 hours'),
    'appointments', public.bot_appointments(c.id)
  );
end $$;

-- Citas futuras del numero que escribe. Solo fecha, servicio y estado: nada clinico.
create function public.bot_appointments(p_conversation uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'startsAt', a.starts_at, 'status', a.status,
           'treatmentId', a.treatment_id, 'treatment', t.name) order by a.starts_at), '[]')
  from public.wa_conversations c
  join public.appointments a on a.patient_id = c.patient_id and a.clinic_id = c.clinic_id
  left join public.treatments t on t.id = a.treatment_id
  where c.id = p_conversation and a.starts_at > now() and a.status in ('scheduled', 'confirmed')
$$;

-- Cierra el turno. Con p_text null no se envia nada (por ejemplo, un reclamo).
create function public.bot_finish_turn(p_message uuid, p_text text, p_agent text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare m public.wa_messages; v_out uuid;
begin
  select * into m from public.wa_messages where id = p_message and direction = 'in';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  perform 1 from public.wa_conversations where id = m.conversation_id for update;
  if m.answered then raise exception 'ALREADY_ANSWERED' using errcode = 'P0001'; end if;
  update public.wa_messages set answered = true
    where conversation_id = m.conversation_id and direction = 'in' and not answered and created_at <= m.created_at;
  update public.wa_conversations set lock_message_id = null, locked_at = null where id = m.conversation_id;
  if p_text is not null then
    insert into public.wa_messages (clinic_id, conversation_id, direction, provider_id, body, agent, status, answered)
    values (m.clinic_id, m.conversation_id, 'out', 'reply:' || m.id, left(p_text, 4000), p_agent, 'queued', true)
    returning id into v_out;
  end if;
  return v_out;
end $$;

create function public.bot_delivery(p_message uuid, p_status text) returns void
language plpgsql security definer set search_path = ''
as $$
declare m public.wa_messages;
begin
  update public.wa_messages set status = p_status where id = p_message and direction = 'out' returning * into m;
  if found and p_status = 'failed' then
    perform public.bot_handoff(m.conversation_id, 'technical', 'high', 'No se pudo entregar un mensaje por WhatsApp. Revisar y responder manualmente.');
  end if;
end $$;

-- Deriva a una persona: crea el caso, pausa el bot y avisa a recepcion y administracion.
create function public.bot_handoff(p_conversation uuid, p_kind text, p_priority text, p_summary text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare c public.wa_conversations; v_case uuid; v_who text;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  update public.wa_conversations set mode = 'human' where id = c.id;
  update public.wa_proposals set status = 'void' where conversation_id = c.id and status = 'pending';
  select id into v_case from public.wa_cases where conversation_id = c.id and kind = p_kind and status = 'open' limit 1;
  if v_case is not null then return v_case; end if;
  insert into public.wa_cases (clinic_id, conversation_id, kind, priority, summary)
  values (c.clinic_id, c.id, p_kind, p_priority, left(coalesce(nullif(trim(p_summary), ''), 'Revisar conversación'), 1000))
  returning id into v_case;
  v_who := coalesce((select full_name from public.patients where id = c.patient_id), c.profile_name, c.phone_e164);
  perform public.bot_notify_staff(c.clinic_id, 'system',
    case p_kind when 'complaint' then 'WhatsApp: RECLAMO' when 'emergency' then 'WhatsApp: URGENCIA'
      when 'human_request' then 'WhatsApp: pide hablar con una persona' when 'technical' then 'WhatsApp: falla del asistente'
      else 'WhatsApp: caso por atender' end,
    v_who || ' · ' || c.phone_e164);
  return v_case;
end $$;

create function public.bot_lead(p_conversation uuid, p_stage text, p_score integer, p_interest text, p_note text) returns void
language plpgsql security definer set search_path = ''
as $$
declare c public.wa_conversations;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  update public.wa_conversations set
    -- Quien ya agendo no vuelve a "interesado" por seguir conversando.
    lead_stage = case when c.lead_stage = 'booked' and p_stage in ('new', 'interested', 'hot') then c.lead_stage else p_stage end,
    lead_score = greatest(0, least(100, coalesce(p_score, c.lead_score))),
    lead_interest = coalesce(nullif(left(trim(p_interest), 200), ''), c.lead_interest),
    lead_note = coalesce(nullif(left(trim(p_note), 500), ''), c.lead_note)
  where id = c.id;
  if p_stage = 'hot' and c.lead_stage not in ('hot', 'booked') then
    perform public.bot_notify_staff(c.clinic_id, 'system', 'WhatsApp: cliente potencial caliente',
      coalesce(c.profile_name, c.phone_e164) || ' · ' || coalesce(p_interest, c.lead_interest, 'sin detalle'));
  end if;
end $$;

create function public.bot_opt_out(p_conversation uuid) returns void
language sql security definer set search_path = ''
as $$ update public.wa_conversations set opted_out_at = now(), lead_stage = 'lost' where id = p_conversation $$;

create function public.bot_catalog() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'clinic', jsonb_build_object('name', c.name, 'address', c.address, 'phone', c.phone, 'timezone', c.timezone),
    'sharePrices', coalesce(s.share_prices, false),
    'ackComplaints', coalesce(s.ack_complaints, false),
    'info', coalesce(s.info, ''),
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

create function public.bot_slots(p_treatment uuid, p_from date, p_to date)
returns table (slot_start timestamptz, slot_dentist uuid, slot_cabinet uuid)
language sql stable security definer set search_path = ''
as $$
  select distinct on (s.slot_start) s.slot_start, s.slot_dentist, s.slot_cabinet
  from public.slots_core(public.bot_clinic(), p_treatment, p_from, p_to, null, 30) s
  where s.slot_start > now() + interval '1 hour'
  order by s.slot_start, s.slot_dentist
$$;

create function public.bot_propose(
  p_conversation uuid, p_action text, p_treatment uuid, p_starts_at timestamptz, p_patient_name text, p_appointment uuid, p_note text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.wa_conversations; a public.appointments; v_tz text; v_treatment uuid := p_treatment;
  v_name text; v_existing text; v_day date; v_id uuid;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  if c.mode <> 'bot' then raise exception 'HUMAN_MODE' using errcode = 'P0001'; end if;
  v_tz := public.local_tz(c.clinic_id);
  select full_name into v_existing from public.patients where id = c.patient_id;
  v_name := coalesce(nullif(trim(p_patient_name), ''), v_existing);

  if p_action in ('reschedule', 'cancel') then
    select * into a from public.appointments
     where id = p_appointment and clinic_id = c.clinic_id and patient_id = c.patient_id
       and status in ('scheduled', 'confirmed') and starts_at > now();
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    v_treatment := coalesce(a.treatment_id, p_treatment);
  elsif p_action <> 'book' then
    raise exception 'INVALID_PAYLOAD' using errcode = 'P0001';
  end if;

  if p_action = 'book' then
    if v_name is null or char_length(v_name) < 5 or position(' ' in v_name) = 0 then raise exception 'NAME_REQUIRED' using errcode = 'P0001'; end if;
    -- Un numero = un paciente. Una cita para otra persona (hijo, familiar) la registra recepcion.
    if v_existing is not null and split_part(public.bot_norm(v_existing), ' ', 1) <> split_part(public.bot_norm(v_name), ' ', 1) then
      raise exception 'OTHER_PERSON' using errcode = 'P0001';
    end if;
    if (select count(*) from public.appointments x where x.patient_id = c.patient_id and x.starts_at > now() and x.status in ('scheduled', 'confirmed')) >= 2 then
      raise exception 'TOO_MANY' using errcode = 'P0001';
    end if;
    v_name := coalesce(v_existing, v_name);
  end if;

  if p_action in ('book', 'reschedule') then
    if v_treatment is null or p_starts_at is null then raise exception 'INVALID_PAYLOAD' using errcode = 'P0001'; end if;
    v_day := (p_starts_at at time zone v_tz)::date;
    if not exists (select 1 from public.bot_slots(v_treatment, v_day, v_day) s where s.slot_start = p_starts_at) then
      raise exception 'SLOT_TAKEN' using errcode = 'P0001';
    end if;
  end if;

  update public.wa_proposals set status = 'void' where conversation_id = c.id and status = 'pending';
  insert into public.wa_proposals (clinic_id, conversation_id, action, treatment_id, appointment_id, starts_at, patient_name, note)
  values (c.clinic_id, c.id, p_action, v_treatment, p_appointment,
          case when p_action = 'cancel' then a.starts_at else p_starts_at end, v_name, left(p_note, 300))
  returning id into v_id;
  return jsonb_build_object('proposalId', v_id, 'action', p_action, 'patientName', v_name,
    'treatment', (select name from public.treatments where id = v_treatment),
    'startsAt', case when p_action = 'cancel' then a.starts_at else p_starts_at end);
end $$;

create function public.bot_confirm(p_conversation uuid, p_message uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.wa_conversations; q public.wa_proposals; m public.wa_messages; a public.appointments;
  v_tz text; v_patient uuid; v_slot record; v_dur integer; v_end timestamptz; v_id uuid; v_when text; v_name text;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  select * into m from public.wa_messages where id = p_message and conversation_id = c.id and direction = 'in';
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

  -- Repetir la confirmacion del mismo mensaje devuelve el mismo resultado, sin duplicar la cita.
  select * into q from public.wa_proposals where conversation_id = c.id and confirm_message_id = m.id and status = 'done';
  if found then
    return jsonb_build_object('done', true, 'action', q.action, 'appointmentId', q.appointment_id, 'startsAt', q.starts_at,
      'treatment', (select name from public.treatments where id = q.treatment_id), 'patientName', q.patient_name);
  end if;
  if c.mode <> 'bot' then raise exception 'HUMAN_MODE' using errcode = 'P0001'; end if;
  select * into q from public.wa_proposals where conversation_id = c.id and status = 'pending' for update;
  if not found then raise exception 'NO_PROPOSAL' using errcode = 'P0001'; end if;
  if q.created_at < now() - interval '12 hours' then raise exception 'EXPIRED' using errcode = 'P0001'; end if;
  if m.created_at <= q.created_at then raise exception 'NEEDS_CONFIRMATION' using errcode = 'P0001'; end if;

  v_tz := public.local_tz(c.clinic_id);
  v_when := to_char(q.starts_at at time zone v_tz, 'DD/MM HH24:MI');

  if q.action in ('reschedule', 'cancel') then
    select * into a from public.appointments
     where id = q.appointment_id and patient_id = c.patient_id and status in ('scheduled', 'confirmed') and starts_at > now() for update;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
    v_id := a.id;
  end if;

  if q.action = 'cancel' then
    update public.appointments set status = 'cancelled', cancellation_reason = coalesce(nullif(trim(q.note), ''), 'Cancelada por el paciente por WhatsApp') where id = a.id;
    insert into public.appointment_events (clinic_id, appointment_id, from_status, to_status, reason) values (c.clinic_id, a.id, a.status, 'cancelled', 'whatsapp');
  else
    v_dur := case when q.action = 'reschedule' then (extract(epoch from (a.ends_at - a.starts_at)) / 60)::int
                  else (select duration_min from public.treatments where id = q.treatment_id and active) end;
    select * into v_slot from public.bot_slots(q.treatment_id, (q.starts_at at time zone v_tz)::date, (q.starts_at at time zone v_tz)::date) s
     where s.slot_start = q.starts_at;
    if not found or v_dur is null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;
    v_end := q.starts_at + make_interval(mins => v_dur);
    if public.within_availability(c.clinic_id, v_slot.slot_dentist, q.starts_at, v_end) is not null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;
    begin
      if q.action = 'book' then
        v_patient := c.patient_id;
        if v_patient is null then
          select id into v_patient from public.patients where clinic_id = c.clinic_id and phone_e164 = c.phone_e164;
        end if;
        if v_patient is null then
          insert into public.patients (clinic_id, full_name, normalized_name, phone_e164, phone_raw, first_source, primary_dentist_id)
          values (c.clinic_id, q.patient_name, public.bot_norm(q.patient_name), c.phone_e164, c.phone_e164, 'whatsapp', v_slot.slot_dentist)
          returning id into v_patient;
        end if;
        insert into public.appointments (clinic_id, patient_id, dentist_id, cabinet_id, treatment_id, starts_at, ends_at, source, notes)
        values (c.clinic_id, v_patient, v_slot.slot_dentist, v_slot.slot_cabinet, q.treatment_id, q.starts_at, v_end, 'whatsapp', nullif(trim(q.note), ''))
        returning id into v_id;
        insert into public.appointment_events (clinic_id, appointment_id, from_status, to_status, reason) values (c.clinic_id, v_id, null, 'scheduled', 'whatsapp');
        update public.wa_conversations set patient_id = v_patient, lead_stage = 'booked', lead_score = 100 where id = c.id;
      else
        update public.appointments set starts_at = q.starts_at, ends_at = v_end, dentist_id = v_slot.slot_dentist, cabinet_id = v_slot.slot_cabinet where id = a.id;
        insert into public.appointment_events (clinic_id, appointment_id, from_status, to_status, reason) values (c.clinic_id, a.id, a.status, a.status, 'rescheduled');
      end if;
    exception when exclusion_violation then raise exception 'SLOT_TAKEN' using errcode = 'P0001';
    end;
  end if;

  update public.wa_proposals set status = 'done', confirm_message_id = m.id, appointment_id = v_id where id = q.id;
  select full_name into v_name from public.patients where id = (select patient_id from public.appointments where id = v_id);
  perform public.bot_notify_staff(c.clinic_id, 'appointment',
    case q.action when 'book' then 'WhatsApp: nueva cita' when 'cancel' then 'WhatsApp: cita cancelada' else 'WhatsApp: cita reprogramada' end,
    v_name || ' · ' || v_when);
  perform public.notify(c.clinic_id, x.dentist_id, 'appointment',
      case q.action when 'book' then 'Nueva cita' when 'cancel' then 'Cita cancelada' else 'Cita reprogramada' end,
      v_name || ' · ' || v_when, '/agenda')
    from public.appointments x
    join public.clinic_members cm on cm.user_id = x.dentist_id and cm.clinic_id = c.clinic_id and cm.role = 'dentist'
   where x.id = v_id;
  return jsonb_build_object('done', true, 'action', q.action, 'appointmentId', v_id, 'startsAt', q.starts_at,
    'treatment', (select name from public.treatments where id = q.treatment_id), 'patientName', coalesce(q.patient_name, v_name));
end $$;

-- Tareas programadas. Reclama lo que hay que enviar (la clave unica impide repetirlo) y vigila turnos colgados.
create function public.bot_jobs() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_clinic uuid := public.bot_clinic(); v_enabled boolean; r record; v_stale integer := 0; v_reminders jsonb := '[]'; v_followups jsonb := '[]'; v_id uuid;
begin
  -- Retencion: las conversaciones no se guardan indefinidamente.
  delete from public.wa_messages where clinic_id = v_clinic and created_at < now() - interval '90 days';
  select enabled into v_enabled from public.bot_settings where clinic_id = v_clinic;
  if not coalesce(v_enabled, false) then return jsonb_build_object('reminders', v_reminders, 'followups', v_followups, 'stale', 0); end if;

  -- Mensaje sin respuesta tras 5 minutos = algo fallo: lo atiende una persona.
  for r in
    select distinct m.conversation_id from public.wa_messages m join public.wa_conversations c on c.id = m.conversation_id
    where m.clinic_id = v_clinic and m.direction = 'in' and not m.answered and c.mode = 'bot'
      and m.created_at < now() - interval '5 minutes' and m.created_at > now() - interval '1 day'
  loop
    perform public.bot_handoff(r.conversation_id, 'technical', 'high', 'El asistente no llegó a responder. Revisar la conversación.');
    v_stale := v_stale + 1;
  end loop;

  -- Recordatorio unos 24 h antes a quien tiene conversacion por WhatsApp y no pidio dejar de recibir.
  for r in
    select a.id, a.starts_at, c.id as conversation_id, c.phone_e164, c.business_number, p.full_name
    from public.appointments a
    join public.wa_conversations c on c.patient_id = a.patient_id and c.clinic_id = a.clinic_id
    join public.patients p on p.id = a.patient_id
    where a.clinic_id = v_clinic and a.status in ('scheduled', 'confirmed') and c.opted_out_at is null
      and a.starts_at between now() + interval '20 hours' and now() + interval '28 hours'
      and extract(hour from now() at time zone public.local_tz(v_clinic)) between 8 and 19
  loop
    insert into public.wa_messages (clinic_id, conversation_id, direction, provider_id, body, agent, status, answered)
    values (v_clinic, r.conversation_id, 'out', 'reminder:' || r.id || ':' || extract(epoch from r.starts_at)::bigint, 'Recordatorio de cita', 'recordatorio', 'queued', true)
    on conflict (clinic_id, provider_id) where provider_id is not null do nothing returning id into v_id;
    if v_id is not null then
      v_reminders := v_reminders || jsonb_build_object('messageId', v_id, 'to', r.phone_e164, 'from', r.business_number, 'name', r.full_name, 'startsAt', r.starts_at);
    end if;
  end loop;

  -- Un unico seguimiento a interesados que dejaron de responder, dentro de la ventana de 24 h de WhatsApp.
  for r in
    select c.id, c.phone_e164, c.business_number, c.profile_name, c.lead_interest
    from public.wa_conversations c
    where c.clinic_id = v_clinic and c.mode = 'bot' and c.opted_out_at is null and c.lead_stage in ('interested', 'hot')
      and c.last_inbound_at between now() - interval '22 hours' and now() - interval '3 hours'
      and (c.followup_sent_at is null or c.followup_sent_at < now() - interval '7 days')
      and extract(hour from now() at time zone public.local_tz(v_clinic)) between 9 and 19
    for update skip locked
  loop
    update public.wa_conversations set followup_sent_at = now() where id = r.id;
    insert into public.wa_messages (clinic_id, conversation_id, direction, provider_id, body, agent, status, answered)
    values (v_clinic, r.id, 'out', 'followup:' || r.id || ':' || extract(epoch from now())::bigint, null, 'seguimiento', 'queued', true)
    returning id into v_id;
    v_followups := v_followups || jsonb_build_object('messageId', v_id, 'to', r.phone_e164, 'from', r.business_number, 'name', r.profile_name, 'interest', r.lead_interest);
  end loop;

  return jsonb_build_object('reminders', v_reminders, 'followups', v_followups, 'stale', v_stale);
end $$;

create function public.bot_set_body(p_message uuid, p_body text) returns void
language sql security definer set search_path = ''
as $$ update public.wa_messages set body = left(p_body, 4000) where id = p_message and direction = 'out' $$;

-- Estado del turno para revisar la respuesta antes de enviarla.
create function public.bot_turn_state(p_message uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'conversationId', c.id, 'phone', c.phone_e164, 'businessNumber', c.business_number,
    'text', coalesce((select string_agg(x.body, E'\n' order by x.created_at) from public.wa_messages x
                      where x.conversation_id = c.id and x.direction = 'in' and (x.id = m.id or not x.answered)), ''),
    'executedThisTurn', exists (select 1 from public.wa_proposals q where q.conversation_id = c.id and q.confirm_message_id = m.id and q.status = 'done'),
    'pendingProposal', exists (select 1 from public.wa_proposals q where q.conversation_id = c.id and q.status = 'pending'))
  from public.wa_messages m join public.wa_conversations c on c.id = m.conversation_id
  where m.id = p_message and m.direction = 'in'
$$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'bot\_%' and p.prorettype <> 'trigger'::regtype loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant select, insert, update, delete on public.bot_settings, public.wa_conversations, public.wa_messages, public.wa_cases, public.wa_proposals to service_role;
