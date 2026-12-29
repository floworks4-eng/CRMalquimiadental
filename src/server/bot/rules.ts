// Reglas del asistente de WhatsApp que NO se dejan al criterio del modelo. Funciones puras (sin red ni base).
import { createHmac, timingSafeEqual } from 'node:crypto'
import { normalizeName } from '@/lib/domain/text'

/* ───────── Webhook de YCloud ───────── */

/** Cabecera `t=<unix>,s=<hex>`; se firma `t.cuerpo` con HMAC-SHA256. */
export function verifySignature(rawBody: string, header: string | null, secret: string, nowMs = Date.now()) {
  if (!header || !secret) return false
  const parts = header.split(',').map((p) => p.trim().split('='))
  const t = parts.find(([k]) => k === 't')?.[1]
  if (!t || Math.abs(nowMs / 1000 - Number(t)) > 300 || !Number.isFinite(Number(t))) return false
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest()
  return parts
    .filter(([k]) => k === 's')
    .some(([, v]) => {
      const got = Buffer.from(v ?? '', 'hex')
      return got.length === expected.length && timingSafeEqual(got, expected)
    })
}

export type Inbound = {
  providerId: string
  from: string
  to: string
  name: string | null
  kind: 'text' | 'audio' | 'image' | 'other'
  text: string
  mediaUrl: string | null
  referral: Record<string, unknown> | null
}

// La clave de YCloud viaja en la descarga: solo se acepta un enlace de su dominio.
const ycloudUrl = (u: unknown) => {
  try {
    const url = new URL(String(u))
    return url.protocol === 'https:' && (url.hostname === 'ycloud.com' || url.hostname.endsWith('.ycloud.com')) ? url.href : null
  } catch {
    return null
  }
}

type Obj = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export function parseInbound(payload: unknown): Inbound | null {
  const body = payload as Obj
  if (body?.type !== 'whatsapp.inbound_message.received') return null
  const m: Obj = body.whatsappInboundMessage ?? {}
  if (!m.id || !m.from || !m.to || m.groupId) return null
  const phone = (v: string) => (v.startsWith('+') ? v : `+${v}`)
  const base = {
    providerId: String(m.id),
    from: phone(String(m.from)),
    to: phone(String(m.to)),
    name: m.customerProfile?.name ? String(m.customerProfile.name) : null,
    referral: m.referral ?? null,
    mediaUrl: null,
  }
  if (m.type === 'text') return { ...base, kind: 'text', text: String(m.text?.body ?? '') }
  if (m.type === 'button') return { ...base, kind: 'text', text: String(m.button?.text ?? '') }
  if (m.type === 'interactive') {
    const i: Obj = m.interactive ?? {}
    return { ...base, kind: 'text', text: String(i.button_reply?.title ?? i.list_reply?.title ?? i.nfm_reply?.body ?? '') }
  }
  if (m.type === 'audio' || m.type === 'image') {
    const media: Obj = m[m.type] ?? {}
    const mediaUrl = ycloudUrl(media.link)
    return { ...base, kind: mediaUrl ? m.type : 'other', mediaUrl, text: String(media.caption ?? '') }
  }
  // Reacciones y avisos del sistema no son una consulta.
  if (m.type === 'reaction' || m.type === 'system') return null
  return { ...base, kind: 'other', text: `[El paciente envió un contenido de tipo ${String(m.type)} que no se puede leer]` }
}

/* ───────── Triaje determinista (antes de cualquier modelo) ───────── */

export type Escalation = 'emergency' | 'complaint' | 'human_request' | 'opt_out'

const EMERGENCY =
  /no (puedo|puede) (respirar|tragar)|(dificultad|cuesta) (para |al )?(respirar|tragar)|sangr\w* (mucho|demasiado|abundante)|no (para|deja) de sangrar|hinchaz\w*.{0,30}(ojo|cuello|garganta|rapid)|(hinchad\w*).{0,30}(ojo|cuello|garganta)|(golpe|accidente|caida|choque).{0,40}(diente|boca|mandibula|cara)|(diente|boca|mandibula).{0,40}(golpe|accidente)|desmay|perdi\w* el conocimiento|fiebre.{0,30}hinch|hinch.{0,30}fiebre|\b(cara|mejilla|cachete|mandibula)\b.{0,20}(hinchad|hincho|inflam)|(hinchad|hincho|inflam)\w*.{0,20}\b(cara|mejilla|cachete|mandibula)\b|sangr\w*.{0,40}\bno (para|se detiene|se corta)\b|\b(me cai|se cayo y|me golpe\w*|se golpeo|me pegaron|pelotazo|punetazo)\b.{0,60}\b(diente|boca|mandibula|muela|cara|labio)/
