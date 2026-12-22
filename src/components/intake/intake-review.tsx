'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'

const schema = z.object({ submissionId: z.uuid(), formVersion: z.string(), receivedAt: z.string(),
  identity: z.record(z.string(), z.unknown()), answers: z.record(z.string(), z.unknown()), definition: z.record(z.string(), z.unknown()),
  previous: z.object({ version: z.number().int(), source: z.string(), submittedAt: z.string(), formVersion: z.string().nullable(),
    definition: z.record(z.string(), z.unknown()).nullable(), answers: z.record(z.string(), z.unknown()).nullable(), legacy: z.record(z.string(), z.unknown()).nullable() }).nullable().optional(),
  changes: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,79}$/)).max(200).optional(),
  ageAtSubmissionYears: z.number().int().nonnegative().optional(), ageReferenceDate: z.iso.date().optional(),
  ageTimezone: z.literal('America/La_Paz').optional(), identityDocumentMissing: z.boolean().optional(),
  acceptanceText: z.string(), acceptanceVersion: z.string(), patient: z.record(z.string(), z.unknown()),
  patientRevision: z.number().int(), appointmentRevision: z.number().int(), anamnesisVersion: z.number().int(), reviewVersion: z.number().int(), reviewOutcome: z.string().nullable(), reviewCurrent: z.boolean(), requiresReconfirmation: z.boolean() })
type ReviewContext = z.infer<typeof schema>
const identityLabels: Record<string, string> = { givenNames: 'Nombres', familyNames: 'Apellidos', birthDate: 'Fecha de nacimiento', identityDocument: 'Documento', email: 'Correo', sex: 'Sexo', residence: 'Residencia', address: 'Dirección', mobilePhone: 'Celular', landlinePhone: 'Teléfono fijo', maritalStatus: 'Estado civil', occupation: 'Ocupación', representative: 'Representante', value: 'Respuesta', detail: 'Detalle' }
const answerLabels: Record<string, string> = { yes: 'Sí', no: 'No', unknown: 'No sé', not_applicable: 'No corresponde' }
function describe(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Sin respuesta'
  if (typeof value === 'object') {
    if (Array.isArray(value)) return value.length ? value.map(describe).join(', ') : 'Sin datos registrados'
    return Object.entries(value).map(([key, item]) => `${identityLabels[key] ?? key}: ${describe(item)}`).join(' · ')
  }
  return answerLabels[String(value)] ?? String(value)
}
function fieldLabel(definition: unknown, fallback: string) {
  return definition && typeof definition === 'object' && 'label' in definition && typeof definition.label === 'string' ? definition.label : fallback
}
function describeAnswer(value: unknown, definition: unknown) {
  if (typeof value === 'string' && definition && typeof definition === 'object' && 'choiceLabels' in definition &&
    definition.choiceLabels && typeof definition.choiceLabels === 'object' && value in definition.choiceLabels) {
    const label = (definition.choiceLabels as Record<string, unknown>)[value]
    if (typeof label === 'string') return label
  }
  return describe(value)
}
function answerValue(value: unknown) {
  return value && typeof value === 'object' && 'value' in value ? value.value : undefined
}

