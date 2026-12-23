// Asistente de WhatsApp: duplicados, turnos, confirmacion obligatoria, agenda real, derivacion y permisos.
import { beforeAll, describe, expect, it } from 'vitest'
import { ID, as, createDb, rows, type Db } from './harness'

let db: Db
let consulta: string
let monday: string
let n = 0
const at = (hm: string, d = monday) => `${d}T${hm}:00-04:00`

const call = async <T = Record<string, never>>(sql: string, params: unknown[] = []) =>
  as(db, 'service', async (tx) => (await tx.query<{ r: T }>(`select ${sql} as r`, params)).rows[0].r)
const tick = () => db.query('select pg_sleep(0.01)')

type Inbound = { duplicate: boolean; throttled: boolean; conversationId: string; messageId: string }
async function inbound(phone: string, body: string, opts: { id?: string; kind?: string; ready?: boolean } = {}) {
  await tick()
  return call<Inbound>('public.bot_inbound($1, $2, $3, $4, $5, $6, null, $7)', [
    phone, 'Perfil', opts.id ?? `wamid-${++n}`, opts.kind ?? 'text', body, opts.ready ?? true, '+59169909751',
  ])
}
type Turn = { proceed: boolean; reason?: string; retry?: boolean; pending: { body: string }[]; appointments: { id: string }[]; patientName: string | null }
const claim = (messageId: string) => call<Turn>('public.bot_claim_turn($1)', [messageId])
const finish = (messageId: string, text: string | null = 'ok') => call('public.bot_finish_turn($1, $2, $3)', [messageId, text, 'test'])
const propose = (conv: string, action: string, start: string | null, name: string | null, appointment: string | null = null) =>
  call<{ proposalId: string }>('public.bot_propose($1, $2, $3, $4, $5, $6, null)', [conv, action, consulta, start, name, appointment])
const confirm = (conv: string, msg: string) => call<{ appointmentId: string; done: boolean }>('public.bot_confirm($1, $2)', [conv, msg])
const one = async (sql: string, params: unknown[] = []) => (await db.query<Record<string, unknown>>(sql, params)).rows[0]

async function book(phone: string, name: string, hm: string) {
  const first = await inbound(phone, 'quiero una cita')
  await propose(first.conversationId, 'book', at(hm), name)
  const yes = await inbound(phone, 'sí, confirmo')
  const result = await confirm(first.conversationId, yes.messageId)
  await finish(yes.messageId)
  return { conv: first.conversationId, yes: yes.messageId, ...result }
}

beforeAll(async () => {
  db = await createDb()
  consulta = (await one("select id from public.treatments where code = 'consulta'")).id as string
  monday = (await one('select (current_date + (15 - extract(isodow from current_date)::int))::text as d')).d as string
  await db.query('insert into public.bot_settings (clinic_id, enabled) values ($1, true)', [ID.clinic])
})

describe('entrada de mensajes', () => {
  it('un reenvio del mismo mensaje no se procesa dos veces', async () => {
    const a = await inbound('+59170000001', 'hola', { id: 'dup-1' })
    const b = await inbound('+59170000001', 'hola', { id: 'dup-1' })
    expect(a.duplicate).toBe(false)
    expect(b.duplicate).toBe(true)
  })
  it('en una rafaga solo contesta la ejecucion del ultimo mensaje y recibe todo junto', async () => {
    const a = await inbound('+59170000002', 'hola')
    const b = await inbound('+59170000002', 'quiero una limpieza')
    expect(await claim(a.messageId)).toMatchObject({ proceed: false, reason: 'superseded' })
    const turn = await claim(b.messageId)
    expect(turn.proceed).toBe(true)
    expect(turn.pending.map((p) => p.body)).toEqual(['hola', 'quiero una limpieza'])
  })
  it('espera a que termine la transcripcion', async () => {
    const a = await inbound('+59170000003', '', { kind: 'audio', ready: false })
    expect(await claim(a.messageId)).toMatchObject({ proceed: false, retry: true })
    await call('public.bot_set_content($1, $2)', [a.messageId, 'me duele una muela'])
    expect((await claim(a.messageId)).pending[0].body).toBe('me duele una muela')
  })
  it('apagado solo responde a los numeros de prueba', async () => {
    await db.query("update public.bot_settings set enabled = false, test_phones = '{+59170000005}'")
    const a = await inbound('+59170000004', 'hola')
    const b = await inbound('+59170000005', 'hola')
    expect(await claim(a.messageId)).toMatchObject({ proceed: false, reason: 'disabled' })
    expect((await claim(b.messageId)).proceed).toBe(true)
    await db.query("update public.bot_settings set enabled = true, test_phones = '{}'")
  })
})