const COMPLAINT =
  /\b(reclamo|reclamar|queja|quejar\w*|denunci\w*|demandar\w*|estafa\w*|pesim[oa]|negligencia|reembolso)\b|mala atencion|me cobraron (de mas|mal|doble)|devuelv\w* (mi|el|la) (dinero|plata)|devolucion (de|del) (dinero|pago)|me (lastimaron|hicieron mal|arruinaron)|libro de reclamos|\bquiero (mi plata|mi dinero)\b|\b(molest[oa]|enojad[oa]|indignad[oa]|decepcionad[oa]) con (la atencion|el trato|el servicio|el doctor|la doctora|la clinica|ustedes)\b/
const HUMAN =
  /(hablar|comunicar\w*|contactar\w*) con (una |un |el |la )?(persona|humano|asesor\w*|recepcion\w*|secretaria|doctor\w*|odontolog\w*|alguien|encargad\w*)|(quiero|necesito) (un |una )?(humano|asesor\w*|persona real)|que me (llame|llamen)\b|\b(pasame|paseme|comunicame|comuniqueme) con\b|\b(me atiende|me puede atender|puede atenderme) (una |alguna )?persona\b/
const OPT_OUT = /^(stop|baja)\W*$|no me (escriban?|envien?|manden?)( mas)?( mensajes)?\b|dejen? de (escribirme|enviarme|mandarme)|no quiero (recibir )?(mas )?mensajes/

export function triage(text: string): Escalation | null {
  const t = normalizeName(text)
  if (EMERGENCY.test(t)) return 'emergency'
  if (COMPLAINT.test(t)) return 'complaint'
  if (OPT_OUT.test(t)) return 'opt_out'
  if (HUMAN.test(t)) return 'human_request'
  return null
}

// Un «sí» es solo un «sí»: basta una palabra ajena («dime si atienden», «claro, primero el precio») para no ejecutar nada.
const YES = new Set('si sip confirmo confirme confirmado confirmada confirmar hazlo hagalo agendalo anoteme anotame agende agendeme reserve reservalo dale ok okay oki correcto perfecto listo claro ya bueno va vale obvio joya sirve conviene'.split(' '))
const COURTESY = new Set('porfa porfavor por favor gracias muchas muchisimas ya bueno pues entonces la el mi su cita hora reserva esa ese asi me queda bien quiero agendar reservar doctor doctora senorita super genial excelente de acuerdo esta todo muy a las para dia nomas parece una'.split(' '))

/** Un «sí» inequívoco. Ante la duda es falso: el asistente vuelve a preguntar. */
export function isClearYes(text: string) {
  if (/[?¿]/.test(text)) return false
  // «siiii», «hazloo»: las letras repetidas no cambian el sentido.
  const t = normalizeName(text.replace(/audio transcrito:/gi, ' ')).replace(/([aeiou])\1+/g, '$1').replace(/\bclaro que si\b/g, 'claro si')
  const words = t.match(/[a-z0-9]+/g) ?? []
  if (!words.every((w) => YES.has(w) || COURTESY.has(w))) return false
  return words.some((w) => YES.has(w)) || /👍|✅|\b(de acuerdo|de una|esta bien|me parece bien|me queda bien|por favor|porfa|porfavor)\b/.test(t)
}

/** «¿Puede ser mañana a las 6??» es un pedido cortés, no una consulta: se quita la fórmula y sus signos. */
export function plainRequest(text: string) {
  const t = normalizeName(text)
  const m = t.match(/^[¿\s]*(?:(?:si|bueno|ya|entonces|claro|ok)[ ,]+)*(?:puede|podria) ser(?: que)?[ ,]*/)
  return m ? t.slice(m[0].length).replace(/[?\s]+$/, '') : t
}

/**
 * Nombre a usar cuando la cita es para otra persona: «para mi hermano, se llama Alexandro Rojas».
 * `null`: no se habla de otra persona. `''`: sí, pero no dio el nombre completo.
 */
