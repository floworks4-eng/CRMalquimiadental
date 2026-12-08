-- La disponibilidad depende de si el odontologo esta ocupado: sin tratamiento se agenda una consulta de 30 minutos.

create or replace function public.slots_core(
  p_clinic uuid, p_treatment uuid, p_from date, p_to date, p_dentist uuid default null, p_step integer default 30
) returns table (slot_start timestamptz, slot_end timestamptz, slot_dentist uuid, slot_cabinet uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tz text;
  v_dur integer;
begin
  if p_to < p_from or p_to - p_from > 31 then raise exception 'BAD_RANGE' using errcode = 'P0001'; end if;
  if p_step < 15 or p_step % 15 <> 0 then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  v_tz := public.local_tz(p_clinic);
  if p_treatment is null then
    v_dur := 30;
  else
    select duration_min into v_dur from public.treatments where id = p_treatment and clinic_id = p_clinic and active;
  end if;
  if v_dur is null then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;

  return query
  with days as (
    select gs::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') gs
  ),
  open_days as (
    select dy.day, h.opens_at, h.closes_at
    from days dy
    join public.clinic_hours h on h.clinic_id = p_clinic and h.weekday = extract(dow from dy.day)::int and not h.is_closed
    where not exists (select 1 from public.clinic_holidays hh where hh.clinic_id = p_clinic and hh.date = dy.day)
  ),
  dentists as (
    select m.user_id from public.clinic_members m
    where m.clinic_id = p_clinic and m.active and m.role in ('dentist', 'clinic_admin') and (p_dentist is null or m.user_id = p_dentist)
  ),
  windows as (
    select o.day, dn.user_id as w_dentist,
           greatest(o.opens_at, coalesce(s.starts_at, o.opens_at)) as w_start,
           least(o.closes_at, coalesce(s.ends_at, o.closes_at)) as w_end,
           s.cabinet_id as sched_cabinet
    from open_days o
    cross join dentists dn
    left join public.dentist_schedules s
      on s.clinic_id = p_clinic and s.dentist_id = dn.user_id and s.active and s.weekday = extract(dow from o.day)::int
    where s.id is not null
       or not exists (select 1 from public.dentist_schedules s2 where s2.clinic_id = p_clinic and s2.dentist_id = dn.user_id and s2.active)
  ),
  cand as (
    select w.w_dentist as c_dentist, w.sched_cabinet, (g.t at time zone v_tz) as c_start
    from windows w
    cross join lateral generate_series(w.day + w.w_start, w.day + w.w_end - make_interval(mins => v_dur), make_interval(mins => p_step)) as g (t)
  )
  select c.c_start, c.c_start + make_interval(mins => v_dur), c.c_dentist, cab.id
  from cand c
  cross join lateral (
    select k.id from public.cabinets k
    where k.clinic_id = p_clinic and k.active and (c.sched_cabinet is null or k.id = c.sched_cabinet)
      and not exists (
        select 1 from public.appointments a
        where a.cabinet_id = k.id and a.status not in ('cancelled', 'no_show')
          and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(c.c_start, c.c_start + make_interval(mins => v_dur), '[)')
      )
    order by k.sort, k.name limit 1
  ) cab
  where c.c_start > now()
    and not exists (
      select 1 from public.appointments a
      where a.dentist_id = c.c_dentist and a.status not in ('cancelled', 'no_show')
        and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(c.c_start, c.c_start + make_interval(mins => v_dur), '[)')
    )
    and not exists (
      select 1 from public.dentist_time_off o
      where o.clinic_id = p_clinic and o.dentist_id = c.c_dentist
        and tstzrange(o.starts_at, o.ends_at) && tstzrange(c.c_start, c.c_start + make_interval(mins => v_dur))
    )
  order by c.c_start, c.c_dentist;
end $$;

create or replace function public.bot_propose(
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
    if p_starts_at is null then raise exception 'INVALID_PAYLOAD' using errcode = 'P0001'; end if;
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

create or replace function public.bot_confirm(p_conversation uuid, p_message uuid) returns jsonb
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
                  when q.treatment_id is null then 30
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
