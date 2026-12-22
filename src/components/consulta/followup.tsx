'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { followup } from '@/server/actions/followup'
import { formatBs } from '@/lib/domain/money'
import { STATUS_LABEL, type AppointmentStatus } from '@/lib/domain/status'
import type { TreatmentOption } from '@/server/queries/clinical'

const proposal = z.object({ proposalId: z.uuid(), recommendation: z.string(), treatmentId: z.uuid().nullable(), treatmentName: z.string().nullable(),
  quotedPriceCents: z.number().int().nullable(), quotedDuration: z.number().int().nullable(), appointmentId: z.uuid().nullable(),
  appointmentStatus: z.string().nullable(), startsAt: z.string().nullable(), quoteVersion: z.number().int().positive(), previousProposalId: z.uuid().nullable(), hasNewer: z.boolean() })
type Proposal = z.infer<typeof proposal>
type Command = { operation: 'propose'; encounterId: string; key: string; recommendation: string; treatmentId: string | null }
  | { operation: 'revise'; previousId: string; key: string; recommendation: string; treatmentId: string | null }
  | { operation: 'book'; proposalId: string; key: string; dentistId: string; cabinetId: string; startsAt: string }

export function Followup({ encounterId, dentistId, cabinetId, treatments, canCreate, onPendingChange }: { encounterId: string; dentistId: string; cabinetId: string; treatments: TreatmentOption[]; canCreate: boolean; onPendingChange?: (pending: boolean) => void }) {
  const [items, setItems] = useState<Proposal[]>([])
  const [recommendation, setRecommendation] = useState('')
  const [treatment, setTreatment] = useState('')
  const [revisionOf, setRevisionOf] = useState<string | null>(null)
  const [date, setDate] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const pending = useRef<Command | null>(null)
  const running = useRef(false)
  const hasPending = uncertain || busy || !!recommendation.trim() || !!treatment || !!revisionOf || Object.values(date).some(Boolean)
  useEffect(() => { onPendingChange?.(hasPending) }, [hasPending, onPendingChange])
  useEffect(() => () => { onPendingChange?.(false) }, [onPendingChange])
  const refresh = useCallback(async () => {
    try {
      const result = await followup({ operation: 'list', encounterId })
      const parsed = result.ok ? z.array(proposal).safeParse(result.data) : null
      if (!parsed?.success) throw new Error('unavailable')
      setItems(parsed.data)
    } catch { setError('No se pudo consultar el seguimiento.') }
  }, [encounterId])
  useEffect(() => { void Promise.resolve().then(refresh) }, [refresh])
  useEffect(() => {
    if (!hasPending) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasPending])
  useEffect(() => {
    if (!hasPending) return
    const warn = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!link || link.getAttribute('href')?.startsWith('#') || window.confirm('Hay una propuesta o reserva pendiente. ¿Salir y perder el borrador local?')) return
      event.preventDefault(); event.stopPropagation()
    }
    document.addEventListener('click', warn, true)
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    const warnHistory = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType === 'traverse' && event.cancelable && !window.confirm('Hay una propuesta o reserva pendiente. ¿Salir y perder el borrador local?')) event.preventDefault()
    }
    navigation?.addEventListener('navigate', warnHistory)
    return () => { document.removeEventListener('click', warn, true); navigation?.removeEventListener('navigate', warnHistory) }
  }, [hasPending])
  const send = async (command: Command) => {
    if (running.current) return
    running.current = true
    pending.current = command; setBusy(true); setError('')
    try {
      const result = await followup(command)
      if (!result.ok) {
        if (!uncertain && (result.error.code === 'SLOT_TAKEN' || result.error.code === 'VALIDATION' || result.error.code === 'CONFLICT')) { pending.current = null; if (result.error.code === 'CONFLICT') await refresh(); setError(result.error.message); return }
        throw new Error('uncertain')
      }
      const receipt = command.operation === 'book' ? z.object({ appointmentId: z.uuid() }) : z.object({ proposalId: z.uuid() })
      if (!receipt.safeParse(result.data).success) throw new Error('uncertain')
      pending.current = null; setUncertain(false)
      if (command.operation === 'propose' || command.operation === 'revise') { setRecommendation(''); setTreatment(''); setRevisionOf(null) }
      else setDate(previous => ({ ...previous, [command.proposalId]: '' }))
      await refresh()
    } catch { setUncertain(true); setError('El resultado no está confirmado. Reintenta con la misma información antes de cambiarla.') }
    finally { running.current = false; setBusy(false) }
  }
  return <section className="glass mt-5 space-y-3 p-5">
    <h2 className="title-gold text-lg">Seguimiento opcional</h2>
    <p className="text-sm text-muted">Una propuesta no crea deuda ni reserva. La cita se crea solo al confirmar un horario.</p>
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {canCreate && <div className="space-y-2"><label className="block text-sm">Recomendación<textarea className="field mt-1" maxLength={2000} disabled={busy || uncertain} value={recommendation} onChange={event => setRecommendation(event.target.value)} /></label>
      <label className="block text-sm">Tratamiento para cotizar (opcional)<select className="field mt-1" disabled={busy || uncertain} value={treatment} onChange={event => setTreatment(event.target.value)}><option value="">Sin cotización</option>{treatment && !treatments.some(t => t.id === treatment) && <option value={treatment} disabled>Tratamiento inactivo · elige otro</option>}{treatments.map(t => <option key={t.id} value={t.id}>{t.name} · {formatBs(t.priceCents)}</option>)}</select></label>
      {revisionOf && <p className="text-sm text-muted">Se conservará la versión anterior y se registrará una nueva cotización con la tarifa vigente.</p>}
      <button type="button" className="btn btn-secondary min-h-11" disabled={busy || uncertain || !recommendation.trim() || (!!treatment && !treatments.some(t => t.id === treatment))} onClick={() => void send(revisionOf ? { operation: 'revise', previousId: revisionOf, key: crypto.randomUUID(), recommendation: recommendation.trim(), treatmentId: treatment || null } : { operation: 'propose', encounterId, key: crypto.randomUUID(), recommendation: recommendation.trim(), treatmentId: treatment || null })}>{revisionOf ? 'Guardar nueva versión' : 'Guardar propuesta'}</button>
      {revisionOf && <button type="button" className="btn btn-ghost min-h-11" disabled={busy || uncertain} onClick={() => { setRevisionOf(null); setRecommendation(''); setTreatment('') }}>Cancelar nueva versión</button>}</div>}
    {items.map(item => <div key={item.proposalId} className="space-y-2 border-t border-white/10 pt-3"><p className="whitespace-pre-wrap text-sm">{item.recommendation}</p>
      {item.treatmentName && <p className="text-sm">Cotización versión {item.quoteVersion}: {item.treatmentName} · {formatBs(item.quotedPriceCents ?? 0)}</p>}
      {item.hasNewer ? <p className="text-sm text-muted">Hay una versión posterior; esta no se puede reservar.</p> : item.appointmentId ? <p className="text-sm">Cita registrada: {item.startsAt ? new Date(item.startsAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' }) : ''} · {item.appointmentStatus && Object.hasOwn(STATUS_LABEL, item.appointmentStatus) ? STATUS_LABEL[item.appointmentStatus as AppointmentStatus] : 'Estado no disponible'}</p> : <>
        {canCreate && <button type="button" className="btn btn-ghost min-h-11" disabled={busy || hasPending} onClick={() => { setRevisionOf(item.proposalId); setRecommendation(item.recommendation); setTreatment(item.treatmentId ?? '') }}>Crear nueva versión</button>}
        <label className="block text-sm">Fecha y hora en La Paz<input type="datetime-local" className="field mt-1" disabled={busy || uncertain} value={date[item.proposalId] ?? ''} onChange={event => setDate(previous => ({ ...previous, [item.proposalId]: event.target.value }))} /></label>
        <button type="button" className="btn btn-secondary min-h-11" disabled={busy || uncertain || !date[item.proposalId]} onClick={() => { if (window.confirm('¿Confirmas crear la cita con este horario?')) void send({ operation: 'book', proposalId: item.proposalId, key: crypto.randomUUID(), dentistId, cabinetId, startsAt: `${date[item.proposalId]}:00-04:00` }) }}>Confirmar cita</button></>}
    </div>)}
    {uncertain && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => { if (pending.current) void send(pending.current) }}>Reintentar la misma operación</button>}
  </section>
}
