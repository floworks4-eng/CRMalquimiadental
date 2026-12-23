-- Contacto antes de agendar (nombre y edad) y aviso por correo al doctor en urgencias, reclamos y consultas clinicas.
set search_path = public, extensions;

alter table public.bot_settings add column doctor_email text not null default '' check (char_length(doctor_email) <= 200);
alter table public.wa_conversations add column contact_name text check (char_length(contact_name) <= 120);
alter table public.wa_conversations add column contact_age smallint check (contact_age between 0 and 120);
alter table public.wa_cases add column alerted_at timestamptz;

-- Guarda el paciente en el CRM apenas el agente tiene su nombre (y edad). Si el celular ya existe, lo enlaza y no pisa el nombre.
create function public.bot_save_contact(p_conversation uuid, p_name text, p_age integer) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  c public.wa_conversations;
  v_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 120);
  v_patient uuid;
begin
  select * into c from public.wa_conversations where id = p_conversation for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0001'; end if;
  -- Para reservar hace falta nombre y apellido.
  if char_length(v_name) < 3 or array_length(regexp_split_to_array(v_name, ' '), 1) < 2 then
    raise exception 'NAME_REQUIRED' using errcode = 'P0001';
  end if;
  if p_age is not null and (p_age < 0 or p_age > 120) then raise exception 'INVALID_PAYLOAD' using errcode = 'P0001'; end if;

  v_patient := c.patient_id;
  if v_patient is null then
    select id into v_patient from public.patients where clinic_id = c.clinic_id and phone_e164 = c.phone_e164;
  end if;
  if v_patient is null then
    -- Solo se conoce el año de nacimiento: se guarda el 1 de enero (aproximado).
    insert into public.patients (clinic_id, full_name, normalized_name, phone_e164, phone_raw, birth_date, first_source)
    values (c.clinic_id, v_name, public.bot_norm(v_name), c.phone_e164, c.phone_e164,
            case when p_age is null then null else make_date(extract(year from current_date)::int - p_age, 1, 1) end, 'whatsapp')
    returning id into v_patient;
  elsif p_age is not null then
    update public.patients set birth_date = coalesce(birth_date, make_date(extract(year from current_date)::int - p_age, 1, 1))
    where id = v_patient;
  end if;

  update public.wa_conversations set patient_id = v_patient, contact_name = v_name, contact_age = coalesce(p_age, contact_age)
  where id = c.id;
  return v_patient;
end $$;

-- Datos para el correo al doctor de un caso abierto. Devuelve null si ya se avisó, si el caso no requiere al doctor o si no hay correo configurado.
create function public.bot_case_alert(p_case uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  k public.wa_cases;
  c public.wa_conversations;
  v_to text;
  v_who text;
begin
  select * into k from public.wa_cases where id = p_case for update;
  if not found or k.alerted_at is not null or k.kind not in ('emergency', 'complaint', 'clinical') then return null; end if;
  select doctor_email into v_to from public.bot_settings where clinic_id = k.clinic_id;
  if coalesce(v_to, '') = '' then return null; end if;
  select * into c from public.wa_conversations where id = k.conversation_id;
  update public.wa_cases set alerted_at = now() where id = k.id;
  v_who := coalesce((select full_name from public.patients where id = c.patient_id), c.contact_name, c.profile_name, c.phone_e164);
  return jsonb_build_object('to', v_to, 'caseId', k.id, 'kind', k.kind, 'priority', k.priority, 'who', v_who, 'phone', c.phone_e164, 'summary', k.summary);
end $$;

revoke all on function public.bot_save_contact(uuid, text, integer), public.bot_case_alert(uuid) from public, anon, authenticated;
grant execute on function public.bot_save_contact(uuid, text, integer), public.bot_case_alert(uuid) to service_role;
