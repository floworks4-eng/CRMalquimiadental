'use client'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Field, PageHeader } from '../ui'
import { saveAgentSettings } from '@/server/actions/agent'
import type { AgentSettings } from '@/server/queries/agent'

export function AgentView({ initial }: { initial: AgentSettings }) {
  const router = useRouter()
  const [f, setF] = useState(initial)
  const [on, setOn] = useState(initial.enabled)
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const save = (next: AgentSettings) =>
    start(async () => {
      setError('')
      setSaved(false)
      const r = await saveAgentSettings(next)
      if (!r.ok) return setError(r.error.fields ? Object.values(r.error.fields).join(' ') : r.error.message)
      setOn(next.enabled)
      setF(next)
      setSaved(true)
      router.refresh()
    })
  const check = (key: 'sharePrices' | 'ackComplaints', label: string, help: string) => (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1" checked={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.checked })} />
      <span><span className="text-bone">{label}</span><span className="block text-xs text-muted">{help}</span></span>
    </label>
  )
  return (
    <div className="fade-in space-y-5">
      <PageHeader eyebrow="Asistente virtual" title="Agente" />

      <section className="glass flex flex-wrap items-center justify-between gap-3 p-5" aria-labelledby="agent-power">
        <div>
          <h2 id="agent-power" className="title-gold text-lg">{on ? 'El agente está encendido' : 'El agente está apagado'}</h2>
          <p className="mt-1 text-sm text-muted">{on ? 'Responde a todas las personas que escriben.' : 'Solo contesta a los celulares de prueba.'}</p>
        </div>
        {/* Se guarda sobre lo ya guardado: apagar no debe depender de lo que haya a medio escribir. */}
        <button type="button" className={on ? 'btn btn-secondary' : 'btn btn-primary'} disabled={pending} onClick={() => save({ ...initial, enabled: !on })}>
          {on ? 'Apagar agente' : 'Encender agente'}
        </button>
      </section>

      <form className="glass space-y-4 p-5" aria-labelledby="agent-settings" onSubmit={(e) => { e.preventDefault(); save({ ...f, enabled: on }) }}>
        <h2 id="agent-settings" className="title-gold text-lg">Qué sabe el agente</h2>
        <Field label="Descuentos y promociones vigentes" hint="El agente ofrece solo lo que escribas aquí. Ejemplo: 20 % en limpieza hasta el 31 de diciembre. Déjalo vacío si no hay.">
          {(id, d) => <textarea id={id} aria-describedby={d} rows={4} maxLength={2000} className="field" value={f.discounts} onChange={(e) => setF({ ...f, discounts: e.target.value })} />}
        </Field>
        <Field label="Información de la clínica" hint="Formas de pago, estacionamiento, cómo llegar, políticas de cambios.">
          {(id, d) => <textarea id={id} aria-describedby={d} rows={8} maxLength={6000} className="field" value={f.info} onChange={(e) => setF({ ...f, info: e.target.value })} />}
        </Field>
        {check('sharePrices', 'Puede informar precios', 'Usa los precios de Configuración → Tratamientos. Actívalo solo si están validados.')}
        {check('ackComplaints', 'Acusar recibo de reclamos', 'Apagado: ante un reclamo no se contesta nada y solo se avisa al equipo.')}
        <Field label="Correo del doctor" hint="Recibe un aviso en urgencias, reclamos y consultas clínicas. Déjalo vacío si no quiere avisos por correo.">
          {(id, d) => <input id={id} type="email" aria-describedby={d} className="field" value={f.doctorEmail} onChange={(e) => setF({ ...f, doctorEmail: e.target.value })} />}
        </Field>
        <Field label="Celulares de prueba" hint="Separados por coma. Ejemplo: 71234567, 69876543">
          {(id, d) => <input id={id} aria-describedby={d} className="field" value={f.testPhones} onChange={(e) => setF({ ...f, testPhones: e.target.value })} />}
        </Field>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex items-center justify-end gap-3">
          {saved && <span role="status" className="text-sm text-ok">Guardado</span>}
          <button className="btn btn-primary" disabled={pending}>Guardar</button>
        </div>
      </form>
    </div>
  )
}
