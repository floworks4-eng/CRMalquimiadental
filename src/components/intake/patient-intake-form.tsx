'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { contractSchema, validateSubmission, type IntakeContract } from '@/server/intake/schema'
import { todayLaPaz } from '@/lib/domain/time'

type Identity = { givenNames: string; familyNames: string; birthDate: string; identityDocument: string; email: string; sex: string; residence: string; address: string; mobilePhone: string; landlinePhone: string; maritalStatus: string; occupation: string }
type Representative = { givenNames: string; familyNames: string; relationship: string; identityDocument: string; phone: string; representationReason: string }
const initialIdentity: Identity = { givenNames: '', familyNames: '', birthDate: '', identityDocument: '', email: '', sex: '', residence: '', address: '', mobilePhone: '', landlinePhone: '', maritalStatus: '', occupation: '' }
const initialRepresentative: Representative = { givenNames: '', familyNames: '', relationship: '', identityDocument: '', phone: '', representationReason: '' }
const labels: Record<keyof Identity, string> = { givenNames: 'Nombres', familyNames: 'Apellidos', birthDate: 'Fecha de nacimiento', identityDocument: 'Documento de identidad', email: 'Correo electrónico', sex: 'Sexo', residence: 'Lugar de residencia', address: 'Dirección', mobilePhone: 'Teléfono celular', landlinePhone: 'Teléfono fijo', maritalStatus: 'Estado civil', occupation: 'Profesión u ocupación' }
const representativeLabels: Record<keyof Representative, string> = { givenNames: 'Nombres del representante', familyNames: 'Apellidos del representante', relationship: 'Relación con el paciente', identityDocument: 'Documento del representante', phone: 'Teléfono del representante', representationReason: 'Motivo de representación' }
const options = { yes: 'Sí', no: 'No', unknown: 'No sé', not_applicable: 'No corresponde' }

