// Operaciones que n8n puede pedirle a la plataforma. La base llega como parametro para probarlas contra PGlite.
import { z } from 'zod'
import { formatBs } from '@/lib/domain/money'
import { normalizeName } from '@/lib/domain/text'
import { addDays, localDate, todayLaPaz } from '@/lib/domain/time'
import { MESSAGES, amountsIn, asksToBook, isClearYes, offeredSlot, otherPersonName, parseInbound, plainRequest, reviewReply, triage, type Escalation } from './rules'
import { sendDoctorAlert, type DoctorAlert } from './mail'

export type BotDb = { rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown> }
type TurnState = {
  conversationId: string
  phone: string
  businessNumber: string | null
  text: string
  executedThisTurn: boolean
  pendingProposal: boolean
}

type Treatment = { id: string; name: string; durationMin: number; priceCents: number | null }
type Catalog = {
  clinic: { name: string; address: string | null; phone: string | null }
  sharePrices: boolean
  ackComplaints: boolean
  info: string
  discounts: string
  hours: { weekday: number; closed: boolean; opens: string | null; closes: string | null }[]
  holidays: { date: string; name: string }[]
  treatments: Treatment[]
}
type Appointment = { id: string; startsAt: string; status: string; treatmentId: string | null; treatment: string | null; patientName?: string }
type Claim = {
  proceed: boolean
  reason?: string
  retry?: boolean
  conversationId: string
  phone: string
  businessNumber: string | null
  profileName: string | null
  patientName: string | null
  leadStage: string
  fromAd: string | null
  pending: { kind: string; body: string | null }[]
  history: { direction: 'in' | 'out'; body: string }[]
  proposal: { action: string; startsAt: string; patientName: string | null; treatment: string | null } | null
  appointments: Appointment[]
}

const TZ = 'America/La_Paz'
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
export const when = (iso: string) =>
  new Intl.DateTimeFormat('es-BO', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
/** ISO con desfase de La Paz: es lo que el modelo devuelve al proponer. */
const localIso = (iso: string) => new Date(new Date(iso).getTime() - 4 * 3_600_000).toISOString().slice(0, 16) + ':00-04:00'

const ERRORS: Record<string, string> = {
  SLOT_TAKEN: 'Ese horario no está disponible. Consulte de nuevo y ofrezca otras opciones.',
  NAME_REQUIRED: 'Falta el nombre y apellido de la persona que se atenderá.',
  TOO_MANY: 'Ya hay demasiadas citas futuras desde este número. Derive a recepción.',
  NO_PROPOSAL: 'No hay nada por confirmar. Primero use gestionar_cita.',
  EXPIRED: 'La propuesta venció. Vuelva a consultar horarios y proponer.',
  NEEDS_CONFIRMATION: 'Aún no hay un sí claro. Responda solo «¿Me confirma con un *Sí*?», sin repetir el resumen.',
  HUMAN_MODE: 'La conversación está en manos del equipo. No haga cambios.',
  NOT_FOUND: 'No se encontró ese dato para este paciente.',
  INVALID_PAYLOAD: 'Faltan datos. Revise tratamiento, fecha y hora.',
  BAD_RANGE: 'El rango de fechas no es válido (máximo 31 días).',
}
const codeOf = (e: unknown) => Object.keys(ERRORS).find((k) => String((e as Error)?.message ?? e).includes(k))
/** El modelo recibe el motivo y puede corregirse; lo desconocido se propaga. */
async function tool<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, ...(await run()) }
  } catch (e) {
    const code = codeOf(e)
    if (!code) throw e
    return { ok: false as const, error: code, instruction: ERRORS[code] }
  }
}

const uuid = z.uuid()
const optional = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' || v === null || v === 'null' ? undefined : v), s.optional())
const turnRef = z.object({ conversationId: uuid, messageId: uuid })
const KIND = z.enum(['complaint', 'emergency', 'human_request', 'billing', 'appointment', 'clinical', 'technical', 'other'])

const catalog = async (db: BotDb) => (await db.rpc('bot_catalog', {})) as Catalog
const turnState = async (db: BotDb, messageId: string) => (await db.rpc('bot_turn_state', { p_message: messageId })) as TurnState | null

/** Sin tratamiento (o sin catalogo cargado) devuelve null: la agenda trata la cita como consulta de 30 minutos. */
async function findTreatment(db: BotDb, ref: string | undefined) {
  if (!ref) return null
  const list = (await catalog(db)).treatments
  if (!list.length) return null
  const wanted = normalizeName(ref)
  const hit = list.find((t) => t.id === ref) ?? list.find((t) => normalizeName(t.name) === wanted)
  const partial = list.filter((t) => normalizeName(t.name).includes(wanted))
  const found = hit ?? (partial.length === 1 ? partial[0] : undefined)
  if (!found) throw new Error('NOT_FOUND')
  return found
}

