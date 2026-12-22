// El recorrido completo que hace n8n, sobre la base real emulada: entrada -> turno -> herramientas -> respuesta.
import { createHmac } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { actions, type BotDb } from '../../src/server/bot/handlers'
import { isClearYes, parseInbound, reviewReply, triage, verifySignature } from '../../src/server/bot/rules'
import { ID, as, createDb, type Db } from './harness'

let pg: Db
let db: BotDb
let monday: string
let n = 0

const payload = (from: string, message: Record<string, unknown>) => ({
  type: 'whatsapp.inbound_message.received',
  whatsappInboundMessage: { id: `m-${++n}`, from, to: '+59169909751', customerProfile: { name: 'Ana' }, ...message },
})
const text = (from: string, body: string) => payload(from, { type: 'text', text: { body } })

async function send(from: string, body: string) {
  await pg.query('select pg_sleep(0.01)')
  const i = await actions.inbound(db, text(from, body))
  if (i.action !== 'process') throw new Error(i.reason)
  return { ...i, turn: await actions.turn(db, { messageId: i.messageId }) }
}

beforeAll(async () => {
  pg = await createDb()
  await pg.query('insert into public.bot_settings (clinic_id, enabled) values ($1, true)', [ID.clinic])
  monday = (await pg.query<{ d: string }>('select (current_date + (15 - extract(isodow from current_date)::int))::text as d')).rows[0].d
  db = {
    rpc: (fn, args) =>
      as(pg, 'service', async (tx) => {
        const keys = Object.keys(args)
        const call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
        const values = keys.map((k) => args[k])
        if (fn === 'bot_slots') return (await tx.query(`select * from ${call}`, values)).rows
        return (await tx.query<{ r: unknown }>(`select ${call} as r`, values)).rows[0].r
      }),
  }
})

describe('reglas', () => {
  it('valida la firma de YCloud y rechaza cuerpo alterado, firma vieja o ausente', () => {
    const now = Date.now()
    const t = Math.floor(now / 1000)
    const body = '{"a":1}'
    const header = `t=${t},s=${createHmac('sha256', 'secreto').update(`${t}.${body}`).digest('hex')}`
    expect(verifySignature(body, header, 'secreto', now)).toBe(true)
    expect(verifySignature('{"a":2}', header, 'secreto', now)).toBe(false)
    expect(verifySignature(body, header, 'secreto', now + 400_000)).toBe(false)
    expect(verifySignature(body, null, 'secreto', now)).toBe(false)
    expect(verifySignature(body, header, '', now)).toBe(false)
  })
  it('reconoce audio e imagen y no acepta enlaces de otro dominio', () => {
    const audio = parseInbound(payload('+59170000000', { type: 'audio', audio: { link: 'https://api.ycloud.com/v2/media/1', mime_type: 'audio/ogg' } }))
    expect(audio).toMatchObject({ kind: 'audio', mediaUrl: 'https://api.ycloud.com/v2/media/1' })
    const bad = parseInbound(payload('+59170000000', { type: 'image', image: { link: 'https://ycloud.com.evil.test/x', caption: 'hola' } }))
    expect(bad).toMatchObject({ kind: 'other', mediaUrl: null, text: 'hola' })
    expect(parseInbound({ type: 'whatsapp.message.updated' })).toBeNull()
  })
  it.each([
    ['No puedo respirar y tengo la cara hinchada', 'emergency'],
    ['me golpeé la boca en un accidente', 'emergency'],
    ['Quiero hacer un reclamo', 'complaint'],
    ['me cobraron de más, devuélvanme mi dinero', 'complaint'],
    ['quiero hablar con una persona', 'human_request'],
    ['no me escriban más', 'opt_out'],
    ['cuánto cuesta una limpieza', null],
    ['quiero una cita el lunes', null],
  ])('triaje: %s', (t, kind) => expect(triage(t)).toBe(kind))
  it('solo un sí inequívoco confirma', () => {
    for (const t of ['sí', 'Si, confirmo', 'dale', 'ok perfecto', '👍', 'Confirme cita', 'Agéndeme por favor']) expect(isClearYes(t), t).toBe(true)
    for (const t of ['sí, pero mejor a las 16:00', 'no', '¿a qué hora sería?', 'tal vez', 'cambiemos de día', 'hola']) expect(isClearYes(t), t).toBe(false)
  })
  it('bloquea confirmaciones falsas, precios inventados y medicamentos', () => {
    const base = { allowedAmounts: [150], executedThisTurn: false, pendingProposal: true, hasAppointments: false }
    expect(reviewReply('Su cita quedó agendada para el lunes.', base)).toBe('false_booking')
    expect(reviewReply('¿Confirma que desea reservar esta cita?', base)).toBeNull()
    expect(reviewReply('Su cita quedó agendada.', { ...base, executedThisTurn: true })).toBeNull()
    expect(reviewReply('La limpieza cuesta Bs. 150.', base)).toBeNull()
    expect(reviewReply('La limpieza cuesta 99 bolivianos.', base)).toBe('unknown_price')
    expect(reviewReply('Puede tomar ibuprofeno.', base)).toBe('medication')
  })
})