export function IntakeReview({ appointmentId, submissionId, onResolved }: { appointmentId: string; submissionId: string; onResolved?: (outcome: 'reviewed' | 'needs_clarification') => void }) {
  const [data, setData] = useState<ReviewContext | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, 'keep' | 'apply'>>({})
  const [acknowledgments, setAcknowledgments] = useState<string[]>([])
  const [identityConfirmed, setIdentityConfirmed] = useState(false)
  const [answersReviewed, setAnswersReviewed] = useState(false)
  const [reconfirmed, setReconfirmed] = useState(false)
  const [reason, setReason] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [stale, setStale] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef<Record<string, unknown> | null>(null)
  const running = useRef(false)
  const hasDraft = Object.keys(decisions).length > 0 || acknowledgments.length > 0 || identityConfirmed || answersReviewed || reconfirmed || !!reason.trim() || uncertain
  useEffect(() => {
    if (!hasDraft) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasDraft])
  const open = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/intake/review-context', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appointmentId, submissionId }) })
      if (!response.ok) throw new Error('unavailable')
      const parsed = schema.safeParse(await response.json())
      if (!parsed.success || parsed.data.submissionId !== submissionId) throw new Error('unavailable')
      setData(parsed.data); setStale(false); setNotice(''); setDecisions({}); setAcknowledgments([]); setIdentityConfirmed(false); setAnswersReviewed(false); setReconfirmed(false); setReason('')
      onResolved?.(parsed.data.reviewCurrent ? 'reviewed' : 'needs_clarification')
    } catch { setError('No se pudo abrir la ficha inicial. Comprueba la sesión y vuelve a intentarlo.') }
    finally { setBusy(false) }
  }
  const send = async (command: Record<string, unknown>, retry: boolean) => {
    if (running.current) return
    running.current = true; setBusy(true); setError('')
    try {
      const response = await fetch('/api/intake/review-resolve', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) })
      if (!response.ok) {
        if (!retry && [400, 403, 409, 422].includes(response.status)) {
          pending.current = null
          if (response.status === 409) setStale(true)
          setError(response.status === 409 ? 'La ficha, cita o datos vigentes cambiaron, o hay un conflicto de identidad. Actualiza antes de revisar de nuevo.' : 'Revisa las decisiones, aclaraciones y el motivo de intervención.')
          return
        }
        throw new Error('uncertain')
      }
      const result = z.object({ reviewId: z.uuid(), submissionId: z.uuid(), outcome: z.enum(['reviewed', 'reconfirmed', 'needs_clarification']), reviewVersion: z.number().int(), patientRevision: z.number().int() }).safeParse(await response.json())
      if (!result.success || result.data.submissionId !== submissionId || result.data.outcome !== command.outcome) throw new Error('uncertain')
      pending.current = null; setUncertain(false); setDecisions({}); setAcknowledgments([]); setIdentityConfirmed(false); setAnswersReviewed(false); setReconfirmed(false); setReason('')
      setData(null); onResolved?.(result.data.outcome === 'needs_clarification' ? 'needs_clarification' : 'reviewed')
      setNotice(result.data.outcome !== 'needs_clarification' ? 'Revisión guardada. La ficha está lista para el inicio protegido.' : 'Se registró que la ficha necesita aclaración.')
    } catch { setUncertain(true); setError('No se pudo confirmar la revisión. Mantén esta pantalla y reintenta la misma operación.') }
    finally { running.current = false; setBusy(false) }
  }
  const submit = (outcome: 'reviewed' | 'reconfirmed' | 'needs_clarification') => {
    if (!data || busy || stale || pending.current) return
    if (outcome === 'needs_clarification' && !reason.trim()) { setError('Explica el motivo de la aclaración.'); return }
    const command = { appointmentId, submissionId, key: crypto.randomUUID(), patientRevision: data.patientRevision,
      appointmentRevision: data.appointmentRevision, anamnesisVersion: data.anamnesisVersion, reviewVersion: data.reviewVersion, outcome,
      identityConfirmed: outcome !== 'needs_clarification' && identityConfirmed, answersReviewed: outcome !== 'needs_clarification' && answersReviewed,
      decisions: outcome !== 'needs_clarification' ? decisions : {}, acknowledgments: outcome !== 'needs_clarification' ? acknowledgments : [], reason: reason.trim() || null }
    pending.current = command; void send(command, false)
  }
  const fields = data ? [
    { key: 'name', label: 'Nombre completo', declared: `${data.identity.givenNames ?? ''} ${data.identity.familyNames ?? ''}`.trim(), current: data.patient.fullName },
    ...['birthDate', 'identityDocument', 'email', 'sex', 'residence', 'address', 'mobilePhone', 'landlinePhone', 'maritalStatus', 'occupation']
      .filter(key => data.identity[key] !== undefined && data.identity[key] !== null && data.identity[key] !== '')
      .map(key => ({ key, label: identityLabels[key] ?? key, declared: data.identity[key], current: data.patient[key] })),
  ] : []
  const anesthesiaNeedsContext = !!data && answerValue(data.answers.previousDentalAnesthesia) === 'no' && answerValue(data.answers.anesthesiaReaction) === 'yes'
  const needsAck = data ? [...new Set([
    ...Object.entries(data.answers).filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value) && 'value' in value &&
      (value.value === 'unknown' || (value.value === 'yes' && (!('detail' in value) || typeof value.detail !== 'string' || !value.detail.trim())) ||
        ((value.value === 'no' || value.value === 'not_applicable') && 'detail' in value && typeof value.detail === 'string' && value.detail.length > 0))).map(([key]) => key),
    ...(anesthesiaNeedsContext ? ['previousDentalAnesthesia', 'anesthesiaReaction'] : []),
    ...(data.changes ?? []),
    ...Object.entries(data.definition).filter(([, field]) => {
      const condition = z.object({ when: z.object({ field: z.string(), values: z.array(z.string()) }) }).safeParse(field)
      if (!condition.success) return false
      const dependency = data.answers[condition.data.when.field]
      const value = dependency && typeof dependency === 'object' && 'value' in dependency ? dependency.value : dependency
      return condition.data.when.values.includes(String(value))
    }).map(([key]) => key),
  ])] : []
  const canReconfirm = !data?.requiresReconfirmation || data.reviewVersion === 0 || data.reviewOutcome === 'reviewed' || data.reviewOutcome === 'reconfirmed'
  const needsAgeClarification = (data?.ageAtSubmissionYears ?? 0) > 120
  const complete = canReconfirm && fields.every(field => decisions[field.key]) && needsAck.every(key => acknowledgments.includes(key)) && identityConfirmed && answersReviewed && (!data?.requiresReconfirmation || reconfirmed) && (!needsAgeClarification || !!reason.trim())
  return <div className="space-y-3 border-t border-white/10 pt-3">
    {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    {notice && <p role="status" className="text-sm text-ok">{notice}</p>}
    {!data ? <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => void open()}>Abrir ficha inicial recibida</button> : <>
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="title-gold text-lg">Ficha inicial recibida</h3><button type="button" className="btn btn-ghost min-h-11" disabled={busy || uncertain} onClick={() => { if (!hasDraft || window.confirm('Hay decisiones sin guardar. ¿Cerrar la ficha?')) { setData(null); setDecisions({}); setAcknowledgments([]); setIdentityConfirmed(false); setAnswersReviewed(false); setReconfirmed(false); setReason('') } }}>Cerrar ficha</button></div>
      <p className="text-sm text-warn">{data.reviewCurrent ? 'La revisión registrada coincide con los datos actuales.' : data.reviewOutcome ? 'La revisión anterior no habilita el inicio con los datos actuales.' : 'Recibida, sin revisión profesional.'}</p>
      <p className="text-xs text-muted">Formulario {data.formVersion} · recibido {new Date(data.receivedAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</p>
      {data.identityDocumentMissing && <p className="text-sm text-warn">No se declaró documento de identidad. Comprueba la identidad antes de confirmar la revisión.</p>}
      {needsAgeClarification && <p className="text-sm text-warn">La edad calculada al recibir la declaración es {data.ageAtSubmissionYears} años (referencia {data.ageReferenceDate}, America/La_Paz). Registra una aclaración sin modificar la fecha declarada.</p>}
      <h4 className="font-semibold">Identificación declarada</h4><dl className="grid gap-2 sm:grid-cols-2">{Object.entries(data.identity).map(([key, value]) => <div key={key}><dt className="text-xs text-muted">{identityLabels[key] ?? key}</dt><dd className="break-words text-sm">{describe(value)}</dd></div>)}</dl>
      <h4 className="font-semibold">Datos vigentes de la ficha</h4><dl className="grid gap-2 sm:grid-cols-2">{Object.entries(data.patient).map(([key, value]) => <div key={key}><dt className="text-xs text-muted">{identityLabels[key] ?? key}</dt><dd className="break-words text-sm">{describe(value)}</dd></div>)}</dl>
      <h4 className="font-semibold">Respuestas declaradas</h4><dl className="space-y-2">{Object.entries(data.definition).map(([key, definition]) => {
        const label = fieldLabel(definition, key)
        return <div key={key}><dt className="text-sm text-muted">{label}</dt><dd className="break-words text-sm">{describeAnswer(data.answers[key], definition)}</dd></div>
      })}</dl>
      {anesthesiaNeedsContext && <p className="text-sm text-warn">Las respuestas sobre anestesia previa y reacción requieren aclaración de contexto.</p>}
      {data.previous && <details className="rounded-xl border border-white/10 p-3"><summary className="cursor-pointer font-semibold">Antecedente anterior · versión {data.previous.version}</summary>
        <p className="mt-2 text-sm text-muted">Origen: {data.previous.source} · {new Date(data.previous.submittedAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}. Los datos anteriores se conservan; una diferencia requiere revisión y no determina un diagnóstico.</p>
        {data.previous.answers && data.previous.definition ? <dl className="mt-2 space-y-2">{Object.entries(data.previous.definition).map(([key, definition]) => <div key={key}><dt className="text-sm text-muted">{fieldLabel(definition, key)}</dt><dd className="break-words text-sm">{describeAnswer(data.previous?.answers?.[key], definition)}</dd></div>)}</dl> :
          <dl className="mt-2 space-y-2">{Object.entries(data.previous.legacy ?? {}).map(([key, value]) => <div key={key}><dt className="text-sm text-muted">{({ allergies: 'Alergias registradas', allergyOther: 'Otra alergia registrada', conditions: 'Condiciones registradas', medications: 'Medicamentos registrados', reason: 'Motivo registrado', pregnancy: 'Embarazo registrado', anticoagulants: 'Anticoagulantes registrados', notes: 'Notas registradas' } as Record<string,string>)[key] ?? key}</dt><dd className="break-words text-sm">{describe(value)}</dd></div>)}</dl>}
        <p className="mt-2 text-xs text-muted">Solo se señalan automáticamente cambios entre campos con definiciones idénticas y valores presentes; revisa manualmente los demás antecedentes.</p>
      </details>}
      {(data.changes?.length ?? 0) > 0 && <p className="text-sm text-warn">Hay respuestas distintas de la versión anterior. Revisa ambas antes de confirmar.</p>}
      <details><summary className="cursor-pointer text-sm">Texto de aceptación registrado · {data.acceptanceVersion}</summary><p className="mt-2 whitespace-pre-wrap text-sm">{data.acceptanceText}</p></details>
      <p className="text-sm text-muted">La lectura por sí sola no confirma la revisión ni modifica la ficha.</p>
      {!data.reviewCurrent && <div className="space-y-4 rounded-xl border border-white/10 p-3">
        <h4 className="font-semibold">Conciliar y revisar</h4>
        {!canReconfirm && <p className="text-sm text-warn">La cita cambió antes de registrar una revisión. Por ahora solicita una nueva declaración para esta cita.</p>}
        <p className="text-sm text-muted">Elige qué conservar para cada dato declarado. No se fusionan pacientes ni se cambian datos sin elegirlo.</p>
        {fields.map(field => <fieldset key={field.key} disabled={busy || uncertain || stale} className="space-y-1 border-b border-white/10 pb-3"><legend className="font-medium">{field.label}</legend>
          <p className="text-sm">Declarado: {describe(field.declared)} · Vigente: {describe(field.current)}</p>
          {(['keep', 'apply'] as const).map(choice => <label key={choice} className="mr-4 inline-flex min-h-11 items-center gap-2"><input type="radio" name={`decision-${field.key}`} checked={decisions[field.key] === choice} onChange={() => setDecisions(previous => ({ ...previous, [field.key]: choice }))} />{choice === 'keep' ? 'Conservar vigente' : 'Aplicar declarado'}</label>)}
        </fieldset>)}
        {needsAck.length > 0 && <div><p className="text-sm">Revisa y reconoce los campos que requieren aclaración o revisión:</p>{needsAck.map(key => <label key={key} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy || uncertain || stale} checked={acknowledgments.includes(key)} onChange={event => setAcknowledgments(previous => event.target.checked ? [...previous, key] : previous.filter(value => value !== key))} />{fieldLabel(data.definition[key], key)}</label>)}</div>}
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy || uncertain || stale} checked={identityConfirmed} onChange={event => setIdentityConfirmed(event.target.checked)} /> Comprobé la identidad y resolví las diferencias.</label>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy || uncertain || stale} checked={answersReviewed} onChange={event => setAnswersReviewed(event.target.checked)} /> Revisé las respuestas declaradas.</label>
        {data.requiresReconfirmation && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={busy || uncertain || stale} checked={reconfirmed} onChange={event => setReconfirmed(event.target.checked)} /> Confirmé con el paciente que los antecedentes siguen vigentes y no requieren una nueva declaración.</label>}
        <label className="block text-sm">Motivo de aclaración o intervención administrativa<input className="field mt-1" maxLength={500} disabled={busy || uncertain || stale} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-primary min-h-11" disabled={busy || uncertain || stale || !complete} onClick={() => submit(data.requiresReconfirmation ? 'reconfirmed' : 'reviewed')}>{data.requiresReconfirmation ? 'Guardar reconfirmación' : 'Guardar revisión'}</button>
          <button type="button" className="btn btn-secondary min-h-11" disabled={busy || uncertain || stale || !reason.trim()} onClick={() => submit('needs_clarification')}>Solicitar aclaración</button>
          {stale && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => void open()}>Actualizar ficha</button>}
          {uncertain && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => { if (pending.current) void send(pending.current, true) }}>Reintentar la misma revisión</button>}</div>
      </div>}
    </>}
  </div>
}
