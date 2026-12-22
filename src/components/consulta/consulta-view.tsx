'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { z } from 'zod'
import { AlertTriangle, CheckCircle2, Play, Plus, Trash2, Wallet } from 'lucide-react'
import { Field, Modal } from '../ui'
import { StatusChip } from '../chips'
import { latestDentalFindings } from '@/lib/domain/dental'
import type { ToothMark } from '../odontogram'
import { DentalWorkspace } from '../dental-workspace'
import {
  addAddendum,
  addFinding,
  addPlanItem,
  finishEncounter,
  removeFinding,
  removePlanItem,
  saveEncounterNotes,
  setPlanItemToday,
  startEncounter,
  type FinishResult,
  type Shortage,
} from '@/server/actions/clinical'
import { CONDITION_LABEL, METHOD_LABEL, METHODS, ageYears, parseBs, type PaymentMethod, type ToothCondition } from '@/lib/domain/clinical'
import { formatBs } from '@/lib/domain/money'
import { formatDate, formatDateTime, formatTime } from '@/lib/domain/time'
import { dentitionForTooth, getToothInfo, type Dentition } from '@/lib/teeth'
import type { ConsultaData } from '@/server/queries/clinical'
import type { ActionResult } from '@/server/errors'
import { clinicalEditor } from '@/server/actions/clinical-editor'
import { IntakePreparation } from '@/components/intake/intake-preparation'
import { Followup } from './followup'
import { ClinicalAttachments } from './clinical-attachments'
import { QuoteReconciliation } from './quote-reconciliation'

const editorContextSchema = z.object({ sessionRevision: z.number().int().nonnegative(), legacyRevision: z.number().int().nonnegative(),
  teeth: z.array(z.object({ tooth: z.number().int(), state: z.object({ revision: z.number().int().nonnegative(), legacyConflict: z.boolean() }) })) })
const editorGuardSchema = z.object({ guardId: z.uuid(), generation: z.number().int().nonnegative(), state: z.literal('editing'), sessionRevision: z.number().int().nonnegative() })
const editorStatusSchema = z.array(z.object({ guardId: z.uuid(), editorId: z.uuid(), actorId: z.uuid(), generation: z.number().int().nonnegative(), state: z.enum(['editing', 'saving', 'uncertain', 'resolved']), saveKey: z.uuid().nullable(), receipt: z.uuid().nullable() }))
const receiptSchema = z.discriminatedUnion('state', [z.object({ state: z.literal('not_committed') }), z.object({ state: z.literal('committed'), receipt: z.uuid(), sessionRevision: z.number().int(), changeCount: z.number().int() })])
type EditorContext = z.infer<typeof editorContextSchema>
type EditorGuard = z.infer<typeof editorGuardSchema>
type DentalChange = { tooth: number; expectedRevision: number; action: 'clear' } | { tooth: number; expectedRevision: number; action: 'set'; condition: ToothCondition; surfaces: string[] }

export function ConsultaView({ data }: { data: ConsultaData }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const [followupPending, setFollowupPending] = useState(false)
  const { appointment: a, patient: p, anamnesis, encounter: e } = data
  const quote = data.appointmentQuote
  const quotedItem = quote?.planItemId ? data.plan.find(item => item.id === quote.planItemId) : undefined
  const quoteNeedsResolution = !!(e?.status === 'in_progress' && quote?.treatmentId &&
    (!quote.applied || (quote.planItemId ? !quotedItem || quotedItem.priceCents !== quote.quotedPriceCents ||
      (quotedItem.status !== 'in_progress' && data.plan.some(item => item.id !== quote.planItemId && item.treatmentId === quote.treatmentId && item.status === 'in_progress')) :
      data.plan.some(item => item.treatmentId === quote.treatmentId && item.status === 'in_progress'))))

  // Corre una accion del servidor y recarga los datos. Los errores se muestran arriba.
  const run = (fn: () => Promise<ActionResult<unknown>>, after?: () => void) =>
    start(async () => {
      setError('')
      const r = await fn()
      if (!r.ok) return setError(r.error.message)
      after?.()
      router.refresh()
    })

  const allergies = anamnesis
    ? [...anamnesis.allergies.filter((x) => x !== 'Ninguna'), ...(anamnesis.allergyOther ? [anamnesis.allergyOther] : [])]
    : []
  const flags = anamnesis
    ? ([anamnesis.anticoagulants && 'Anticoagulantes', anamnesis.pregnancy && 'Embarazo'].filter(Boolean) as string[])
    : []

  return (
    <div className="fade-in">
      <Link href="/consulta" className="btn btn-ghost -ml-3 mb-2 text-xs">
        ← Consulta
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1">
            {formatDate(a.startsAt)} · <span className="num">{formatTime(a.startsAt)}</span> · {a.cabinet.name} · {a.dentist.fullName}
          </p>
          <h1 className="title-gold text-3xl md:text-4xl">{p.fullName}</h1>
          <p className="mt-1 text-sm text-muted">
            {p.birthDate ? `${ageYears(p.birthDate)} años` : 'Edad sin registrar'} · {a.treatment?.name ?? 'Sin tratamiento'} ·{' '}
            <Link href={`/pacientes/${p.id}`} className="text-gold-soft hover:underline">
              Ver ficha
            </Link>
          </p>
        </div>
        <StatusChip status={a.status} />
      </div>

      {(allergies.length > 0 || flags.length > 0) && (
        <p role="note" className="mb-4 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {allergies.length > 0 && (
              <>
                Alergias: <strong>{allergies.join(', ')}</strong>.{' '}
              </>
            )}
            {flags.join(' · ')}
          </span>
        </p>
      )}
      {!anamnesis && (
        <p className="mb-4 rounded-xl border border-white/10 bg-black/15 px-3 py-2 text-sm text-muted">
          Este paciente no tiene anamnesis.{' '}
          <Link href={`/pacientes/${p.id}`} className="text-gold-soft hover:underline">
            Cárgala en su ficha
          </Link>{' '}
          antes de atender.
        </p>
      )}
      {anamnesis?.source === 'patient_intake' && <p role="note" className="mb-4 rounded-xl border border-warn/40 p-3 text-sm text-warn">
        Declaración del paciente recibida. Consulta sus respuestas y el estado de revisión en la ficha inicial de la cita asociada; los campos antiguos vacíos no indican ausencia de antecedentes.
      </p>}
      {error && (
        <p role="alert" className="mb-4 rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      {data.appointmentQuote?.treatmentName && <div role="note" className="mb-4 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
        Cotización registrada versión {data.appointmentQuote.quoteVersion}: {data.appointmentQuote.treatmentName} · {formatBs(data.appointmentQuote.quotedPriceCents ?? 0)}.
        {' '}{!e ? 'Al iniciar, el importe confirmado pasará al tratamiento de esta cita.' : data.appointmentQuote.planItemId && data.plan.some(item => item.id === data.appointmentQuote!.planItemId && item.priceCents === data.appointmentQuote!.quotedPriceCents)
          ? 'El importe confirmado está aplicado al tratamiento de esta cita.' : 'El tratamiento cotizado fue retirado o necesita conciliación; revisa el plan antes de cerrar.'}
      </div>}
      {quoteNeedsResolution && data.canFinish && quote && e && <QuoteReconciliation encounterId={e.id} quote={quote}
        candidates={data.plan.filter(item => item.encounterId === e.id && item.treatmentId === quote.treatmentId && item.status === 'in_progress')} />}

      {data.intakeLocalEnabled && data.currentDental != null && p.status === 'new' && !e && data.canFinish && <IntakePreparation appointmentId={a.id} />}

      {!e ? (
        <section className="glass halo relative p-8 text-center">
          <h2 className="title-gold text-2xl">Atención sin iniciar</h2>
          {data.canFinish && ['scheduled', 'confirmed', 'checked_in'].includes(a.status) ? (
            <>
              <p className="mt-2 text-sm text-muted">
                Al iniciar, la cita pasa a «En atención» y el tratamiento agendado entra al plan de hoy.
              </p>
              <button className="btn btn-primary btn-xl mt-6" disabled={pending} onClick={() => run(() => startEncounter(a.id))}>
                <Play size={18} aria-hidden />
                INICIAR ATENCIÓN
              </button>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">Solo el odontólogo de la cita o el administrador pueden iniciarla.</p>
          )}
        </section>
      ) : e.status === 'in_progress' ? (
        <InProgress key={e.id} data={data} pending={pending} followupPending={followupPending} quoteNeedsResolution={quoteNeedsResolution} run={run} />
      ) : (
        <Finished data={data} pending={pending} run={run} />
      )}
      {e && e.status !== 'voided' && data.canFinish && data.currentDental != null && <Followup encounterId={e.id} dentistId={a.dentist.id} cabinetId={a.cabinet.id} treatments={data.treatments} canCreate onPendingChange={setFollowupPending} />}
      {e && data.currentDental != null && (data.sessionNotes?.length ?? 0) > 0 && <section className="glass mt-5 p-5"><h2 className="title-gold text-lg">Notas guardadas de esta sesión</h2><ol className="mt-3 space-y-3">{data.sessionNotes?.map(note => <li key={note.id} className="border-t border-white/10 pt-2"><time className="text-xs text-muted">{formatDateTime(note.createdAt)}</time><p className="whitespace-pre-wrap break-words text-sm">{note.body}</p></li>)}</ol></section>}
    </div>
  )
}