export function otherPersonName(texts: string[]) {
  // El primer texto es el mensaje actual: «ahora una para mí» anula lo dicho antes.
  if (/\bpara mi( mism[oa])?\s*($|[,.!])/.test(normalizeName(texts[0] ?? ''))) return null
  if (!texts.some((t) => /\bpara (mi|un|una) (herman|hij|mam|pap|espos|senora|pareja|amig|novi|abuel|sobrin|prim|tio|tia|familiar|wawa|guagua|nen[ea]|bebe|suegr|cunad|nuera|yerno)/.test(normalizeName(t)))) return null
  for (const t of texts) {
    const name = t.match(/\b(?:se llama|su nombre es)\s+(\p{L}{2,}(?:\s+\p{L}{2,}){1,3})/iu)?.[1]
    if (name) return name
  }
  return ''
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']

const NUMBERS = 'una dos tres cuatro cinco seis siete ocho nueve diez once doce'.split(' ')

/** Las horas nombradas, en HH:MM. Sin «de la mañana» ni am/pm, «a las 5» es de la tarde: la clínica no atiende de madrugada. */
function timesIn(text: string) {
  const t = text
    .replace(/\b(a la|a las) (una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\b/g, (_, a, n) => `${a} ${NUMBERS.indexOf(n) + 1}`)
    .replace(/\b(a )?(medio ?dia)\b/g, 'a las 12:00')
  const re = /\b(?:(?:a la|a las|las)\s+(\d{1,2})(?:[:.h](\d{2}))?|(\d{1,2}):(\d{2})|(\d{1,2})(?=\s*(?:am|pm|de la (?:manana|tarde|noche))\b))(?:\s+(y media|y cuarto|menos cuarto))?(?:\s*(am|pm|de la (?:manana|tarde|noche))\b)?/g
  return [...t.matchAll(re)].map((m) => {
    let hour = Number(m[1] ?? m[3] ?? m[5])
    let minutes = Number(m[2] ?? m[4] ?? 0)
    const part = m[7]
    if (hour < 12 && (/pm|tarde|noche/.test(part ?? '') || (!part && hour < 8))) hour += 12
    if (m[6] === 'y media') minutes = 30
    if (m[6] === 'y cuarto') minutes = 15
    if (m[6] === 'menos cuarto') { hour -= 1; minutes = 45 }
    return `${String(hour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
  })
}

const dateAfter = (today: string, days: number) => new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/** «mañana» y «pasado mañana» contra la fecha; «en la mañana» no es un día. */
function relativeDay(t: string) {
  if (/\bpasado manana\b/.test(t)) return 2
  if (/(?<!\b(la|de) )\bmanana\b/.test(t)) return 1
  return /\bhoy\b/.test(t) ? 0 : null
}

/**
 * El paciente ya pidio esa hora: se reserva sin volver a preguntar. Ante una pregunta, una duda, dos horas
 * u otro dia es falso y el asistente pide el «sí». `startsAt` y `today` son de La Paz.
 */
export function asksToBook(text: string, startsAt: string, today: string) {
  const t = plainRequest(text)
  if (/[?¿]|\b(no|o|pero|tal vez|quizas?|espera\w*|todavia|aun|cambi\w*|cancel\w*|reprogram\w*|tiene\w*|hay|puede\w*|disponib\w*|cuanto|desde|hasta|saber|dime|digame|pregunt\w*|consultar|atienden|abren|precio|cuesta)\b/.test(t)) return false
  if (!/\b(quiero|quisiera|agend\w*|reserv\w*|anot\w*|apart\w*|necesito|voy|ire|dale|si|ok|listo|por ?favor|porfa\w*|esta\w* bien|me queda)\b|^(para (el )?)?(el |a las |hoy|manana|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado)/.test(t)) return false

  const times = timesIn(t)
  if (times.length !== 1 || times[0] !== startsAt.slice(11, 16)) return false

  const date = startsAt.slice(0, 10)
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]
  if (WEEKDAYS.some((d) => d !== weekday && new RegExp(`\\b${d}\\b`).test(t))) return false
  // Otra semana u otro mes: la fecha la resuelve el agente y se confirma.
  if (/\bsemana (que viene|siguiente|entrante)\b|\b(otra|proxima|siguiente) semana\b|\ben \w+ semanas?\b|\b(proximo mes|mes que viene)\b/.test(t)) return false
  const after = relativeDay(t)
  if (after !== null && date !== dateAfter(today, after)) return false
  const day = t.match(/\b(?:el|dia|lunes|martes|miercoles|jueves|viernes|sabado)\s+(\d{1,2})\b(?!\s*(?:am|pm|de la|:))/)?.[1]
  return !day || Number(day) === Number(date.slice(8, 10))
}

/**
 * El horario que el asistente acaba de ofrecer («¿Le anoto a las 15:30?»), aunque no haya propuesta guardada.
 * Solo si el mensaje nombra una hora y un día sin ambigüedad; `slots` son horarios libres de los próximos 7 días (ISO de La Paz).
 */
export function offeredSlot(asked: string, slots: string[], today: string) {
  const t = normalizeName(asked)
  const offers = /\b(anoto|anote|agendo|agende|reservo|reserve|confirmo|(viene|queda|parece) bien)\b[^?]*\?|¿\s*(le )?(parece|sirve|conviene|queda)\b[^?]*\?/
  if (!offers.test(t) || /reprogram|cambi|cancel/.test(t)) return null
  const times = new Set(timesIn(t))
  if (times.size !== 1) return null
  const said = WEEKDAYS.filter((d) => new RegExp(`\\b${d}\\b`).test(t))
  const after = relativeDay(t)
  if (!said.length && after === null) return null
  const day = t.match(/\b(?:el|dia|lunes|martes|miercoles|jueves|viernes|sabado)\s+(\d{1,2})\b(?!\s*(?:am|pm|de la|:))/)?.[1]
  const match = slots.filter((s) => {
    const date = s.slice(0, 10)
    return times.has(s.slice(11, 16))
      && (!said.length || (said.length === 1 && WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] === said[0]))
      && (after === null || date === dateAfter(today, after))
      && (!day || Number(day) === Number(date.slice(8, 10)))
  })
  return match.length === 1 ? match[0] : null
}

/* ───────── Control de la respuesta antes de enviarla ───────── */

export type Violation = 'false_booking' | 'unknown_price' | 'medication' | 'false_payment'

const CLAIM = /\b(cita|reserva)\b[^.!\n]{0,60}\b(confirmad|reservad|agendad|programad|registrad|cancelad|reprogramad)[oa]|\b(quedo|queda|he|hemos|ha sido) (agendad|reservad|confirmad|cancelad|reprogramad)|\bya (le |lo |la )?(agende|reserve|confirme|cancele)\b/
const DRUGS = /\b(ibuprofeno|paracetamol|amoxicilina|ketorolaco|diclofenaco|metamizol|naproxeno|clindamicina|metronidazol|antibiotico\w*)\b|\b\d+\s?mg\b/
// El asistente no puede verificar pagos: una foto de un comprobante no prueba nada.
const PAID = /\b(pago|deposito|transferencia|comprobante)\b[^.!\n]{0,40}\b(recibid|confirmad|verificad|acreditad|validad)[oa]|\b(recibimos|confirmamos|verificamos) (su|el) (pago|deposito|transferencia)/
const AMOUNT = /(?:\bbs\.?\s*|\bbob\s*)(\d[\d.,]*)|(\d[\d.,]*)\s*(?:bs\b|bolivianos)/g

const toNumber = (s: string) => Number(s.replace(/[.,]$/, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'))
export const amountsIn = (text: string) => [...normalizeName(text).matchAll(AMOUNT)].map((m) => toNumber(m[1] ?? m[2]))

export function reviewReply(text: string, ctx: { allowedAmounts: number[]; executedThisTurn: boolean; pendingProposal: boolean; hasAppointments: boolean }): Violation | null {
  // Las preguntas («¿Confirma que desea reservar?») no afirman nada.
  const statements = normalizeName(text.replace(/¿[^?]*\?/g, ' '))
  if (!ctx.executedThisTurn && (ctx.pendingProposal || !ctx.hasAppointments) && CLAIM.test(statements)) return 'false_booking'
  if (PAID.test(statements)) return 'false_payment'
  if (amountsIn(text).some((a) => !ctx.allowedAmounts.includes(a))) return 'unknown_price'
  if (DRUGS.test(normalizeName(text))) return 'medication'
  return null
}

/* ───────── Mensajes fijos ───────── */

export const MESSAGES = {
  emergency: (phone: string, alerted = true) =>
    `Lo que describe puede ser una urgencia. Por favor acuda *ahora* a un servicio de emergencias o llame a su número local de emergencias; no espere una respuesta por este medio.${alerted ? ' Ya avisé al equipo de la clínica' : ''}${phone ? `${alerted ? ' y también' : ' También'} puede llamar al ${phone}` : ''}.`,
  complaintAck: 'Recibimos su mensaje. Lo pasé directamente al equipo de la clínica para que una persona lo atienda.',
  human: 'Con gusto. Ya avisé al equipo para que una persona continúe esta conversación.',
  optOut: 'Entendido, no le enviaremos más recordatorios ni seguimientos. Si nos vuelve a escribir, con gusto le atendemos.',
  failure: 'Disculpe, tuve un inconveniente para responder. Ya avisé al equipo para que le atienda una persona. Si es una urgencia, no espere: acuda a un servicio de emergencias.',
  unreadable: 'Disculpe, no pude abrir bien su audio o imagen 🙏 ¿Me escribe su consulta?',
  blocked: 'Prefiero que el equipo le confirme ese dato para no darle información equivocada. Ya les pasé su consulta.',
} as const
