'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { listLocalIntakeForms } from '@/server/actions/intake-local'
import { IntakeQr } from './intake-qr'
import { IntakeReview } from './intake-review'

const waitSchema = z.object({ appointmentRevision: z.number().int().nonnegative(), requestId: z.uuid().nullable(), requestRevision: z.number().int().positive().nullable(),
  state: z.enum(['pending', 'consumed', 'revoked', 'expired']).nullable(), expiresAt: z.string().nullable(), serverNow: z.string(), submissionId: z.uuid().nullable() })
const manageSchema = z.object({ requestId: z.uuid(), requestRevision: z.number().int().positive(), appointmentRevision: z.number().int().nonnegative(),
  state: z.enum(['pending', 'consumed', 'revoked', 'expired']), expiresAt: z.string(), created: z.boolean(), credential: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() })
type Wait = z.infer<typeof waitSchema>
type Command = { action: 'prepare' | 'regenerate' | 'revoke'; appointmentId: string; formVersionId: string | null; requestId: string | null; idempotencyKey: string; expectedRevision: number; expectedRequestRevision: number | null; reason: string | null; supersedesSubmissionId?: string }

export function IntakePreparation({ appointmentId }: { appointmentId: string }) {
  const [forms, setForms] = useState<{ id: string; version: string }[]>([])
  const [form, setForm] = useState('')
  const [wait, setWait] = useState<Wait | null>(null)
  const [credential, setCredential] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reviewOutcome, setReviewOutcome] = useState<'reviewed' | 'needs_clarification' | null>(null)
  const [connected, setConnected] = useState(false)
  const [lastChecked, setLastChecked] = useState(0)
  const [clock, setClock] = useState(0)
  const running = useRef(false)
  const pending = useRef<Command | null>(null)
  const currentRequest = useRef<string | null>(null)
  const waitSequence = useRef(0)

  const refresh = useCallback(async () => {
    const sequence = ++waitSequence.current
    try {
      const response = await fetch('/api/intake/wait', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appointmentId }) })
      if (!response.ok) throw new Error('wait')
      const result = waitSchema.safeParse(await response.json())
      if (!result.success) throw new Error('wait')
      if (sequence !== waitSequence.current) return
      setConnected(true); setLastChecked(Date.now()); setClock(Date.now())
      setWait(result.data)
      if (currentRequest.current === result.data.requestId && result.data.state !== 'pending') setCredential('')
    } catch { if (sequence === waitSequence.current) { setConnected(false); setError('No se pudo actualizar el estado. Comprueba la conexión y la sesión del profesional.') } }
  }, [appointmentId])

  useEffect(() => {
    let alive = true
    void listLocalIntakeForms(appointmentId).then(result => {
      if (!alive) return
      if (!result.ok) { setError(result.error.message); return }
      setForms(result.data); if (result.data.length === 1) setForm(result.data[0].id)
    }).catch(() => { if (alive) setError('No se pudieron cargar las versiones de prueba.') })
    void Promise.resolve().then(() => { if (alive) return refresh() })
    const timer = window.setInterval(() => { setClock(Date.now()); if (document.visibilityState === 'visible') void refresh() }, 5000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [appointmentId, refresh])

  const send = async (command: Command) => {
    if (running.current) return
    running.current = true; waitSequence.current++; setBusy(true); setError('')
    try {
      const response = await fetch('/api/intake/manage', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) })
      if (response.status === 409 || response.status === 400 || response.status === 403 || response.status === 401) {
        if (uncertain) { setError('La operación anterior sigue sin confirmarse. Revisa la sesión y el estado antes de generar otro código.'); return }
        pending.current = null; setUncertain(false); setError('No se pudo preparar la solicitud. Actualiza el estado de la cita y revisa tus permisos.'); await refresh(); return
      }
      if (!response.ok) throw new Error('uncertain')
      const parsed = manageSchema.safeParse(await response.json())
      if (!parsed.success) throw new Error('uncertain')
      pending.current = null; setUncertain(false); setReason('')
      if (command.supersedesSubmissionId) setReviewOutcome(null)
      currentRequest.current = parsed.data.requestId
      setCredential(parsed.data.credential ?? '')
      setWait(previous => previous ? { ...previous, requestId: parsed.data.requestId, requestRevision: parsed.data.requestRevision,
        appointmentRevision: parsed.data.appointmentRevision, state: parsed.data.state, expiresAt: parsed.data.expiresAt } : previous)
      if (parsed.data.state === 'pending' && !parsed.data.credential) setError('La solicitud existe, pero el código ya no está disponible en esta pantalla. Regenera uno nuevo para mostrarlo.')
      await refresh()
    } catch { setUncertain(true); setError('No se pudo confirmar la operación. Reintenta el mismo comando antes de generar otro código.') }
    finally { running.current = false; setBusy(false) }
  }
  const manage = (action: Command['action'], correction = false) => {
    if (!wait || !connected || Date.now() - lastChecked > 15000 || pending.current || busy ||
      (action !== 'prepare' && (!wait.requestId || !wait.requestRevision || !reason.trim())) ||
      (action === 'prepare' && (correction ? wait.state !== 'consumed' || !wait.submissionId || !reason.trim() : !!wait.requestId))) return
    if (correction && !window.confirm('Se solicitará una nueva declaración. La anterior se conservará; las decisiones de revisión sin guardar se perderán. ¿Continuar?')) return
    const command: Command = { action, appointmentId, formVersionId: action === 'revoke' ? null : form || null,
      requestId: action === 'prepare' ? null : wait.requestId, idempotencyKey: crypto.randomUUID(), expectedRevision: wait.appointmentRevision,
      expectedRequestRevision: action === 'prepare' ? null : wait.requestRevision, reason: action === 'prepare' && !correction ? null : reason.trim(),
      ...(correction && wait.submissionId ? { supersedesSubmissionId: wait.submissionId } : {}) }
    pending.current = command; void send(command)
  }
  const qr = credential ? `${window.location.origin}/formulario-paciente#token=${credential}` : ''
  const fresh = connected && !!wait && clock - lastChecked <= 15000
  return <section className="glass mt-5 space-y-3 p-5" aria-label="Formulario inicial de prueba">
    <h2 className="title-gold text-lg">Preparar evaluación · prueba local</h2>
    <p className="text-sm text-muted">El código corresponde a esta cita y no inicia la sesión clínica. No usar con pacientes reales.</p>
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {forms.length === 0 ? <p className="text-sm text-muted">No hay una definición ficticia disponible en este entorno.</p> : <label className="block text-sm">Formulario de prueba
      <select className="field mt-1" value={form} disabled={busy || uncertain} onChange={ev => setForm(ev.target.value)}><option value="">Selecciona…</option>{forms.map(item => <option key={item.id} value={item.id}>{item.version}</option>)}</select>
    </label>}
    <p role="status" className="text-sm">{!wait ? 'Consultando estado…' : !fresh ? 'Reconectando; el estado mostrado no está confirmado.' : wait.state === 'consumed' ? reviewOutcome === 'reviewed' ? 'Revisión registrada; su vigencia se comprueba al iniciar.' : 'Ficha recibida; falta revisión profesional.' : wait.state === 'pending' ? 'Esperando respuestas.' : wait.state === 'expired' ? 'El código venció.' : wait.state === 'revoked' ? 'Solicitud revocada.' : 'Sin solicitud preparada.'}</p>
    {wait?.expiresAt && <p className="text-xs text-muted">Vence: {new Date(wait.expiresAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</p>}
    {qr && fresh && wait?.state === 'pending' && <div className="w-fit max-w-full rounded-xl bg-white p-2"><IntakeQr value={qr} /></div>}
    {wait && !wait.requestId && <button type="button" className="btn btn-secondary min-h-11" disabled={!fresh || !form || busy || uncertain} onClick={() => manage('prepare')}>Preparar evaluación</button>}
    {wait?.requestId && wait.state !== 'consumed' && <div className="space-y-2"><label className="block text-sm">Motivo de regeneración o revocación<input className="field mt-1" value={reason} maxLength={500} disabled={busy || uncertain} onChange={ev => setReason(ev.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-secondary min-h-11" disabled={!fresh || !form || !reason.trim() || busy || uncertain} onClick={() => manage('regenerate')}>Regenerar código</button>
        {wait.state === 'pending' && <button type="button" className="btn btn-ghost min-h-11" disabled={!fresh || !reason.trim() || busy || uncertain} onClick={() => manage('revoke')}>Revocar solicitud</button>}</div></div>}
    {fresh && wait?.state === 'consumed' && wait.submissionId && <div className="space-y-2"><label className="block text-sm">Motivo de nueva declaración<input className="field mt-1" value={reason} maxLength={500} disabled={busy || uncertain} onChange={ev => setReason(ev.target.value)} /></label>
      <button type="button" className="btn btn-secondary min-h-11" disabled={!form || !reason.trim() || busy || uncertain} onClick={() => manage('prepare', true)}>Solicitar nueva declaración</button></div>}
    {uncertain && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => { if (pending.current) void send(pending.current) }}>Reintentar la misma operación</button>}
    {fresh && wait?.state === 'consumed' && wait.submissionId && <IntakeReview key={wait.submissionId} appointmentId={appointmentId} submissionId={wait.submissionId} onResolved={setReviewOutcome} />}
    <button type="button" className="btn btn-ghost min-h-11" disabled={busy} onClick={() => void refresh()}>Actualizar estado</button>
  </section>
}