type Run = (fn: () => Promise<ActionResult<unknown>>, after?: () => void) => void

function InProgress({ data, pending, followupPending, quoteNeedsResolution, run }: { data: ConsultaData; pending: boolean; followupPending: boolean; quoteNeedsResolution: boolean; run: Run }) {
  const router = useRouter()
  const e = data.encounter!
  const p = data.patient
  const [selected, setSelected] = useState<number>()
  const [surfaces, setSurfaces] = useState<string[]>([])
  const [initialUnified] = useState(data.currentDental != null)
  const unified = initialUnified || data.currentDental != null
  const modeChanged = initialUnified !== (data.currentDental != null)
  const [attachmentsPending, setAttachmentsPending] = useState(unified && data.canFinish)
  const [notes, setNotes] = useState({ chiefComplaint: e.chiefComplaint ?? '', notes: unified ? '' : e.notes ?? '' })
  const [editorPhase, setEditorPhase] = useState<'idle' | 'opening' | 'editing' | 'saving' | 'saved' | 'uncertain'>('idle')
  const [editorError, setEditorError] = useState('')
  const [context, setContext] = useState<EditorContext | null>(null)
  const [guard, setGuard] = useState<EditorGuard | null>(null)
  const [editors, setEditors] = useState<z.infer<typeof editorStatusSchema> | null>(null)
  const [resolutionReason, setResolutionReason] = useState('')
  const [interventionReason, setInterventionReason] = useState('')
  const [abandonAcknowledged, setAbandonAcknowledged] = useState(false)
  const [changes, setChanges] = useState<Record<number, DentalChange>>({})
  const changesRef = useRef<Record<number, DentalChange>>({})
  const busy = useRef(false)
  const pendingCommand = useRef<Record<string, unknown> | null>(null)
  const pendingResolution = useRef<Record<string, unknown> | null>(null)
  const [pendingCommandKind, setPendingCommandKind] = useState<'open' | 'save' | null>(null)
  const [resolutionPending, setResolutionPending] = useState(false)
  const unresolvedEditors = editors?.filter(editor => editor.state !== 'resolved') ?? []
  const hasRegisteredEditor = unified && (editorPhase !== 'idle' || editors === null || unresolvedEditors.length > 0 || attachmentsPending)
  useEffect(() => {
    if (!hasRegisteredEditor) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasRegisteredEditor])

  useEffect(() => {
    if (!hasRegisteredEditor) return
    const warnLink = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!target || target.getAttribute('href')?.startsWith('#') || window.confirm('Hay trabajo clínico pendiente o sin confirmar. Si sales, el borrador local puede perderse. ¿Salir?')) return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('click', warnLink, true)
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    const warnHistory = (event: Event) => {
      const navigationEvent = event as Event & { navigationType?: string }
      if (navigationEvent.navigationType === 'traverse' && event.cancelable && !window.confirm('Hay trabajo clínico pendiente o sin confirmar. Si sales, el borrador local puede perderse. ¿Salir?')) event.preventDefault()
    }
    navigation?.addEventListener('navigate', warnHistory)
    return () => {
      document.removeEventListener('click', warnLink, true)
      navigation?.removeEventListener('navigate', warnHistory)
    }
  }, [hasRegisteredEditor])

  const refreshEditors = async () => {
    if (!data.clinicalSessionId) { setEditors(null); return }
    try {
      const result = await clinicalEditor({ operation: 'status', patientId: p.id, sessionId: data.clinicalSessionId })
      const parsed = result.ok ? editorStatusSchema.safeParse(result.data) : null
      if (!parsed?.success) throw new Error('status')
      setEditors(parsed.data)
    } catch {
      setEditors(null)
      setEditorError('No se pudo consultar el estado de los editores. El cierre permanece bloqueado.')
    }
  }
  useEffect(() => {
    if (!unified || !data.clinicalSessionId) return
    let active = true
    void clinicalEditor({ operation: 'status', patientId: p.id, sessionId: data.clinicalSessionId }).then(result => {
      if (!active) return
      const parsed = result.ok ? editorStatusSchema.safeParse(result.data) : null
      if (parsed?.success) setEditors(parsed.data)
      else { setEditors(null); setEditorError('No se pudo consultar el estado de los editores. El cierre permanece bloqueado.') }
    }).catch(() => { if (active) { setEditors(null); setEditorError('No se pudo consultar el estado de los editores. El cierre permanece bloqueado.') } })
    return () => { active = false }
  }, [unified, data.clinicalSessionId, p.id])

  const openEditor = async () => {
    if (busy.current || modeChanged || resolutionPending || editors === null || !data.clinicalSessionId) return
    busy.current = true
    setEditorError('')
    setEditorPhase('opening')
    let registrationStarted = false
    try {
      const scope = { patientId: p.id, sessionId: data.clinicalSessionId }
      const response = await clinicalEditor({ operation: 'context', ...scope })
      if (!response.ok) { setEditorError(response.error.message); setEditorPhase('idle'); return }
      const parsed = editorContextSchema.safeParse(response.data)
      if (!parsed.success || parsed.data.teeth.length !== 52 || parsed.data.teeth.some(t => t.state.legacyConflict)) {
        setEditorError('No se pudo preparar el estado dental. Revisa la sesión antes de editar.'); setEditorPhase('idle'); return
      }
      setContext(parsed.data)
      registrationStarted = true
      const command = { operation: 'open', ...scope, editorId: crypto.randomUUID(), key: crypto.randomUUID(),
        sessionRevision: parsed.data.sessionRevision, legacyRevision: parsed.data.legacyRevision, reason: interventionReason.trim() || null }
      pendingCommand.current = command
      setPendingCommandKind('open')
      const opened = await clinicalEditor(command)
      const parsedGuard = opened.ok ? editorGuardSchema.safeParse(opened.data) : null
      if (!parsedGuard?.success || parsedGuard.data.sessionRevision !== parsed.data.sessionRevision) {
        setEditorError('No se pudo confirmar el registro del editor. Comprueba su estado antes de continuar.'); setEditorPhase('uncertain'); return
      }
      setGuard(parsedGuard.data)
      pendingCommand.current = null
      setPendingCommandKind(null)
      setEditorPhase('editing')
      await refreshEditors()
    } catch {
      setEditorError(registrationStarted ? 'No se pudo confirmar el registro del editor. Comprueba su estado antes de continuar.' : 'No se pudo consultar la sesión. Inténtalo de nuevo.')
      setEditorPhase(registrationStarted ? 'uncertain' : 'idle')
    } finally { busy.current = false }
  }

  const saveUnified = async () => {
    if (busy.current || attachmentsPending || modeChanged || editorPhase !== 'editing' || !guard || !context || !data.clinicalSessionId) return
    const note = notes.notes.trim() ? notes.notes : null
    const dentalChanges = Object.values(changesRef.current).sort((a, b) => a.tooth - b.tooth)
    if (!note && dentalChanges.length === 0) { setEditorError('Agrega una nota o un cambio dental antes de guardar.'); return }
    busy.current = true
    setEditorError('')
    setEditorPhase('saving')
    try {
      const command = { operation: 'save', patientId: p.id, sessionId: data.clinicalSessionId,
        guardId: guard.guardId, generation: guard.generation, sessionRevision: context.sessionRevision, legacyRevision: context.legacyRevision,
        key: crypto.randomUUID(), note, changes: dentalChanges, reason: interventionReason.trim() || null }
      pendingCommand.current = command
      setPendingCommandKind('save')
      const result = await clinicalEditor(command)
      const saved = result.ok ? z.object({ receipt: z.uuid(), sessionRevision: z.number().int(), changeCount: z.number().int() }).safeParse(result.data) : null
      if (!saved?.success || saved.data.sessionRevision !== context.sessionRevision + 1 || saved.data.changeCount !== dentalChanges.length) {
        setEditorError('No se pudo confirmar el guardado. Conserva esta pantalla y comprueba el estado del editor antes de continuar.'); setEditorPhase('uncertain'); return
      }
      setEditorPhase('saved')
      await refreshEditors()
    } catch {
      setEditorError('No se pudo confirmar el guardado. Conserva esta pantalla y comprueba el estado del editor antes de continuar.')
      setEditorPhase('uncertain')
    } finally { busy.current = false }
  }

  const retryCommand = async () => {
    const command = pendingCommand.current
    if (busy.current || !command || (command.operation !== 'save' && command.operation !== 'open')) return
    busy.current = true
    setEditorError('')
    try {
      const result = await clinicalEditor(command)
      if (command.operation === 'open') {
        const opened = result.ok ? editorGuardSchema.safeParse(result.data) : null
        if (!opened?.success || opened.data.sessionRevision !== command.sessionRevision) throw new Error('uncertain')
        setGuard(opened.data)
        pendingCommand.current = null
        setPendingCommandKind(null)
        setEditorPhase('editing')
      } else {
        const saved = result.ok ? z.object({ receipt: z.uuid(), sessionRevision: z.number().int(), changeCount: z.number().int() }).safeParse(result.data) : null
        if (!saved?.success || saved.data.sessionRevision !== Number(command.sessionRevision) + 1 || saved.data.changeCount !== (command.changes as DentalChange[]).length) throw new Error('uncertain')
        setEditorPhase('saved')
      }
      await refreshEditors()
    } catch {
      setEditorPhase('uncertain')
      setEditorError('El resultado sigue sin confirmarse. El comando original se conserva en esta pantalla.')
    } finally { busy.current = false }
  }

  const checkReceipt = async () => {
    const command = pendingCommand.current
    if (busy.current || !command || command.operation !== 'save') return
    busy.current = true
    setEditorError('')
    try {
      const result = await clinicalEditor({ operation: 'receipt', patientId: command.patientId, sessionId: command.sessionId, guardId: command.guardId, key: command.key })
      const receipt = result.ok ? receiptSchema.safeParse(result.data) : null
      if (!receipt?.success) throw new Error('uncertain')
      if (receipt.data.state === 'not_committed') {
        setEditorError('Todavía no hay recibo confirmado. Puedes reintentar el mismo comando o resolver el editor; no se ha declarado fallido.')
      } else {
        if (receipt.data.sessionRevision !== Number(command.sessionRevision) + 1 || receipt.data.changeCount !== (command.changes as DentalChange[]).length) throw new Error('uncertain')
        setEditorPhase('saved')
        await refreshEditors()
      }
    } catch { setEditorError('No se pudo consultar el recibo. El resultado sigue sin confirmarse.') }
    finally { busy.current = false }
  }

  const resolveEditor = async (editor: z.infer<typeof editorStatusSchema>[number], action: 'confirm_saved' | 'abandon') => {
    if (busy.current || attachmentsPending || !data.clinicalSessionId || !resolutionReason.trim() || (action === 'abandon' && !abandonAcknowledged)) return
    if (action === 'confirm_saved' && (!editor.saveKey || !editor.receipt)) return
    if (pendingResolution.current) return
    const command = { operation: 'resolve', patientId: p.id, sessionId: data.clinicalSessionId, guardId: editor.guardId,
      generation: editor.generation, action, saveKey: action === 'confirm_saved' ? editor.saveKey : null,
      key: crypto.randomUUID(), reason: resolutionReason.trim(), warningAcknowledged: action === 'abandon' }
    pendingResolution.current = command
    setResolutionPending(true)
    await executeResolution(command)
  }
  const executeResolution = async (command: Record<string, unknown>) => {
    if (busy.current) return
    busy.current = true
    setEditorError('')
    try {
      const result = await clinicalEditor(command)
      const parsed = result.ok ? z.object({ guardId: z.uuid(), state: z.literal('resolved'), resolution: z.enum(['saved', 'abandoned']) }).safeParse(result.data) : null
      if (!parsed?.success || parsed.data.guardId !== command.guardId || parsed.data.resolution !== (command.action === 'abandon' ? 'abandoned' : 'saved')) throw new Error('uncertain')
      pendingResolution.current = null
      setResolutionPending(false)
      if (guard?.guardId === command.guardId || pendingCommand.current?.editorId === editors?.find(item => item.guardId === command.guardId)?.editorId) {
        pendingCommand.current = null
        setPendingCommandKind(null)
        changesRef.current = {}
        setChanges({})
        setNotes({ chiefComplaint: e.chiefComplaint ?? '', notes: '' })
        setContext(null)
        setGuard(null)
        setEditorPhase('idle')
      }
      setResolutionReason('')
      setAbandonAcknowledged(false)
      await refreshEditors()
      router.refresh()
    } catch { setEditorError('No se pudo confirmar la resolución. Reintenta la misma operación antes de continuar.') }
    finally { busy.current = false }
  }
  const [add, setAdd] = useState({ treatmentId: '', today: true })
  const [finishing, setFinishing] = useState(false)

  // Último hallazgo por pieza (historia + hoy).
  const marks = useMemo(() => {
    const m: Record<number, ToothMark> = {}
    for (const f of data.currentDental ?? latestDentalFindings(data.findings, data.toothStates)) m[f.tooth] = { condition: f.condition, today: f.encounterId === e.id }
    for (const change of Object.values(changes)) {
      if (change.action === 'clear') delete m[change.tooth]
      else m[change.tooth] = { condition: change.condition, today: true }
    }
    return m
  }, [data.findings, data.toothStates, data.currentDental, e.id, changes])
  const toothHistory = selected ? data.findings.filter((f) => f.tooth === selected) : []
  const today = data.plan.filter((i) => i.status === 'in_progress')
  const later = data.plan.filter((i) => i.status === 'planned' || i.status === 'accepted')
  const sum = (l: typeof today) => l.reduce((s, i) => s + i.priceCents, 0)
  const short = data.supplies.filter((x) => x.available < x.need)
  const chosen = data.treatments.find((t) => t.id === add.treatmentId)

  const saveDentalFinding = async (tooth: number, condition: ToothCondition) => {
    if (modeChanged) return 'El circuito clínico cambió. Revisa la sesión antes de continuar.'
    if (unified) {
      const state = context?.teeth.find(t => t.tooth === tooth)?.state
      if (editorPhase !== 'editing' || !state || state.legacyConflict) return 'No se puede editar esta pieza sin un editor registrado.'
      const next: Record<number, DentalChange> = { ...changesRef.current, [tooth]: { tooth, action: 'set', expectedRevision: state.revision, condition, surfaces: condition === 'sano' ? [] : surfaces } }
      changesRef.current = next
      setChanges(next)
      return
    }
    const result = await addFinding({ encounterId: e.id, patientId: p.id, tooth, condition, surfaces })
    if (!result.ok) return result.error.message
    router.refresh()
  }
  const clearDentalFinding = async (tooth: number) => {
    if (modeChanged) return 'El circuito clínico cambió. Revisa la sesión antes de continuar.'
    if (unified) {
      const state = context?.teeth.find(t => t.tooth === tooth)?.state
      if (editorPhase !== 'editing' || !state || state.legacyConflict) return 'No se puede editar esta pieza sin un editor registrado.'
      const next: Record<number, DentalChange> = { ...changesRef.current, [tooth]: { tooth, action: 'clear', expectedRevision: state.revision } }
      changesRef.current = next
      setChanges(next)
      return
    }
    const result = await removeFinding({ encounterId: e.id, tooth })
    if (!result.ok) return result.error.message
    router.refresh()
  }
  const childish = p.birthDate ? ageYears(p.birthDate) < 12 : false
  const [dentition, setDentition] = useState<Dentition>(childish ? 'temporal' : 'permanente')
  const selectedInfo = selected ? getToothInfo(selected) : undefined

  const handleSelectTooth = (n: number | undefined) => {
    setSelected(n)
    const draft = n ? changes[n] : undefined
    setSurfaces(draft ? (draft.action === 'set' ? draft.surfaces : []) : n ? ((data.currentDental ?? latestDentalFindings(data.findings, data.toothStates)).find((f) => f.tooth === n)?.surfaces ?? []) : [])
    if (n !== undefined) {
      setDentition(dentitionForTooth(n))
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_380px]">
      <div className="space-y-5">
        <section className="glass p-5">
          {unified && (
            <div className="mb-4 space-y-2">
              {editorPhase === 'idle' && <label className="block text-sm">Motivo de intervención administrativa (si corresponde)
                <input className="field" value={interventionReason} maxLength={500} onChange={ev => setInterventionReason(ev.target.value)} />
              </label>}
              {editorPhase === 'idle' && <button type="button" className="btn btn-secondary" disabled={modeChanged || resolutionPending || editors === null || !data.clinicalSessionId || !data.canFinish} onClick={openEditor}>Registrar editor clínico</button>}
              {modeChanged && <p role="alert" className="text-sm text-warn">El circuito clínico cambió. Revisa la sesión antes de continuar.</p>}
              {!data.clinicalSessionId && <p role="alert" className="text-sm text-warn">No se encontró una sesión clínica abierta para esta atención.</p>}
              {editorPhase === 'opening' && <p role="status">Registrando editor…</p>}
              {editorPhase === 'editing' && <p role="status">Editor registrado. Los cambios dentales quedan pendientes hasta guardar junto con la nota.</p>}
              {editorPhase === 'saved' && <p role="status">Guardado confirmado. El editor sigue pendiente de resolución antes de cerrar la atención.</p>}
              {editorPhase === 'uncertain' && pendingCommandKind && <div className="flex flex-wrap gap-2">
                {pendingCommandKind === 'save' && <button type="button" className="btn btn-secondary" onClick={checkReceipt}>Consultar recibo</button>}
                <button type="button" className="btn btn-secondary" onClick={retryCommand}>Reintentar la misma operación</button>
              </div>}
              {editorError && <p role="alert" className="text-sm text-bad">{editorError}</p>}
              {data.canFinish && data.clinicalSessionId && <ClinicalAttachments patientId={p.id} sessionId={data.clinicalSessionId} guard={guard} editing={editorPhase === 'editing' && !modeChanged} interventionReason={interventionReason} onPendingChange={setAttachmentsPending} />}
              <button type="button" className="btn btn-ghost" disabled={!data.clinicalSessionId} onClick={() => void refreshEditors()}>Actualizar editores pendientes</button>
              {editors === null && <p role="status">Estado de editores sin confirmar; el cierre permanece bloqueado.</p>}
              {unresolvedEditors.length > 0 && <div className="space-y-3 rounded-xl border border-warn/40 p-3">
                <p className="text-sm">Editores pendientes: confirma un guardado o resuelve una interrupción antes de cerrar.</p>
                <label className="block text-sm">Motivo de resolución
                  <input className="field" value={resolutionReason} maxLength={500} disabled={resolutionPending} onChange={ev => setResolutionReason(ev.target.value)} />
                </label>
                <label className="flex gap-2 text-sm"><input type="checkbox" checked={abandonAcknowledged} disabled={resolutionPending} onChange={ev => setAbandonAcknowledged(ev.target.checked)} />
                  Entiendo que abandonar puede perder el borrador que solo existe en la otra pantalla.</label>
                {unresolvedEditors.map(editor => <div key={editor.guardId} className="space-y-1 text-sm">
                  <p>Editor {editor.editorId} · autor {editor.actorId} · {editor.receipt ? 'guardado confirmado' : 'sin recibo confirmado'}</p>
                  {editor.receipt && editor.saveKey
                    ? <button type="button" className="btn btn-secondary" disabled={attachmentsPending || !resolutionReason.trim() || resolutionPending} onClick={() => void resolveEditor(editor, 'confirm_saved')}>Confirmar guardado y resolver</button>
                    : <button type="button" className="btn btn-secondary" disabled={attachmentsPending || !resolutionReason.trim() || !abandonAcknowledged || resolutionPending} onClick={() => void resolveEditor(editor, 'abandon')}>Abandonar editor</button>}
                </div>)}
                {resolutionPending && <button type="button" className="btn btn-secondary" onClick={() => { if (pendingResolution.current) void executeResolution(pendingResolution.current) }}>Reintentar resolución</button>}
              </div>}
            </div>
          )}
          <DentalWorkspace
            initialView="3d"
            marks={marks}
            selected={selected}
            onSelect={handleSelectTooth}
            dentition={dentition}
            onDentitionChange={setDentition}
            onMark={saveDentalFinding}
            onClear={clearDentalFinding}
            disabled={pending || attachmentsPending || modeChanged || (unified && editorPhase !== 'editing')}
            draft={unified}
            surfaces={surfaces}
            onSurfacesChange={setSurfaces}
          />
          {selected && selectedInfo && toothHistory.length > 0 && (
            <details className="mt-4 rounded-xl border border-white/8 bg-black/15 px-4 text-sm text-muted">
              <summary className="min-h-11 cursor-pointer py-3">
                Ver historia de {selectedInfo.name.toLowerCase()} · pieza {selected}
              </summary>
              <ul className="space-y-2 pb-4 text-xs">
                {toothHistory.map((finding) => (
                  <li key={finding.recordedAt + finding.condition}>
                    <span className="num">{formatDate(finding.recordedAt)}</span> ·{' '}
                    <span className="text-bone">{CONDITION_LABEL[finding.condition]}</span>
                    {finding.surfaces.length > 0 && ` (${finding.surfaces.join('')})`}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        <section className="glass p-5">
          <h2 className="title-gold mb-3 text-lg">Plan de tratamiento</h2>
          <PlanList
            title="Hoy"
            items={today}
            pending={pending}
            onToggle={(id) => run(() => setPlanItemToday({ id, today: false }))}
            onRemove={(id) => run(() => removePlanItem(id))}
            toggleLabel="Pasar a próxima sesión"
          />
          <PlanList
            title="Próximas sesiones"
            items={later}
            pending={pending}
            onToggle={(id) => run(() => setPlanItemToday({ id, today: true }))}
            onRemove={(id) => run(() => removePlanItem(id))}
            toggleLabel="Hacer hoy"
          />
          <form
            className="mt-4 flex flex-wrap items-end gap-2 border-t border-white/8 pt-4"
            onSubmit={(ev) => {
              ev.preventDefault()
              if (!add.treatmentId) return
              run(
                () =>
                  addPlanItem({
                    patientId: p.id,
                    encounterId: e.id,
                    treatmentId: add.treatmentId,
                    tooth: chosen?.requiresTooth ? selected : undefined,
                    surfaces: chosen?.requiresTooth ? surfaces : [],
                    today: add.today,
                  }),
                () => setAdd((v) => ({ ...v, treatmentId: '' })),
              )
            }}
          >
            <div className="min-w-56 flex-1">
              <Field label="Agregar tratamiento">
                {(id) => (
                  <select
                    id={id}
                    className="field"
                    value={add.treatmentId}
                    onChange={(ev) => setAdd({ ...add, treatmentId: ev.target.value })}
                  >
                    <option value="">Elige…</option>
                    {data.treatments.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} · {formatBs(t.priceCents)}
                        {t.requiresTooth ? ' · por pieza' : ''}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            <label className="flex items-center gap-2 pb-2 text-sm text-muted">
              <input
                type="checkbox"
                className="accent-[#c9a961]"
                checked={add.today}
                onChange={(ev) => setAdd({ ...add, today: ev.target.checked })}
              />
              Hoy
            </label>
            <button className="btn btn-secondary" disabled={pending || !add.treatmentId || (chosen?.requiresTooth && !selected)}>
              <Plus size={16} aria-hidden />
              {chosen?.requiresTooth ? (selected ? `Pieza ${selected}` : 'Elige pieza') : 'Agregar'}
            </button>
          </form>
          {data.treatments.length === 0 && (
            <p className="mt-2 text-xs text-warn">No hay tratamientos cargados. El administrador los carga en Configuración.</p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-white/8 pt-4">
            <div>
              <dt className="eyebrow">Hoy</dt>
              <dd className="num text-2xl text-bone">{formatBs(sum(today))}</dd>
            </div>
            <div>
              <dt className="eyebrow">Próximas sesiones</dt>
              <dd className="num text-2xl text-muted">{formatBs(sum(later))}</dd>
            </div>
          </dl>
        </section>
      </div>

      <div className="space-y-5">
        <section className="glass p-5">
          <h2 className="title-gold mb-3 text-lg">Notas de la atención</h2>
          <form
            className="space-y-3"
            onSubmit={(ev) => {
              ev.preventDefault()
              if (unified) void saveUnified()
              else run(() => saveEncounterNotes({ encounterId: e.id, ...notes }))
            }}
          >
            <Field label="Motivo de consulta">
              {(id) => (
                <input
                  id={id}
                  className="field"
                  maxLength={300}
                  value={notes.chiefComplaint}
                  disabled={unified || modeChanged}
                  onChange={(ev) => setNotes({ ...notes, chiefComplaint: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Evolución / notas clínicas">
              {(id) => (
                <textarea
                  id={id}
                  rows={6}
                  className="field"
                  maxLength={4000}
                  value={notes.notes}
                  disabled={modeChanged || (unified && editorPhase !== 'editing')}
                  onChange={(ev) => setNotes({ ...notes, notes: ev.target.value })}
                />
              )}
            </Field>
            <button className="btn btn-secondary w-full" disabled={pending || attachmentsPending || modeChanged || (unified && editorPhase !== 'editing')}>
              {unified ? 'Guardar nota y cambios dentales' : 'Guardar notas'}
            </button>
          </form>
        </section>

        <section className="glass p-5">
          <h2 className="title-gold mb-3 text-lg">Insumos de hoy</h2>
          {data.supplies.length === 0 ? (
            <p className="text-sm text-muted">Los tratamientos de hoy no tienen receta de insumos.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {data.supplies.map((x) => (
                <li key={x.item} className="flex items-center justify-between gap-2">
                  <span className="truncate text-muted">{x.item}</span>
                  <span className={`num shrink-0 ${x.available < x.need ? 'text-bad' : 'text-bone'}`}>
                    −{x.need}{' '}
                    <span className="text-xs text-muted">
                      de {x.available} {x.unit}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {short.length > 0 && <p className="mt-3 text-xs text-warn">{unified ? 'Los insumos faltantes quedarán pendientes de conciliación sin generar stock negativo.' : 'Faltan insumos: no se podrá finalizar hasta reponer en Inventario.'}</p>}
        </section>

        {data.canFinish && (
          <button className="btn btn-primary btn-xl w-full" disabled={pending || followupPending || quoteNeedsResolution || modeChanged || (!unified && today.length === 0) || hasRegisteredEditor} onClick={() => setFinishing(true)}>
            <CheckCircle2 size={20} aria-hidden />
            FINALIZAR Y COBRAR
          </button>
        )}
        {quoteNeedsResolution && <p role="alert" className="text-center text-sm text-warn">La cotización necesita conciliación antes de finalizar esta atención.</p>}
        {today.length === 0 && <p className="text-center text-xs text-muted">{unified ? 'Puedes finalizar sin tratamiento si guardaste una nota de evaluación.' : 'Agrega al menos un tratamiento para hoy.'}</p>}
      </div>

      <FinishDialog open={finishing} onClose={() => setFinishing(false)} data={data} />
    </div>
  )
}

function PlanList({
  title,
  items,
  pending,
  onToggle,
  onRemove,
  toggleLabel,
}: {
  title: string
  items: ConsultaData['plan']
  pending: boolean
  onToggle: (id: string) => void
  onRemove: (id: string) => void
  toggleLabel: string
}) {
  return (
    <div className="mb-3">
      <p className="eyebrow mb-1.5">{title}</p>
      {items.length === 0 ? (
        <p className="text-sm text-muted">—</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/8 bg-black/15 px-3 py-2">
              <span className="min-w-0 flex-1 text-sm text-bone">
                {i.treatmentName}
                <span className="block text-xs text-muted">
                  {i.tooth ? `Pieza ${i.tooth}${i.surfaces.length ? ` (${i.surfaces.join('')})` : ''}` : 'General'}
                </span>
              </span>
              <span className="num text-sm">{formatBs(i.priceCents)}</span>
              <button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={pending} onClick={() => onToggle(i.id)}>
                {toggleLabel}
              </button>
              <button
                type="button"
                className="btn btn-ghost p-1.5"
                disabled={pending}
                aria-label={`Quitar ${i.treatmentName}`}
                onClick={() => onRemove(i.id)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FinishDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: ConsultaData }) {
  return (
    <Modal open={open} onClose={onClose} title="Finalizar atención y cobrar">
      {open && <FinishBody data={data} onClose={onClose} />}
    </Modal>
  )
}

function FinishBody({ data, onClose }: { data: ConsultaData; onClose: () => void }) {
  const router = useRouter()
  const today = data.plan.filter((i) => i.status === 'in_progress')
  const subtotal = today.reduce((s, i) => s + i.priceCents, 0)
  // La misma clave en cada reintento: si la red falla y se vuelve a enviar, no se cobra dos veces.
  const [key] = useState(() => crypto.randomUUID())
  const [discount, setDiscount] = useState({ text: '', reason: '' })
  const discountCents = data.canDiscount ? (parseBs(discount.text || '0') ?? -1) : 0
  const total = subtotal - Math.max(0, discountCents)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [reference, setReference] = useState('')
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [shortage, setShortage] = useState<Shortage[] | null>(null)
  const [result, setResult] = useState<FinishResult | null>(null)
  const amountCents = amount.trim() === '' ? total : parseBs(amount)

  const submit = (pay: boolean) => {
    setError('')
    setFields({})
    if (discountCents < 0 || discountCents > subtotal) return setFields({ discount: 'Descuento no válido.' })
    if (discountCents > 0 && discount.reason.trim().length < 3) return setFields({ discountReason: 'Escribe el motivo del descuento.' })
    const cents = pay ? amountCents : 0
    if (cents === null || cents < 0 || cents > total) return setFields({ amount: `Monto entre Bs. 0 y ${formatBs(total)}.` })
    start(async () => {
      const r = await finishEncounter({
        encounterId: data.encounter!.id,
        idempotencyKey: key,
        amountCents: cents,
        method: cents > 0 ? method : undefined,
        reference: reference || undefined,
        discountCents: Math.max(0, discountCents),
        discountReason: discount.reason || undefined,
      })
      if (r.ok) return setResult(r.data)
      if (r.error.code === 'STOCK_SHORTAGE') setShortage((r.error.data as Shortage[]) ?? [])
      setError(r.error.message)
      setFields(r.error.fields ?? {})
    })
  }

  if (result) {
    return (
      <div className="text-center" role="status">
        <CheckCircle2 size={56} className="mx-auto text-ok" aria-hidden />
        <p className="title-gold mt-3 text-2xl">Atención finalizada</p>
        <p className="mt-1 text-sm text-muted">
          {result.number ? <>Factura <span className="num text-bone">{result.number}</span></> : 'Sin factura'}
        </p>
        <dl className="mt-5 grid grid-cols-3 gap-2 text-left">
          <div className="glass p-3">
            <dt className="eyebrow">Total</dt>
            <dd className="num text-lg">{formatBs(result.totalCents)}</dd>
          </div>
          <div className="glass p-3">
            <dt className="eyebrow">Cobrado</dt>
            <dd className="num text-lg text-ok">{formatBs(result.paidCents)}</dd>
          </div>
          <div className="glass p-3">
            <dt className="eyebrow">Saldo</dt>
            <dd className={`num text-lg ${result.balanceCents ? 'text-warn' : ''}`}>{formatBs(result.balanceCents)}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-muted">
          La cita quedó como atendida.{result.pendingSupplyCount ? ` Insumos pendientes de conciliación: ${result.pendingSupplyCount}.` : ' Se descontaron los insumos correspondientes.'}{result.balanceCents > 0 && ' El saldo queda en «Por cobrar» de Caja.'}
        </p>
        <div className="mt-5 flex justify-center gap-2">
          <button
            className="btn btn-primary"
            onClick={() => {
              onClose()
              router.refresh()
            }}
          >
            Listo
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <ul className="space-y-1 text-sm">
        {today.map((i) => (
          <li key={i.id} className="flex justify-between gap-2">
            <span>
              {i.treatmentName}
              {i.tooth ? ` · pieza ${i.tooth}` : ''}
            </span>
            <span className="num">{formatBs(i.priceCents)}</span>
          </li>
        ))}
        <li className="flex justify-between border-t border-white/10 pt-2 text-muted">
          <span>Subtotal</span>
          <span className="num">{formatBs(subtotal)}</span>
        </li>
      </ul>

      {data.canDiscount && (
        <div className="grid grid-cols-[120px_1fr] gap-2">
          <Field label="Descuento (Bs.)" error={fields.discount}>
            {(id) => (
              <input
                id={id}
                inputMode="decimal"
                className="field num"
                placeholder="0"
                value={discount.text}
                onChange={(ev) => setDiscount({ ...discount, text: ev.target.value })}
              />
            )}
          </Field>
          <Field label="Motivo del descuento" error={fields.discountReason}>
            {(id) => (
              <input
                id={id}
                className="field"
                maxLength={300}
                value={discount.reason}
                onChange={(ev) => setDiscount({ ...discount, reason: ev.target.value })}
              />
            )}
          </Field>
        </div>
      )}
      <p className="flex justify-between text-lg font-semibold">
        <span>Total</span>
        <span className="num text-gold">{formatBs(total)}</span>
      </p>

      <fieldset>
        <legend className="label">Método de pago</legend>
        <div className="grid grid-cols-4 gap-2">
          {METHODS.map((m) => (
            <label
              key={m}
              className={`flex cursor-pointer items-center justify-center rounded-xl border px-2 py-2 text-sm ${method === m ? 'border-gold/60 bg-gold/10 text-bone' : 'border-white/10 text-muted'}`}
            >
              <input type="radio" name="method" className="sr-only" checked={method === m} onChange={() => setMethod(m)} />
              {METHOD_LABEL[m]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Monto que paga hoy (Bs.)" error={fields.amount} hint="Vacío = total.">
          {(id) => (
            <input
              id={id}
              inputMode="decimal"
              className="field num"
              placeholder={String(total / 100)}
              value={amount}
              onChange={(ev) => setAmount(ev.target.value)}
            />
          )}
        </Field>
        <Field label="Referencia (opcional)" hint="N.º de transferencia o QR.">
          {(id) => <input id={id} className="field" maxLength={80} value={reference} onChange={(ev) => setReference(ev.target.value)} />}
        </Field>
      </div>

      {shortage && shortage.length > 0 && (
        <div role="alert" className="rounded-xl border border-bad/40 bg-bad/10 p-3 text-sm text-bad">
          <p className="font-semibold">Faltan insumos:</p>
          <ul className="mt-1 list-disc pl-5">
            {shortage.map((x) => (
              <li key={x.item}>
                {x.item}: se necesitan {x.need} {x.unit}, hay {x.available}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            <Link href="/inventario" className="underline">
              Ir a Inventario
            </Link>{' '}
            o quita del plan lo que no se hará hoy.
          </p>
        </div>
      )}
      {error && !shortage && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button className="btn btn-ghost" disabled={pending} onClick={() => submit(false)}>
          Finalizar sin cobrar
        </button>
        <button className="btn btn-primary" disabled={pending} onClick={() => submit(true)}>
          <Wallet size={16} aria-hidden />
          {pending ? 'Guardando…' : 'Cobrar y finalizar'}
        </button>
      </div>
    </div>
  )
}

function Finished({ data, pending, run }: { data: ConsultaData; pending: boolean; run: Run }) {
  const e = data.encounter!
  const doneItems = data.plan.filter((i) => i.completedEncounterId === e.id)
  const todayFindings = data.findings.filter((f) => f.encounterId === e.id)
  const [form, setForm] = useState({ reason: '', notes: '' })
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.3fr_1fr]">
      <section className="glass p-5">
        <h2 className="title-gold text-lg">Atención {e.status === 'voided' ? 'anulada' : 'finalizada'}</h2>
        <p className="text-sm text-muted">
          {formatDateTime(e.startedAt)} → {e.finishedAt ? formatDateTime(e.finishedAt) : '—'}
        </p>
        <dl className="mt-4 space-y-3 text-sm">
          <div>
            <dt className="eyebrow">Motivo</dt>
            <dd className="mt-1 text-bone">{e.chiefComplaint ?? '—'}</dd>
          </div>
          {e.notes && (
            <div>
              <dt className="eyebrow">Notas</dt>
              <dd className="mt-1 whitespace-pre-line text-bone">{e.notes}</dd>
            </div>
          )}
          <div>
            <dt className="eyebrow">Tratamientos realizados</dt>
            <dd className="mt-1 text-bone">
              {doneItems.length ? doneItems.map((i) => i.treatmentName + (i.tooth ? ` · ${i.tooth}` : '')).join(', ') : '—'}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Hallazgos</dt>
            <dd className="mt-1 text-bone">
              {todayFindings.length ? todayFindings.map((f) => `${f.tooth}: ${CONDITION_LABEL[f.condition]}`).join(', ') : '—'}
            </dd>
          </div>
        </dl>
        {data.invoice && (
          <div className="mt-4 rounded-xl border border-white/8 bg-black/15 p-3 text-sm">
            <p>
              Factura <span className="num text-bone">{data.invoice.number}</span> · total{' '}
              <span className="num">{formatBs(data.invoice.totalCents)}</span> · cobrado{' '}
              <span className="num text-ok">{formatBs(data.invoice.paidCents)}</span>
            </p>
            {data.invoice.totalCents > data.invoice.paidCents && (
              <p className="mt-1 text-warn">
                Saldo pendiente: <span className="num">{formatBs(data.invoice.totalCents - data.invoice.paidCents)}</span> (se cobra en
                Caja).
              </p>
            )}
          </div>
        )}
      </section>
      <section className="glass p-5">
        <h2 className="title-gold mb-1 text-lg">Addendas</h2>
        <p className="mb-3 text-xs text-muted">
          La historia cerrada no se edita: las correcciones se agregan con motivo y quedan registradas.
        </p>
        {data.addenda.length > 0 && (
          <ul className="mb-4 space-y-2 text-sm">
            {data.addenda.map((x) => (
              <li key={x.id} className="rounded-xl border border-white/8 bg-black/15 p-3">
                <p className="text-xs text-muted">
                  {formatDateTime(x.createdAt)} · {x.author} · {x.reason}
                </p>
                <p className="mt-1 whitespace-pre-line text-bone">{x.notes}</p>
              </li>
            ))}
          </ul>
        )}
        <form
          className="space-y-2"
          onSubmit={(ev) => {
            ev.preventDefault()
            run(
              () => addAddendum({ patientId: data.patient.id, encounterId: e.id, ...form }),
              () => setForm({ reason: '', notes: '' }),
            )
          }}
        >
          <Field label="Motivo">
            {(id) => (
              <input
                id={id}
                className="field"
                maxLength={300}
                value={form.reason}
                onChange={(ev) => setForm({ ...form, reason: ev.target.value })}
              />
            )}
          </Field>
          <Field label="Corrección o nota">
            {(id) => (
              <textarea
                id={id}
                rows={3}
                className="field"
                maxLength={4000}
                value={form.notes}
                onChange={(ev) => setForm({ ...form, notes: ev.target.value })}
              />
            )}
          </Field>
          <button className="btn btn-secondary w-full" disabled={pending || form.reason.trim().length < 3 || !form.notes.trim()}>
            Agregar addenda
          </button>
        </form>
      </section>
    </div>
  )
}