describe('agenda', () => {
  it('no reserva sin una respuesta posterior a la propuesta', async () => {
    const m = await inbound('+59171000001', 'quiero el lunes a las 9')
    await propose(m.conversationId, 'book', at('09:00'), 'Carla Rojas')
    await expect(confirm(m.conversationId, m.messageId)).rejects.toThrow('NEEDS_CONFIRMATION')
  })
  it('reserva una sola vez, crea paciente y cita con origen WhatsApp y avisa', async () => {
    const r = await book('+59171000002', 'Diego Flores', '10:00')
    expect(r.done).toBe(true)
    expect((await confirm(r.conv, r.yes)).appointmentId).toBe(r.appointmentId)
    const a = await one(
      'select a.source, a.status, p.full_name, p.first_source from public.appointments a join public.patients p on p.id = a.patient_id where a.id = $1',
      [r.appointmentId],
    )
    expect(a).toEqual({ source: 'whatsapp', status: 'scheduled', full_name: 'Diego Flores', first_source: 'whatsapp' })
    expect(Number((await one("select count(*) as c from public.notifications where title = 'WhatsApp: nueva cita'")).c)).toBeGreaterThan(0)
    expect((await one('select lead_stage from public.wa_conversations where id = $1', [r.conv])).lead_stage).toBe('booked')
  })
  it('dos pacientes por el mismo horario y odontologos agotados: el segundo recibe SLOT_TAKEN', async () => {
    const busy = at('11:00')
    const taken: string[] = []
    let error = ''
    for (let i = 0; i < 6 && !error; i++) {
      try {
        taken.push((await book(`+5917200000${i}`, `Persona Numero${i}`, '11:00')).appointmentId)
      } catch (e) {
        error = String(e)
      }
    }
    expect(error).toContain('SLOT_TAKEN')
    expect(Number((await one('select count(*) as c from public.appointments where starts_at = $1', [busy])).c)).toBe(taken.length)
  })
  it('no ofrece ni acepta horarios fuera de atencion', async () => {
    const m = await inbound('+59171000003', 'a las 23')
    await expect(propose(m.conversationId, 'book', at('23:00'), 'Elena Paz')).rejects.toThrow('SLOT_TAKEN')
  })
  it('cita para otra persona desde un numero conocido se agenda como otro paciente', async () => {
    const r = await book('+59171000004', 'Mariana Soto', '14:00')
    const msg = await inbound('+59171000004', 'otra para mi hijo')
    await propose(r.conv, 'book', at('15:00'), 'Tomas Soto')
    const yes = await inbound('+59171000004', 'sí')
    await confirm(r.conv, yes.messageId)
    expect(msg.conversationId).toBe(r.conv)
    const son = await one("select phone_e164, phone_raw from public.patients where full_name = 'Tomas Soto'")
    expect(son).toEqual({ phone_e164: null, phone_raw: '+59171000004' })
    const mine = await one('select p.full_name from public.wa_conversations c join public.patients p on p.id = c.patient_id where c.id = $1', [r.conv])
    expect(mine.full_name).toBe('Mariana Soto')
  })
  it('reprograma y cancela solo la cita propia', async () => {
    const r = await book('+59171000005', 'Jorge Lima', '16:00')
    const other = await inbound('+59171000006', 'cancela esa')
    await expect(propose(other.conversationId, 'cancel', null, null, r.appointmentId)).rejects.toThrow('NOT_FOUND')

    await inbound('+59171000005', 'mejor a las 17')
    await propose(r.conv, 'reschedule', at('17:00'), null, r.appointmentId)
    const yes = await inbound('+59171000005', 'sí')
    await confirm(r.conv, yes.messageId)
    expect((await one("select to_char(starts_at at time zone 'America/La_Paz', 'HH24:MI') as h from public.appointments where id = $1", [r.appointmentId])).h).toBe('17:00')

    await inbound('+59171000005', 'cancelar')
    await propose(r.conv, 'cancel', null, null, r.appointmentId)
    const ok = await inbound('+59171000005', 'sí, cancele')
    await confirm(r.conv, ok.messageId)
    expect((await one('select status from public.appointments where id = $1', [r.appointmentId])).status).toBe('cancelled')
  })
})