export function PatientIntakeForm() {
  const token = useRef('')
  const frozen = useRef<Record<string, unknown> | null>(null)
  const busy = useRef(false)
  const stepHeading = useRef<HTMLParagraphElement>(null)
  const movingStep = useRef(false)
  const [scanAttempt, setScanAttempt] = useState(0)
  const [contract, setContract] = useState<IntakeContract | null>(null)
  const [phase, setPhase] = useState<'loading' | 'editing' | 'sending' | 'uncertain' | 'received' | 'unavailable'>('loading')
  const [identity, setIdentity] = useState<Identity>(initialIdentity)
  const [representative, setRepresentative] = useState<Representative>(initialRepresentative)
  const [hasRepresentative, setHasRepresentative] = useState(false)
  const [answers, setAnswers] = useState<Record<string, unknown>>({})
  const [accepted, setAccepted] = useState(false)
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [scanNotice, setScanNotice] = useState(false)
  const [fields, setFields] = useState<string[]>([])

  useEffect(() => {
    // During initial hydration the development router can restore its initial
    // URL. Remove the fragment again if that happens; never store it on disk.
    const scrub = window.setInterval(() => {
      if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname)
    }, 100)
    const stopScrub = window.setTimeout(() => window.clearInterval(scrub), 5000)
    if (!token.current) {
      const params = new URLSearchParams(window.location.hash.slice(1))
      const found = params.getAll('token')
      window.history.replaceState(null, '', window.location.pathname)
      const credential = found.length === 1 ? found[0] : ''
      if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) { void Promise.resolve().then(() => setPhase('unavailable')); return () => { window.clearInterval(scrub); window.clearTimeout(stopScrub) } }
      token.current = credential
    }
    let cancelled = false
    void fetch('/api/public/intake/context', { method: 'POST', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.current}` }, body: '{}' })
      .then(async response => {
        if (!response.ok) throw new Error('unavailable')
        const parsed = contractSchema.safeParse(await response.json())
        if (!parsed.success) throw new Error('invalid')
        if (!cancelled) { setContract(parsed.data); setPhase('editing') }
      }).catch(() => { if (!cancelled) setPhase('unavailable') })
    return () => { window.clearInterval(scrub); window.clearTimeout(stopScrub); cancelled = true }
  }, [scanAttempt])

  useEffect(() => {
    const onHashChange = () => {
      const found = new URLSearchParams(window.location.hash.slice(1)).getAll('token')
      if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname)
      if (found.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(found[0])) return
      // A new scan cannot replace a draft or an uncertain submission.
      if (phase !== 'unavailable') {
        if (phase !== 'loading' && found[0] !== token.current) setScanNotice(true)
        return
      }
      setScanNotice(false)
      token.current = found[0]
      setPhase('loading')
      setScanAttempt(attempt => attempt + 1)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [phase])

  useEffect(() => {
    if (phase !== 'editing' && phase !== 'sending' && phase !== 'uncertain') return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [phase])

  useEffect(() => {
    if (!movingStep.current) return
    movingStep.current = false
    stepHeading.current?.scrollIntoView?.({ block: 'start' })
    stepHeading.current?.focus({ preventScroll: true })
  }, [step])

  const changeStep = (next: number) => {
    if (next === step) return
    movingStep.current = true
    setStep(next)
  }

  const active = (field: IntakeContract['clinicalFields'][string]) => {
    if (!field.when) return true
    const source = answers[field.when.field]
    const value = source && typeof source === 'object' && 'value' in source ? source.value : source
    return field.when.values.includes(String(value))
  }
  const updateIdentity = (key: keyof Identity, value: string) => { setAccepted(false); setIdentity(current => ({ ...current, [key]: value })) }
  const updateRepresentative = (key: keyof Representative, value: string) => { setAccepted(false); setRepresentative(current => ({ ...current, [key]: value })) }
  const updateAnswer = (key: string, value: unknown) => { setAccepted(false); setAnswers(current => ({ ...current, [key]: value })) }
  const hiddenAnswers = contract ? Object.entries(answers).filter(([key, value]) => value != null && !active(contract.clinicalFields[key])) : []
  const showValidation = (paths: string[]) => {
    setFields(paths)
    if (paths.some(path => path === 'identification' || path.startsWith('identification.'))) changeStep(0)
    else if (paths.some(path => path === 'clinicalAnswers' || path.startsWith('clinicalAnswers.'))) changeStep(1)
    setError('Revisa los campos indicados antes de enviar.')
  }
  const send = async (payload: Record<string, unknown>, retry = false) => {
    if (busy.current) return
    busy.current = true; setPhase('sending'); setError('')
    try {
      const response = await fetch('/api/public/intake/submit', { method: 'POST', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.current}` }, body: JSON.stringify(payload) })
      if (response.status === 422 && !retry) {
        let paths: string[] = []
        try {
          const errors = z.object({ fields: z.array(z.string().regex(/^[A-Za-z0-9.]{1,160}$/)).max(200).optional() }).safeParse(await response.json())
          if (errors.success) paths = errors.data.fields ?? []
        } catch { /* A confirmed validation rejection need not contain a body. */ }
        setPhase('editing'); frozen.current = null; showValidation(paths); return
      }
      if (!response.ok) throw new Error('uncertain')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('status' in result) || result.status !== 'accepted' || !('receipt' in result) || !z.uuid().safeParse(result.receipt).success) throw new Error('uncertain')
      frozen.current = null; setPhase('received')
    } catch { setPhase('uncertain'); setError('No se pudo confirmar el envío. Mantén esta pantalla abierta y reintenta el mismo envío.') }
    finally { busy.current = false }
  }
  const submit = () => {
    if (!contract || !accepted || phase !== 'editing') { setError('Revisa la declaración y confirma tu aceptación.'); return }
    if (hiddenAnswers.length) { changeStep(1); setError('Hay respuestas que dejaron de aplicar. Revísalas y elimínalas explícitamente antes de enviar.'); return }
    const clean = (value: Record<string, string>) => Object.fromEntries(Object.entries(value).filter(([, v]) => v.trim() !== ''))
    const id = { ...clean(identity), ...(hasRepresentative ? { representative: clean(representative) } : {}) }
    const signer = hasRepresentative ? representative : identity
    const selectedAnswers = Object.fromEntries(Object.entries(answers).filter(([key, value]) => value != null && active(contract.clinicalFields[key])))
    const payload = { submissionKey: crypto.randomUUID(), formVersion: contract.formVersion, identification: id, clinicalAnswers: selectedAnswers,
      acceptance: { accepted: true, acceptanceVersion: contract.acceptanceVersion, mechanism: 'explicit_button_v1', signerRole: hasRepresentative ? 'representative' : 'patient',
        signer: { givenNames: signer.givenNames, familyNames: signer.familyNames, ...(signer.identityDocument.trim() ? { identityDocument: signer.identityDocument } : {}) } } }
    const valid = validateSubmission(payload, contract, todayLaPaz())
    if (!valid.success) { showValidation(valid.error.issues.map(issue => issue.path.join('.'))); return }
    setFields([]); frozen.current = payload; void send(payload)
  }
  const fieldError = (path: string) => fields.some(field => field === path || field.startsWith(path + '.'))
  const inputClass = (path: string) => `field mt-1 ${fieldError(path) ? 'border-bad' : ''}`

  return <main className="mx-auto min-h-screen max-w-2xl px-4 py-6 sm:px-6 sm:py-8 [&_.field]:text-base">
    <p className="eyebrow">Alquimia Dental · entorno de prueba</p>
    <h1 className="title-gold mt-2 text-3xl">Ficha inicial</h1>
    <p className="mt-2 text-sm text-muted">Formulario de prueba con información ficticia. No utilizar con pacientes reales.</p>
    {scanNotice && <p role="alert" className="mt-6">Ya hay un formulario abierto. El nuevo código no se abrió; consulta al profesional antes de continuar.</p>}
    {phase === 'loading' && <p role="status" className="mt-6">Cargando formulario…</p>}
    {phase === 'unavailable' && <p role="alert" className="mt-6">Este enlace no está disponible. Vuelve a escanear el código. Si ya enviaste el formulario o no se abre, consulta al profesional.</p>}
    {phase === 'received' && <p role="status" className="glass mt-6 p-5">Tu formulario de prueba fue recibido. Puedes avisar al profesional.</p>}
    {contract && phase !== 'received' && <div className="glass mt-6 space-y-5 p-5">
      {error && <p role="alert" className="rounded-lg border border-bad/40 p-3 text-sm">{error}</p>}
      {phase === 'uncertain' && <button type="button" className="btn btn-primary min-h-11 w-full" onClick={() => { if (frozen.current) void send(frozen.current, true) }}>Reintentar el mismo envío</button>}
      {(phase === 'editing' || phase === 'sending') && <>
        <p ref={stepHeading} tabIndex={-1} className="scroll-mt-4 text-sm text-muted outline-none" aria-live="polite">Paso {step + 1} de 3 · {step === 0 ? 'Identificación' : step === 1 ? 'Preguntas' : 'Revisión y aceptación'}</p>
        <fieldset disabled={phase === 'sending'}>
        {step === 0 && <section className="space-y-4"><h2 className="title-gold text-xl">Identificación</h2>
          {(Object.keys(initialIdentity) as (keyof Identity)[]).map(key => <label key={key} className="block text-sm">{labels[key]}{['givenNames','familyNames','birthDate'].includes(key) ? ' *' : ''}
            {key === 'sex' ? <select className={inputClass('identification.sex')} value={identity.sex} onChange={ev => updateIdentity('sex', ev.target.value)}><option value="">Sin indicar</option><option value="F">F</option><option value="M">M</option><option value="X">X</option></select> :
              <input className={inputClass(`identification.${key}`)} value={identity[key]} type={key === 'birthDate' ? 'date' : key === 'email' ? 'email' : key.includes('Phone') ? 'tel' : 'text'} onChange={ev => updateIdentity(key, ev.target.value)} />}
            {fieldError(`identification.${key}`) && <span className="text-bad"> Revisa este campo.</span>}</label>)}
          <label className="flex min-h-12 cursor-pointer items-center gap-3"><input className="h-5 w-5 shrink-0" type="checkbox" checked={hasRepresentative} onChange={ev => { setAccepted(false); setHasRepresentative(ev.target.checked) }} /> Responde un representante</label>
          {hasRepresentative && (Object.keys(initialRepresentative) as (keyof Representative)[]).map(key => <label key={key} className="block text-sm">{representativeLabels[key]}
            <input className={inputClass(`identification.representative.${key}`)} value={representative[key]} type={key === 'phone' ? 'tel' : 'text'} onChange={ev => updateRepresentative(key, ev.target.value)} />
            {fieldError(`identification.representative.${key}`) && <span className="text-bad"> Revisa este campo.</span>}</label>)}
          {fieldError('identification.representative') && <p className="text-bad">Revisa los datos del representante. Las personas menores de edad necesitan uno.</p>}
        </section>}
        {step === 1 && <section className="space-y-5"><h2 className="title-gold text-xl">Preguntas</h2>
          {Object.entries(contract.clinicalFields).filter(([, field]) => active(field)).map(([key, field]) => <fieldset key={key} className="space-y-2 rounded-xl border border-white/10 p-3"><legend className="px-1">{field.label || key}</legend>
            {field.type === 'answer' ? <div className="space-y-2">{Object.entries(options).filter(([v]) => v !== 'not_applicable' || field.allowNotApplicable).map(([value, label]) => <label key={value} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2"><input className="h-5 w-5 shrink-0" type="radio" name={key} checked={(answers[key] as { value?: string } | undefined)?.value === value} onChange={() => updateAnswer(key, { ...((answers[key] as object) ?? {}), value })} /> {label}</label>)}
              <label className="block text-sm">Detalles (opcional)<input className="field mt-1" value={(answers[key] as { detail?: string } | undefined)?.detail ?? ''} onChange={ev => updateAnswer(key, { ...((answers[key] as object) ?? {}), detail: ev.target.value })} /></label></div> :
              field.type === 'enum' ? <select aria-label={field.label || key} className="field" value={String(answers[key] ?? '')} onChange={ev => updateAnswer(key, ev.target.value || null)}><option value="">Selecciona…</option>{field.choices?.map(choice => <option key={choice} value={choice}>{field.choiceLabels?.[choice] ?? choice}</option>)}</select> :
                <input aria-label={field.label || key} className="field" type={field.type === 'integer' ? 'number' : 'text'} value={String(answers[key] ?? '')} onChange={ev => updateAnswer(key, ev.target.value === '' ? null : field.type === 'integer' ? Number(ev.target.value) : ev.target.value)} />}
            {fieldError(`clinicalAnswers.${key}`) && <p className="text-sm text-bad">Revisa esta respuesta.</p>}
          </fieldset>)}
          {hiddenAnswers.map(([key]) => <div key={key} className="rounded-xl border border-warn/40 p-3 text-sm"><p>La respuesta «{contract.clinicalFields[key].label || key}» dejó de aplicar. Puedes volver a la respuesta anterior o eliminarla.</p>
            <button type="button" className="btn btn-secondary mt-2 min-h-11" onClick={() => updateAnswer(key, null)}>Eliminar respuesta de {contract.clinicalFields[key].label || key}</button></div>)}
        </section>}
        {step === 2 && <section className="space-y-4"><h2 className="title-gold text-xl">Revisión y aceptación de prueba</h2>
          <p>Revisa tus datos y respuestas en los pasos anteriores antes de enviar.</p><p className="whitespace-pre-wrap">{contract.acceptanceText}</p>
          <label className="flex min-h-12 cursor-pointer items-center gap-3"><input className="h-5 w-5 shrink-0" type="checkbox" checked={accepted} onChange={ev => setAccepted(ev.target.checked)} /> Acepto el texto mostrado para esta prueba.</label>
        </section>}
        </fieldset>
        <div className="flex flex-wrap gap-3 border-t border-white/10 pt-4">
          {step > 0 && <button type="button" className="btn btn-secondary min-h-12 w-full sm:w-auto" disabled={phase === 'sending'} onClick={() => changeStep(step - 1)}>Anterior</button>}
          {step < 2 ? <button type="button" className="btn btn-primary min-h-12 w-full sm:w-auto" disabled={phase === 'sending'} onClick={() => changeStep(step + 1)}>Siguiente</button> : <button type="button" className="btn btn-primary min-h-12 w-full sm:w-auto" disabled={phase === 'sending'} onClick={submit}>Enviar formulario</button>}
        </div>
      </>}
    </div>}
  </main>
}
