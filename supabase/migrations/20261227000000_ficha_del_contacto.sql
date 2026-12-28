-- El nombre o la edad de otra persona (hijo, amigo) no se escribe en la ficha de quien escribe.
create or replace function public.bot_save_contact(p_conversation uuid, p_name text, p_age integer) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  c public.wa_conversations;
  v_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 120);
  v_patient uuid;
  v_existing text;
  v_same boolean;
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
  else
    select full_name into v_existing from public.patients where id = v_patient;
    v_same := public.bot_same_person(v_existing, v_name);
    if v_same and p_age is not null then
      update public.patients set birth_date = coalesce(birth_date, make_date(extract(year from current_date)::int - p_age, 1, 1))
      where id = v_patient;
    end if;
  end if;

  update public.wa_conversations
     set patient_id = v_patient, contact_name = v_name,
         contact_age = case when contact_name is distinct from v_name then p_age else coalesce(p_age, contact_age) end
   where id = c.id;
  return v_patient;
end $$;