describe('derivacion y seguimiento', () => {
  it('un reclamo crea caso y avisa, sin dejar al asistente en pausa', async () => {
    const m = await inbound('+59173000001', 'quiero poner un reclamo')
    const caso = await call<string>('public.bot_handoff($1, $2, $3, $4)', [m.conversationId, 'complaint', 'high', 'Reclamo'])
    expect(await call<string>('public.bot_handoff($1, $2, $3, $4)', [m.conversationId, 'complaint', 'high', 'Otra vez'])).toBe(caso)
    await finish(m.messageId, null)
    expect((await one("select href from public.notifications where title = 'Asistente: RECLAMO' limit 1")).href).toBe('/agente')
    const next = await inbound('+59173000001', 'hay espacio mañana?')
    expect((await claim(next.messageId)).pending.map((p) => p.body)).toEqual(['hay espacio mañana?'])
  })
  it('un mensaje sin respuesta avisa al equipo', async () => {
    const m = await inbound('+59173000002', 'hola')
    await db.query("update public.wa_messages set created_at = now() - interval '10 minutes' where id = $1", [m.messageId])
    const jobs = await call<{ stale: number }>('public.bot_jobs()')
    expect(jobs.stale).toBeGreaterThan(0)
    expect((await one('select kind from public.wa_cases where conversation_id = $1', [m.conversationId])).kind).toBe('technical')
  })
  it('el catalogo oculta precios hasta que se autoricen', async () => {
    type Cat = { treatments: { priceCents: number | null }[] }
    expect((await call<Cat>('public.bot_catalog()')).treatments.every((t) => t.priceCents === null)).toBe(true)
    await db.query('update public.bot_settings set share_prices = true')
    expect((await call<Cat>('public.bot_catalog()')).treatments.some((t) => t.priceCents! > 0)).toBe(true)
  })
})

describe('permisos', () => {
  it('ni anonimos ni personal con sesion pueden llamar funciones del bot', async () => {
    await expect(rows(db, 'anon', 'select public.bot_catalog()')).rejects.toThrow(/permission denied/)
    await expect(rows(db, { uid: ID.admin }, 'select public.bot_catalog()')).rejects.toThrow(/permission denied/)
    await expect(rows(db, { uid: ID.admin }, 'select public.bot_jobs()')).rejects.toThrow(/permission denied/)
  })
  it('recepcion ve conversaciones; el odontologo y anonimos no; nadie escribe directo', async () => {
    expect((await rows(db, { uid: ID.reception }, 'select id from public.wa_conversations')).length).toBeGreaterThan(0)
    expect(await rows(db, { uid: ID.dentistA }, 'select id from public.wa_conversations')).toEqual([])
    await expect(rows(db, 'anon', 'select id from public.wa_messages')).rejects.toThrow(/permission denied/)
    await expect(rows(db, { uid: ID.reception }, "update public.wa_conversations set mode = 'bot'")).rejects.toThrow(/permission denied/)
  })
})

describe('contacto antes de agendar y aviso al doctor', () => {
  it('guarda nombre y edad en el CRM y la reserva reutiliza ese mismo paciente', async () => {
    const phone = '+59170000111'
    const first = await inbound(phone, 'quiero una cita')
    await call('public.bot_save_contact($1, $2, $3)', [first.conversationId, 'Ana Torrez', 34])
    const saved = await one('select full_name, birth_date::text as birth from public.patients where clinic_id = $1 and phone_e164 = $2', [ID.clinic, phone])
    expect(saved.full_name).toBe('Ana Torrez')
    expect(String(saved.birth).slice(0, 4)).toBe(String(new Date().getFullYear() - 34))

    await propose(first.conversationId, 'book', at('10:00'), 'Ana Torrez')
    const yes = await inbound(phone, 'sí, confirmo')
    await confirm(first.conversationId, yes.messageId)
    await finish(yes.messageId)
    const count = await one('select count(*)::int as n from public.patients where clinic_id = $1 and phone_e164 = $2', [ID.clinic, phone])
    expect(count.n).toBe(1)
  })

  it('rechaza un nombre sin apellido o una edad imposible', async () => {
    const conv = await inbound('+59170000222', 'hola')
    await expect(call('public.bot_save_contact($1, $2, $3)', [conv.conversationId, 'Ana', 30])).rejects.toThrow('NAME_REQUIRED')
    await expect(call('public.bot_save_contact($1, $2, $3)', [conv.conversationId, 'Ana Torrez', 200])).rejects.toThrow('INVALID_PAYLOAD')
  })

  it('avisa al correo del doctor una sola vez y solo en reclamos, urgencias y consultas clínicas', async () => {
    await db.query("update public.bot_settings set doctor_email = 'doctor@example.com' where clinic_id = $1", [ID.clinic])
    const conv = await inbound('+59170000333', 'me cobraron de más')
    const complaint = await call<string>('public.bot_handoff($1, $2, $3, $4)', [conv.conversationId, 'complaint', 'high', 'Me cobraron de más'])
    const alert = await call<{ to: string; kind: string } | null>('public.bot_case_alert($1)', [complaint])
    expect(alert).toMatchObject({ to: 'doctor@example.com', kind: 'complaint' })
    expect(await call('public.bot_case_alert($1)', [complaint])).toBeNull()

    const other = await inbound('+59170000444', 'quiero reagendar')
    const appointment = await call<string>('public.bot_handoff($1, $2, $3, $4)', [other.conversationId, 'appointment', 'normal', 'Cambio de hora'])
    expect(await call('public.bot_case_alert($1)', [appointment])).toBeNull()
  })
})