function describeCatalog(c: Catalog) {
  const hours = c.hours.map((h) => `${DAYS[h.weekday]}: ${h.closed ? 'cerrado' : `${h.opens?.slice(0, 5)} a ${h.closes?.slice(0, 5)}`}`)
  return {
    clinica: c.clinic.name,
    direccion: c.clinic.address ?? 'No registrada: la confirma el equipo.',
    telefono: c.clinic.phone ?? 'No registrado.',
    horarios: hours,
    feriados: c.holidays.map((h) => `${h.date} ${h.name}`),
    precios: c.sharePrices ? 'Autorizados solo los que aparecen en cada tratamiento.' : 'NO autorizados: indique que el equipo los confirma.',
    tratamientos: c.treatments.map((t) => ({ id: t.id, nombre: t.name, minutos: t.durationMin, ...(t.priceCents ? { precio: formatBs(t.priceCents) } : {}) })),
    descuentos: c.discounts || 'No hay descuentos vigentes.',
    informacionAutorizada: c.info || 'Sin información adicional.',
  }
}

/** Contexto que se entrega a los agentes. Se arma aqui para que n8n no decida que datos ve el modelo. */
/** Datos del momento (sin historial ni mensajes nuevos): van al sistema del agente; el historial vive en su memoria. */
/** Por qué la clínica no atiende esa fecha (según el CRM), o null si abre. Sin horarios cargados no se afirma nada. */
function closedWhy(date: string, c: Pick<Catalog, 'hours' | 'holidays'>) {
  const holiday = c.holidays.find((h) => h.date === date)
  if (holiday) return `feriado: ${holiday.name}`
  const h = c.hours.find((x) => x.weekday === new Date(`${date}T12:00:00Z`).getUTCDay())
  return c.hours.length && (!h || h.closed) ? 'no se atiende ese día' : null
}

const dayName = (date: string) => `${DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]} ${date}`

/** Primera fecha abierta a partir de la indicada. */
function nextOpen(date: string, c: Pick<Catalog, 'hours' | 'holidays'>) {
  let day = date
  for (let i = 0; i < 14 && closedWhy(day, c); i++) day = addDays(day, 1)
  return day
}