describe('recorrido', () => {
  it('consulta horarios, propone, confirma y responde', async () => {
    const first = await send('+59175000001', 'quiero una consulta el lunes')
    expect(first.turn.route).toBe('agent')
    // El estado va aparte del historial (que vive en la memoria del agente) y no incluye los mensajes nuevos.
    const agentTurn = first.turn as { state?: string; context?: string }
    expect(agentTurn.state).toContain('No hay propuesta pendiente')
    expect(agentTurn.state).not.toContain('quiero una consulta el lunes')
    expect(agentTurn.context).toContain('quiero una consulta el lunes')
    const ref = { conversationId: first.conversationId, messageId: first.messageId }
    const slots = await actions.slots(db, { treatment: 'consulta', from: monday, to: monday, part: 'manana' })
    if (!slots.ok) throw new Error(slots.error)
    const treatment = slots.tratamiento
    const start = slots.horarios[0].startsAt
    expect(start.startsWith(monday)).toBe(true)

    const p = await actions.propose(db, { ...ref, action: 'book', treatment, startsAt: start, patientName: 'Ana Quispe', appointmentId: '' })
    expect(p.ok).toBe(true)
    expect(await actions.confirm(db, ref)).toMatchObject({ ok: false, error: 'NEEDS_CONFIRMATION' })
    const asked = await actions.reply(db, { messageId: first.messageId, text: '¿Confirma que desea reservar esta cita?', agent: 'agenda' })
    expect(asked).toMatchObject({ send: true, to: '+59175000001', from: '+59169909751' })

    const doubt = await send('+59175000001', 'sí, pero ¿puede ser más tarde?')
    expect(await actions.confirm(db, { conversationId: doubt.conversationId, messageId: doubt.messageId })).toMatchObject({ ok: false, error: 'NEEDS_CONFIRMATION' })
    const lie = await actions.reply(db, { messageId: doubt.messageId, text: 'Listo, su cita quedó agendada.', agent: 'agenda' })
    expect(lie).toMatchObject({ send: true })
    expect('text' in lie && lie.text).toContain('Prefiero que el equipo')
  })

  it('confirma de verdad con un sí claro', async () => {
    const first = await send('+59175000002', 'quiero una consulta')
    const ref = { conversationId: first.conversationId, messageId: first.messageId }
    const slots = await actions.slots(db, { treatment: 'consulta', from: monday, to: monday, part: 'tarde' })
    if (!slots.ok) throw new Error(slots.error)
    await actions.propose(db, { ...ref, action: 'book', treatment: slots.tratamiento, startsAt: slots.horarios[0].startsAt, patientName: 'Luis Mamani' })
    await actions.reply(db, { messageId: first.messageId, text: '¿Confirma?', agent: 'agenda' })
    const yes = await send('+59175000002', 'sí, confirmo')
    expect(await actions.confirm(db, { conversationId: yes.conversationId, messageId: yes.messageId })).toMatchObject({ ok: true, hecho: true })
    const done = await actions.reply(db, { messageId: yes.messageId, text: 'Su cita quedó agendada.', agent: 'agenda' })
    expect('text' in done && done.text).toBe('Su cita quedó agendada.')
  })

  it('muestra la agenda y reserva sin tratamiento: consulta de 30 minutos', async () => {
    const first = await send('+59175000009', 'a qué hora tiene libre')
    const ref = { conversationId: first.conversationId, messageId: first.messageId }
    const slots = await actions.slots(db, { treatment: '', from: monday, to: monday })
    if (!slots.ok) throw new Error(slots.error)
    expect(slots.tratamiento).toBe('Consulta')
    const startsAt = slots.horarios[0].startsAt
    expect(await actions.propose(db, { ...ref, action: 'book', startsAt, patientName: 'Rosa Choque' })).toMatchObject({ ok: true })
    await actions.reply(db, { messageId: first.messageId, text: '¿Confirma?', agent: 'agenda' })
    const yes = await send('+59175000009', 'sí, confirmo')
    expect(await actions.confirm(db, { conversationId: yes.conversationId, messageId: yes.messageId })).toMatchObject({ ok: true, servicio: 'Consulta' })
    const saved = await pg.query<{ min: number }>(
      'select (extract(epoch from ends_at - starts_at) / 60)::int as min from public.appointments where starts_at = $1 and treatment_id is null',
      [startsAt],
    )
    expect(saved.rows).toEqual([{ min: 30 }])
  })

  it('un reclamo no se contesta, avisa al equipo y el asistente sigue disponible', async () => {
    const r = await send('+59175000003', 'Quiero hacer un reclamo, me atendieron mal')
    expect(r.turn).toMatchObject({ route: 'stop', reason: 'complaint', send: false })
    expect((await send('+59175000003', 'hay espacio el lunes?')).turn.route).toBe('agent')
    const k = await pg.query("select kind, priority from public.wa_cases where conversation_id = $1", [r.conversationId])
    expect(k.rows).toEqual([{ kind: 'complaint', priority: 'high' }])
  })

  it('una urgencia recibe de inmediato la indicación fija y alerta al equipo', async () => {
    const r = await send('+59175000004', 'no puedo tragar y tengo hinchazón en el cuello')
    expect(r.turn).toMatchObject({ route: 'send', reason: 'emergency' })
    expect('text' in r.turn && r.turn.text).toContain('emergencias')
  })

  it('el agente conoce los descuentos vigentes y puede repetirlos', async () => {
    await pg.query("update public.bot_settings set discounts = 'Limpieza con Bs. 100 hasta fin de mes'")
    const r = await send('+59175000006', 'cuánto cuesta una limpieza')
    expect('state' in r.turn && r.turn.state).toContain('Limpieza con Bs. 100')
    const said = await actions.reply(db, { messageId: r.messageId, text: 'Tenemos limpieza con Bs. 100.', agent: 'ventas' })
    expect('text' in said && said.text).toBe('Tenemos limpieza con Bs. 100.')
  })

  it('un fallo del flujo avisa al paciente y deriva', async () => {
    const r = await send('+59175000005', 'hola')
    expect(await actions.failure(db, { messageId: r.messageId, reason: 'modelo caído' })).toMatchObject({ send: true })
  })
})