/** Los nombres los escribe cualquiera y van al mensaje de sistema: solo letras, pocas palabras, sin saltos de línea. */
const safeName = (name: string | null | undefined) =>
  (name ?? '').replace(/[^\p{L}\p{M}' -]+/gu, ' ').trim().split(/\s+/).slice(0, 5).join(' ').slice(0, 60)

function stateOf(t: Claim, c: Catalog) {
  const mark = (date: string) => (closedWhy(date, c) ? `${dayName(date)} (CERRADO)` : dayName(date))
  return [
    `Fecha y hora actual en La Paz: ${when(new Date().toISOString())} (hoy es ${mark(todayLaPaz())}).`,
    `Mañana: ${mark(addDays(todayLaPaz(), 1))}. Próximos días: ${[1, 2, 3, 4, 5, 6, 7].map((i) => mark(addDays(todayLaPaz(), i))).join(', ')}.`,
    'En los días marcados (CERRADO) no se atiende: nunca los ofrezca. Si piden uno, también diciendo «mañana», diga que ese día no atendemos y proponga el siguiente día abierto.',
    c.clinic.address ? `Dirección: ${c.clinic.address}.` : '',
    `Nombre de perfil de WhatsApp (no verificado): ${safeName(t.profileName) || 'desconocido'}.`,
    t.patientName ? `Paciente registrado con este número: ${safeName(t.patientName)}.` : 'Este número no está registrado como paciente.',
    t.fromAd ? `Llegó desde el anuncio: ${t.fromAd.replace(/\s+/g, ' ').slice(0, 80)}.` : '',
    `Etapa comercial: ${t.leadStage}.`,
    c.discounts
      ? `DESCUENTOS VIGENTES (menciónelos si pregunta precio o duda; ofrezca solo estos, sin calcular precios finales ni inventar otros):\n${c.discounts}`
      : 'No hay descuentos vigentes: no ofrezca ninguno.',
    t.appointments.length
      ? `Citas futuras:\n${t.appointments.map((a) => `- id ${a.id} · ${a.treatment ?? 'consulta'} · ${when(a.startsAt)} · ${a.status}${a.patientName ? ` · de ${safeName(a.patientName)}` : ''}`).join('\n')}`
      : 'No tiene citas futuras.',
    t.proposal
      ? `PROPUESTA PENDIENTE DE CONFIRMAR: ${t.proposal.action} · ${t.proposal.treatment ?? ''} · ${when(t.proposal.startsAt)} · ${safeName(t.proposal.patientName)}.`
      : 'No hay propuesta pendiente.',
    `Tratamientos disponibles: ${c.treatments.map((x) => x.name).join(', ') || 'ninguno cargado. Agende igual como consulta de 30 minutos, sin pedir tratamiento.'}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Contexto completo (para el enrutador): estado + conversación reciente + mensajes nuevos. */
function brief(t: Claim, c: Catalog) {
  return [
    stateOf(t, c),
    '',
    'Conversación reciente:',
    ...t.history.map((h) => `${h.direction === 'in' ? 'Paciente' : 'Asistente'}: ${h.body}`),
    '',
    'Mensajes nuevos del paciente (responda a esto):',
    ...t.pending.map((p) => `Paciente: ${p.body || '[contenido sin texto]'}`),
  ].join('\n')
}

/** Ejecuta la propuesta. Toda reserva nueva avisa al equipo del QR aqui, la haga el modelo o la plataforma. */
async function booked(db: BotDb, conversationId: string, messageId: string) {
  const r = (await db.rpc('bot_confirm', { p_conversation: conversationId, p_message: messageId })) as { action: string; startsAt: string; treatment: string | null; patientName: string | null }
  const address = (await catalog(db)).clinic.address
  const done = { hecho: true, accion: r.action, nombre: r.patientName, servicio: r.treatment ?? 'Consulta', fechaYHora: when(r.startsAt), direccion: r.action === 'cancel' ? undefined : address }
  if (r.action === 'book') {
    await openCase(db, { p_conversation: conversationId, p_kind: 'billing', p_priority: 'normal', p_summary: `Enviar QR Bs 150 · ${done.nombre} · ${done.fechaYHora}` })
  }
  return done
}

/** Lo que se le escribe al paciente cuando la plataforma confirma sin pasar por el modelo. */
function confirmationText(done: { accion: string; direccion?: string | null }, startsAt: string) {
  if (done.accion === 'cancel') return 'Listo, su cita quedó cancelada. ¿Desea que le busque otra fecha? 😊'
  const day = new Intl.DateTimeFormat('es-BO', { timeZone: TZ, weekday: 'long', day: 'numeric' }).format(new Date(startsAt)).replace(',', '')
  const when = `*${day} a las ${localIso(startsAt).slice(11, 16)}*`
  if (done.accion === 'reschedule') return `Listo, su cita quedó reprogramada para el ${when} ✅ ¡Le esperamos! 😊`
  return `Listo, su cita quedó agendada para el ${when} ✅\n📍 ${done.direccion}\nAhora le enviamos el QR de *Bs 150* (se le devuelven al llegar). ¡Le esperamos! 😊`
}

/**
 * Red de seguridad: el paciente pidio dia y hora y el modelo volvio a preguntar. Se agenda aqui, sin depender de el.
 * Devuelve el texto de confirmacion, o null si no esta claro (se envia lo que escribio el agente).
 */
async function bookAsked(db: BotDb, state: TurnState, messageId: string) {
  if (!/\b(hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado)\b/.test(normalizeName(state.text))) return null
  const today = todayLaPaz()
  const rows = ((await db.rpc('bot_slots', { p_treatment: null, p_from: today, p_to: addDays(today, 6) })) ?? []) as { slot_start: string }[]
  const asked = [...new Set(rows.map((r) => new Date(r.slot_start).toISOString()))].filter((s) => asksToBook(state.text, localIso(s), today))
  if (asked.length !== 1) return null
  // Cita para otra persona: nunca se agenda a nombre de quien escribe.
  const other = otherPersonName([state.text, ...((await db.rpc('bot_recent_inbound', { p_message: messageId })) as string[])])
  if (other === '') return null
  try {
    const r = (await db.rpc('bot_propose', {
      p_conversation: state.conversationId, p_action: 'book', p_treatment: null, p_starts_at: asked[0],
      p_patient_name: other, p_appointment: null, p_note: null,
    })) as { proposalId: string; patientName: string }
    // Dio un nombre y no quedo guardado: no se agenda a nombre de otro.
    const said = normalizeName(state.text)
    if (/\b(me llamo|mi llamo|mi nombre es)\b/.test(said) && !said.includes(normalizeName(r.patientName).split(' ')[0])) return null
    await db.rpc('bot_accept_proposal', { p_proposal: r.proposalId, p_message: messageId })
    const done = await booked(db, state.conversationId, messageId)
    return confirmationText(done, asked[0])
  } catch (e) {
    if (!codeOf(e)) throw e
    return null
  }
}

/** La pregunta nombra un día distinto al de la propuesta. */
function contradictsDay(asked: string, startsAt: string) {
  const t = normalizeName(asked)
  const days = t.match(/\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/g)
  const weekday = new Intl.DateTimeFormat('es', { timeZone: TZ, weekday: 'long' }).format(new Date(startsAt))
  return !!days && !days.includes(normalizeName(weekday))
}

async function bookOffered(db: BotDb, conversationId: string, messageId: string, asked: string, text: string) {
  const today = todayLaPaz()
  const rows = ((await db.rpc('bot_slots', { p_treatment: null, p_from: today, p_to: addDays(today, 6) })) ?? []) as { slot_start: string }[]
  const startsAt = offeredSlot(asked, [...new Set(rows.map((r) => localIso(r.slot_start)))], today)
  if (!startsAt || !(isClearYes(text) || asksToBook(text, startsAt, today))) return null
  const other = otherPersonName([text, ...((await db.rpc('bot_recent_inbound', { p_message: messageId })) as string[])])
  if (other === '') return null
  try {
    const r = (await db.rpc('bot_propose', {
      p_conversation: conversationId, p_action: 'book', p_treatment: null, p_starts_at: startsAt,
      p_patient_name: other, p_appointment: null, p_note: null,
    })) as { proposalId: string }
    await db.rpc('bot_accept_proposal', { p_proposal: r.proposalId, p_message: messageId })
    return confirmationText(await booked(db, conversationId, messageId), startsAt)
  } catch (e) {
    // Sin nombre, horario ya ocupado, etc.: lo resuelve el agente.
    if (!codeOf(e)) throw e
    return null
  }
}

async function reply(db: BotDb, messageId: string, text: string | null, agent: string) {
  const state = await turnState(db, messageId)
  if (!state) return { send: false as const }
  try {
    const replyMessageId = (await db.rpc('bot_finish_turn', { p_message: messageId, p_text: text, p_agent: agent })) as string | null
    if (!text || !replyMessageId) return { send: false as const }
    return { send: true as const, text, replyMessageId, to: state.phone, from: state.businessNumber }
  } catch (e) {
    // Otra ejecucion o una persona ya cerro este turno: no se envia nada.
    if (String((e as Error).message).includes('ALREADY_ANSWERED')) return { send: false as const }
    throw e
  }
}

/** Abre el caso. Si requiere al doctor, le escribe al correo; un fallo de correo nunca corta la respuesta al paciente. */
async function openCase(db: BotDb, args: { p_conversation: string; p_kind: string; p_priority: string; p_summary: string }) {
  const caseId = (await db.rpc('bot_handoff', args)) as string
  try {
    const alert = (await db.rpc('bot_case_alert', { p_case: caseId })) as DoctorAlert | null
    if (alert) await sendDoctorAlert(alert)
  } catch (e) {
    console.error('bot', 'aviso al doctor', (e as Error).message)
  }
  return caseId
}

/** Urgencia, reclamo, pedido de persona o baja: texto fijo (o silencio) y, salvo la baja, pasa a una persona. */
async function escalate(db: BotDb, messageId: string, kind: Escalation, summary: string) {
  const state = await turnState(db, messageId)
  if (!state) return { send: false as const }
  const c = await catalog(db)
  if (kind === 'opt_out') {
    await db.rpc('bot_opt_out', { p_conversation: state.conversationId })
    return reply(db, messageId, MESSAGES.optOut, 'baja')
  }
  let alerted = true
  try {
    await openCase(db, {
      p_conversation: state.conversationId,
      p_kind: kind,
      p_priority: kind === 'emergency' ? 'urgent' : kind === 'complaint' ? 'high' : 'normal',
      p_summary: summary || state.text,
    })
  } catch (e) {
    // La indicación de urgencia sale aunque el aviso al equipo falle, y sin decir que se avisó.
    if (kind !== 'emergency') throw e
    alerted = false
    console.error('bot', 'aviso de urgencia', (e as Error).message)
  }
  const text = kind === 'emergency' ? MESSAGES.emergency(c.clinic.phone ?? '', alerted) : kind === 'human_request' ? MESSAGES.human : c.ackComplaints ? MESSAGES.complaintAck : null
  return reply(db, messageId, text, kind)
}

export const actions = {
  /** Cuerpo crudo de YCloud; la firma ya se verifico en la ruta. */
  async inbound(db: BotDb, body: unknown) {
    const m = parseInbound(body)
    if (!m) return { action: 'ignore' as const, reason: 'event' }
    const media = m.kind === 'audio' || m.kind === 'image'
    const r = (await db.rpc('bot_inbound', {
      p_phone: m.from, p_name: m.name, p_provider_id: m.providerId, p_kind: m.kind, p_body: m.text, p_ready: !media, p_referral: m.referral, p_business: m.to,
    })) as { duplicate: boolean; throttled: boolean; conversationId: string; messageId?: string }
    if (r.duplicate || r.throttled || !r.messageId) return { action: 'ignore' as const, reason: r.throttled ? 'throttled' : 'duplicate' }
    return { action: 'process' as const, conversationId: r.conversationId, messageId: r.messageId, kind: m.kind, mediaUrl: m.mediaUrl, caption: m.text }
  },

  async content(db: BotDb, body: unknown) {
    const p = z.object({ messageId: uuid, kind: z.enum(['audio', 'image']), text: z.string().max(8000).default(''), caption: z.string().max(2000).default('') }).parse(body)
    const label = p.kind === 'audio' ? 'Audio transcrito' : 'Imagen recibida (descripción no diagnóstica)'
    const content = `${label}: ${p.text.trim() || 'no se pudo procesar'}${p.caption ? `. Texto adjunto: ${p.caption}` : ''}`
    await db.rpc('bot_set_content', { p_message: p.messageId, p_body: content })
    return { ok: true }
  },

  async turn(db: BotDb, body: unknown) {
    const p = z.object({ messageId: uuid }).parse(body)
    const t = (await db.rpc('bot_claim_turn', { p_message: p.messageId })) as Claim
    if (!t.proceed) return { route: t.retry ? ('wait' as const) : ('stop' as const), reason: t.reason }
    const text = t.pending.map((x) => x.body ?? '').join('\n')
    if (t.pending.every((x) => /^(Audio transcrito|Imagen recibida \(descripción no diagnóstica\)): no se pudo procesar$/.test(x.body ?? ''))) {
      const r = await reply(db, p.messageId, MESSAGES.unreadable, 'medio')
      return { route: r.send ? ('send' as const) : ('stop' as const), reason: 'unreadable', ...r }
    }
    const kind = triage(text)
    if (kind) {
      const r = await escalate(db, p.messageId, kind, text)
      return { route: r.send ? ('send' as const) : ('stop' as const), reason: kind, ...r }
    }
    // Un «sí» a lo que se acaba de preguntar se ejecuta aquí: el modelo a veces vuelve a preguntar en vez de confirmar.
    const asked = [...t.history].reverse().find((h) => h.direction === 'out')?.body ?? ''
    const q = t.proposal
    // Mover una cita solo si se habló de cambiarla: el modelo a veces lo prepara cuando el paciente pide una nueva.
    const moving = /reprogram|cambi|mover|muevo|pasar|paso/i.test([asked, text, ...((await db.rpc('bot_recent_inbound', { p_message: p.messageId })) as string[])].join(' '))
    // La propuesta guardada sirve solo si es la que se acaba de preguntar; las anteriores quedan obsoletas.
    const sameAsAsked =
      !!q &&
      asked.includes(localIso(q.startsAt).slice(11, 16)) &&
      (q.action !== 'reschedule' || moving) &&
      !contradictsDay(asked, localIso(q.startsAt))
    const accepted =
      !!q &&
      sameAsAsked &&
      asked.includes('?') &&
      // Cancelar solo se ejecuta si lo que se preguntó fue cancelar.
      (q.action !== 'cancel' || /cancel/i.test(asked)) &&
      (isClearYes(text) || (q.action === 'book' && asksToBook(text, localIso(q.startsAt), todayLaPaz())))
    if (t.proposal && accepted) {
      const done = await tool(() => booked(db, t.conversationId, p.messageId))
      if (done.ok) {
        const r = await reply(db, p.messageId, confirmationText(done, t.proposal.startsAt), 'agenda')
        return { route: r.send ? ('send' as const) : ('stop' as const), reason: 'confirmed', ...r }
      }
    }
    // Dijo sí a la hora recién ofrecida y no hay propuesta de esa hora (ninguna, o una vieja): se agenda sin volver a preguntar.
    if (!sameAsAsked) {
      const confirmation = await bookOffered(db, t.conversationId, p.messageId, asked, text)
      if (confirmation) {
        const r = await reply(db, p.messageId, confirmation, 'agenda')
        return { route: r.send ? ('send' as const) : ('stop' as const), reason: 'confirmed', ...r }
      }
    }
    const cat = await catalog(db)
    return { route: 'agent' as const, conversationId: t.conversationId, messageId: p.messageId, message: text, state: stateOf(t, cat), context: brief(t, cat) }
  },

  /** El enrutador (modelo) detecto algo que las reglas no. */
  async escalate(db: BotDb, body: unknown) {
    const p = turnRef.extend({ kind: z.enum(['emergency', 'complaint', 'human_request']), summary: z.string().max(1000).default('') }).parse(body)
    return escalate(db, p.messageId, p.kind, p.summary)
  },

  async catalog(db: BotDb) {
    return { ok: true, ...describeCatalog(await catalog(db)) }
  },

  /** Nombre y edad del paciente: se guardan en el CRM antes de agendar. */
  contact(db: BotDb, body: unknown) {
    const p = turnRef.extend({ name: z.string().min(3).max(120), age: optional(z.coerce.number().int().min(0).max(120)) }).parse(body)
    return tool(async () => {
      const state = await turnState(db, p.messageId)
      if (!state || state.conversationId !== p.conversationId) throw new Error('NOT_FOUND')
      if (!/^[\p{L}\p{M}' .-]+$/u.test(p.name)) throw new Error('NAME_REQUIRED')
      await db.rpc('bot_save_contact', { p_conversation: p.conversationId, p_name: p.name, p_age: p.age ?? null })
      return { guardado: true, instruccion: 'Datos guardados en el CRM. Siga con la cita sin volver a pedirlos.' }
    })
  },

  slots(db: BotDb, body: unknown) {
    const p = z.object({
      treatment: optional(z.string()), from: optional(z.iso.date()), to: optional(z.iso.date()), part: optional(z.enum(['manana', 'tarde'])),
    }).parse(body)
    return tool(async () => {
      const treatment = await findTreatment(db, p.treatment)
      const today = todayLaPaz()
      const asked = p.from && p.from > today ? p.from : today
      const cat = await catalog(db)
      // Si la fecha pedida esta cerrada, se buscan horas desde el siguiente dia abierto.
      const why = p.from ? closedWhy(asked, cat) : null
      const from = why ? nextOpen(asked, cat) : asked
      const last = addDays(from, 31)
      const to = p.to && p.to >= from ? (p.to > last ? last : p.to) : why ? from : addDays(from, 6)
      const rows = ((await db.rpc('bot_slots', { p_treatment: treatment?.id ?? null, p_from: from, p_to: to })) ?? []) as { slot_start: string }[]
      const hour = (iso: string) => Number(localIso(iso).slice(11, 13))
      const all = rows.map((r) => new Date(r.slot_start).toISOString()).filter((s) => !p.part || (p.part === 'manana' ? hour(s) < 13 : hour(s) >= 13))
      const byDay = new Map<string, string[]>()
      for (const s of all) byDay.set(localDate(s), [...(byDay.get(localDate(s)) ?? []), s])
      const days = [...byDay.values()].slice(0, 3)
      // Solo tres: repartidos en el dia pedido, o uno por dia (manana, mediodia, tarde) si el rango es amplio.
      const spread = (d: string[], i: number) => d[Math.min(d.length - 1, Math.floor((d.length * i) / 3))]
      const picked = days.length === 1 ? [...new Set([0, 1, 2].map((i) => spread(days[0], i)))] : days.map((d, i) => spread(d, i))
      const hours = cat.hours
      const minutes = (hm: string | null) => Number(hm?.slice(0, 2)) * 60 + Number(hm?.slice(3, 5))
      // Libre: quedan al menos tres de cada cuatro turnos de 30 minutos del dia (o de la media jornada pedida).
      const free = days.length > 0 && days.every((d) => {
        const h = hours.find((x) => x.weekday === new Date(`${localDate(d[0])}T12:00:00Z`).getUTCDay())
        return !!h && !h.closed && d.length >= ((minutes(h.closes) - minutes(h.opens)) / 30) * (p.part ? 0.35 : 0.75)
      })
      return {
        tratamiento: treatment?.name ?? 'Consulta',
        agendaLibre: free,
        horarios: picked.map((s) => ({ startsAt: localIso(s), texto: when(s) })),
        nota: [
          why ? `El ${dayName(asked)} la clínica está CERRADA (${why}): dígalo así, no ofrezca ese día; las horas de abajo son del ${dayName(from)}.` : '',
          !picked.length ? 'Sin horarios en ese rango: pruebe otras fechas.'
            : free ? 'Agenda libre: dígalo así, que puede venir a la hora que prefiera, y sugiera una.' : 'Ofrezca solo estos.',
        ].filter(Boolean).join(' '),
      }
    })
  },

  propose(db: BotDb, body: unknown) {
    const p = turnRef.extend({
      action: z.enum(['book', 'reschedule', 'cancel']), treatment: optional(z.string()), startsAt: optional(z.string()),
      patientName: optional(z.string().max(120)), appointmentId: optional(uuid), note: optional(z.string().max(300)),
    }).parse(body)
    return tool(async () => {
      let start: string | null = null
      if (p.startsAt) {
        const iso = /[zZ]|[+-]\d\d:\d\d$/.test(p.startsAt) ? p.startsAt : `${p.startsAt.replace(' ', 'T')}-04:00`
        if (Number.isNaN(Date.parse(iso))) throw new Error('INVALID_PAYLOAD')
        start = new Date(iso).toISOString()
      }
      if (start && p.action !== 'cancel') {
        const cat = await catalog(db)
        const day = localDate(start)
        const why = closedWhy(day, cat)
        if (why) return { hecho: false, instruccion: `El ${dayName(day)} la clínica está CERRADA (${why}). Dígalo y ofrezca el ${dayName(nextOpen(day, cat))}. No se agendó nada.` }
      }
      const treatment = await findTreatment(db, p.treatment)
      const turn = p.action === 'book' ? await turnState(db, p.messageId) : null
      const state = turn?.conversationId === p.conversationId ? turn : null
      const said = state ? [state.text, ...((await db.rpc('bot_recent_inbound', { p_message: p.messageId })) as string[])] : []
      // Cita para otra persona: sin su nombre no queda a nombre de quien escribe.
      const other = !p.patientName && said.length ? otherPersonName(said) : null
      if (other === '') throw new Error('NAME_REQUIRED')
      const r = (await db.rpc('bot_propose', {
        p_conversation: p.conversationId, p_action: p.action, p_treatment: treatment?.id ?? null, p_starts_at: start,
        p_patient_name: p.patientName ?? other, p_appointment: p.appointmentId ?? null, p_note: p.note ?? null,
      })) as { proposalId: string; patientName: string | null; treatment: string | null; startsAt: string }
      if (state) {
        const doubts = /[?¿]|\b(no|pero|espera\w*)\b/i.test(plainRequest(state.text))
        if (!doubts && said.some((text) => asksToBook(text, localIso(r.startsAt), todayLaPaz()))) {
          await db.rpc('bot_accept_proposal', { p_proposal: r.proposalId, p_message: p.messageId })
          return booked(db, p.conversationId, p.messageId)
        }
      }
      return { resumen: { accion: p.action, nombre: r.patientName, servicio: r.treatment ?? 'Consulta', fechaYHora: when(r.startsAt) }, instruccion: 'En una línea, diga día y hora y pregunte si confirma. Todavía NO está hecho.' }
    })
  },

  confirm(db: BotDb, body: unknown) {
    const p = turnRef.parse(body)
    return tool(async () => {
      const state = await turnState(db, p.messageId)
      if (!state || state.conversationId !== p.conversationId) throw new Error('NOT_FOUND')
      if (!isClearYes(state.text)) throw new Error('NEEDS_CONFIRMATION')
      return booked(db, p.conversationId, p.messageId)
    })
  },

  lead(db: BotDb, body: unknown) {
    const p = turnRef.extend({
      stage: z.enum(['new', 'interested', 'hot', 'lost']), score: z.coerce.number().int().min(0).max(100),
      interest: optional(z.string().max(200)), note: optional(z.string().max(500)),
    }).parse(body)
    return tool(async () => {
      await db.rpc('bot_lead', { p_conversation: p.conversationId, p_stage: p.stage, p_score: p.score, p_interest: p.interest ?? null, p_note: p.note ?? null })
      return { registrado: true }
    })
  },

  handoff(db: BotDb, body: unknown) {
    const p = turnRef.extend({ kind: KIND, summary: z.string().min(1).max(1000) }).parse(body)
    return tool(async () => {
      await openCase(db, { p_conversation: p.conversationId, p_kind: p.kind, p_priority: ['emergency', 'complaint'].includes(p.kind) ? 'high' : 'normal', p_summary: p.summary })
      const instruccion = p.kind === 'appointment'
        ? 'Diga claro que la cita aún NO está agendada y que recepción se la confirma. No la llame «solicitud». No prometa plazos.'
        : 'Avise brevemente que ya avisó al equipo. No prometa plazos y siga ayudando con la agenda.'
      return { derivado: true, instruccion }
    })
  },

  /** Ultima barrera antes de enviar lo que escribio un agente. */
  async reply(db: BotDb, body: unknown) {
    const p = z.object({ messageId: uuid, text: z.string().trim().min(1).max(4000), agent: z.string().max(40).default('agente') }).parse(body)
    const state = await turnState(db, p.messageId)
    if (!state) return { send: false as const }
    const confirmation = state.executedThisTurn ? null : await bookAsked(db, state, p.messageId)
    if (confirmation) return reply(db, p.messageId, confirmation, p.agent)
    const c = await catalog(db)
    const allowedAmounts = [...c.treatments.flatMap((t) => (t.priceCents ? [t.priceCents / 100] : [])), ...amountsIn(c.info), ...amountsIn(c.discounts)]
    const upcoming = (await db.rpc('bot_appointments', { p_conversation: state.conversationId })) as unknown[]
    const violation = reviewReply(p.text, { allowedAmounts, executedThisTurn: state.executedThisTurn, pendingProposal: state.pendingProposal, hasAppointments: upcoming.length > 0 })
    if (!violation) return reply(db, p.messageId, p.text, p.agent)
    await openCase(db, {
      p_conversation: state.conversationId,
      p_kind: violation === 'false_booking' ? 'appointment' : violation === 'unknown_price' || violation === 'false_payment' ? 'billing' : 'clinical',
      p_priority: 'high',
      p_summary: `Respuesta bloqueada (${violation}). Consulta: ${state.text}`.slice(0, 1000),
    })
    return reply(db, p.messageId, MESSAGES.blocked, 'control')
  },

  /** Algo fallo en n8n (modelo caido, medio ilegible...). */
  async failure(db: BotDb, body: unknown) {
    const p = z.object({ messageId: uuid, reason: z.string().max(500).default('Error en el flujo') }).parse(body)
    const state = await turnState(db, p.messageId)
    if (!state) return { send: false as const }
    await openCase(db, { p_conversation: state.conversationId, p_kind: 'technical', p_priority: 'high', p_summary: `${p.reason}. Consulta: ${state.text}`.slice(0, 1000) })
    return reply(db, p.messageId, MESSAGES.failure, 'falla')
  },

  async delivery(db: BotDb, body: unknown) {
    const p = z.object({ replyMessageId: uuid, status: z.enum(['sent', 'failed']) }).parse(body)
    await db.rpc('bot_delivery', { p_message: p.replyMessageId, p_status: p.status })
    return { ok: true }
  },

  /** Recordatorios y seguimientos que n8n debe enviar. */
  async jobs(db: BotDb) {
    type Job = { messageId: string; to: string; from: string | null; name: string | null }
    const r = (await db.rpc('bot_jobs', {})) as { reminders: (Job & { startsAt: string })[]; followups: (Job & { interest: string | null })[]; stale: number }
    const first = (n: string | null) => (n ?? '').trim().split(/\s+/)[0] ?? ''
    const items = []
    for (const x of r.reminders) {
      const text = `Hola ${first(x.name)} 👋 Le recordamos su cita en Alquimia Dental el ${when(x.startsAt)}. Si necesita cambiarla, responda este mensaje.`
      await db.rpc('bot_set_body', { p_message: x.messageId, p_body: text })
      items.push({ type: 'reminder' as const, replyMessageId: x.messageId, to: x.to, from: x.from, text, templateParams: [first(x.name), when(x.startsAt)] })
    }
    for (const x of r.followups) {
      const text = `Hola${x.name ? ` ${first(x.name)}` : ''} 😊 ¿Le quedó alguna duda${x.interest ? ` sobre ${x.interest}` : ''}? Si gusta, le ayudo a encontrar un horario. Si prefiere no recibir más mensajes, escriba «baja».`
      await db.rpc('bot_set_body', { p_message: x.messageId, p_body: text })
      items.push({ type: 'followup' as const, replyMessageId: x.messageId, to: x.to, from: x.from, text, templateParams: [] as string[] })
    }
    return { items, stale: r.stale }
  },
}
export type Action = keyof typeof actions
