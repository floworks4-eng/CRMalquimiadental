'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Field, PageHeader } from '../ui'
import { resolveCase, saveBotSettings, setConversationMode } from '@/server/actions/whatsapp'
import type { ActionResult } from '@/server/errors'
import type { WaBoard, WaConversation } from '@/server/queries/whatsapp'
import { formatDateTime } from '@/lib/domain/time'

const KIND: Record<string, string> = {
  complaint: 'Reclamo', emergency: 'Urgencia', human_request: 'Pide una persona', billing: 'Precios o pagos',
  appointment: 'Cita', clinical: 'Consulta clínica', technical: 'Falla del asistente', other: 'Otro',
}
const STAGE: Record<WaConversation['stage'], string> = { new: 'Nuevo', interested: 'Interesado', hot: 'Caliente', booked: 'Agendó', lost: 'No continuó' }
const PRIORITY = { urgent: 'Urgente', high: 'Alta', normal: 'Normal' }

function useRun() {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const run = (action: () => Promise<ActionResult<unknown>>) =>
    start(async () => {
      setError('')
      setSaved(false)
      const r = await action()
      if (!r.ok) return setError(r.error.fields ? Object.values(r.error.fields).join(' ') : r.error.message)
      setSaved(true)
      router.refresh()
    })
  return { pending, error, saved, run }
}

export function WhatsappView({ data }: { data: WaBoard }) {
  const { pending, error, run } = useRun()
  const [stage, setStage] = useState<WaConversation['stage'] | 'all'>('all')
  const shown = data.conversations.filter((c) => stage === 'all' || c.stage === stage)
  const count = (k: WaConversation['stage']) => data.conversations.filter((c) => c.stage === k).length
  return (
    <div className="fade-in space-y-5">
      <PageHeader eyebrow={data.settings.enabled ? 'El asistente está respondiendo' : 'El asistente está apagado'} title="WhatsApp" />
      {data.treatmentCount === 0 && (
        <p role="alert" className="glass p-4 text-sm text-warn">No hay tratamientos cargados: el asistente no puede ofrecer horarios. Agrégalos en <Link href="/configuracion?tab=tratamientos" className="underline">Configuración → Tratamientos</Link>.</p>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      <section className="glass p-5" aria-labelledby="wa-cases">
        <h2 id="wa-cases" className="title-gold text-lg">Casos por atender <span className="num text-sm text-muted">({data.cases.length})</span></h2>
        {data.cases.length === 0 ? <p className="mt-2 text-sm text-muted">No hay casos abiertos.</p> : (
          <ul className="mt-2 divide-y divide-white/8">
            {data.cases.map((k) => (
              <li key={k.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p><span className={k.priority === 'normal' ? 'text-gold-soft' : 'text-bad'}>{KIND[k.kind] ?? k.kind} · {PRIORITY[k.priority]}</span> · <Link href={`/whatsapp?c=${k.conversationId}`} className="text-bone underline underline-offset-2">{k.contact}</Link></p>
                  <p className="mt-1 whitespace-pre-line break-words text-muted">{k.summary}</p>
                  <p className="num mt-1 text-xs text-muted">{formatDateTime(k.createdAt)} · {k.phone}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a className="btn btn-secondary text-xs" href={`https://wa.me/${k.phone.replace('+', '')}`} target="_blank" rel="noreferrer">Abrir chat</a>
                  <button type="button" className="btn btn-ghost text-xs" disabled={pending} onClick={() => run(() => resolveCase({ caseId: k.id, returnToBot: false }))}>Resolver</button>
                  <button type="button" className="btn btn-primary text-xs" disabled={pending} onClick={() => run(() => resolveCase({ caseId: k.id, returnToBot: true }))}>Resolver y volver al asistente</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.selected && (
        <section className="glass p-5" aria-labelledby="wa-chat">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="wa-chat" className="title-gold text-lg">{data.selected.contact}</h2>
            <div className="flex flex-wrap gap-2">
              {data.selected.patientId && <Link href={`/pacientes/${data.selected.patientId}`} className="btn btn-ghost text-xs">Ver ficha</Link>}
              <button type="button" className="btn btn-secondary text-xs" disabled={pending}
                onClick={() => run(() => setConversationMode({ conversationId: data.selected!.id, mode: data.selected!.mode === 'bot' ? 'human' : 'bot' }))}>
                {data.selected.mode === 'bot' ? 'Tomar la conversación' : 'Devolver al asistente'}
              </button>
              <Link href="/whatsapp" className="btn btn-ghost text-xs">Cerrar</Link>
            </div>
          </div>
          <p className="mt-1 text-xs text-muted">{data.selected.mode === 'bot' ? 'Responde el asistente.' : 'El asistente está en pausa: responde una persona del equipo.'}{data.selected.note ? ` · ${data.selected.note}` : ''}</p>
          <ol className="mt-3 max-h-96 space-y-2 overflow-y-auto" tabIndex={0} aria-label="Mensajes">
            {data.messages.map((m) => (
              <li key={m.id} className={`max-w-[85%] rounded-xl border border-white/8 px-3 py-2 text-sm ${m.direction === 'out' ? 'ml-auto bg-gold/10' : 'bg-black/20'}`}>
                <p className="whitespace-pre-line break-words text-bone">{m.body}</p>
                <p className="num mt-1 text-xs text-muted">{m.direction === 'out' ? `Asistente${m.agent ? ` (${m.agent})` : ''}` : 'Paciente'} · {formatDateTime(m.at)}{m.status === 'failed' && ' · no se entregó'}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="glass p-5" aria-labelledby="wa-leads">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="wa-leads" className="title-gold text-lg">Contactos y clientes potenciales</h2>
          <div role="group" aria-label="Filtrar por etapa" className="flex flex-wrap gap-1">
            {(['all', 'hot', 'interested', 'booked', 'new', 'lost'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={stage === k} onClick={() => setStage(k)}
                className={`rounded-lg px-2.5 py-1 text-xs ${stage === k ? 'bg-white/10 text-gold ring-1 ring-gold/40' : 'text-muted hover:text-bone'}`}>
                {k === 'all' ? `Todos (${data.conversations.length})` : `${STAGE[k]} (${count(k)})`}
              </button>
            ))}
          </div>
        </div>
        {shown.length === 0 ? <p className="mt-2 text-sm text-muted">Sin contactos en esta etapa.</p> : (
          <ul className="mt-2 divide-y divide-white/8">
            {shown.map((c) => (
              <li key={c.id}>
                <Link href={`/whatsapp?c=${c.id}`} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm hover:bg-white/5">
                  <span className="min-w-0">
                    <span className="text-bone">{c.contact}</span>
                    <span className="block text-xs text-muted">{c.interest ?? 'Sin interés registrado'}{c.fromAd && ` · anuncio: ${c.fromAd}`}</span>
                  </span>
                  <span className="text-xs text-muted">
                    {c.mode === 'human' && <span className="text-warn">En manos del equipo · </span>}
                    <span className={c.stage === 'hot' ? 'text-gold' : ''}>{STAGE[c.stage]} · {c.score}/100</span>
                    {c.lastAt && <span className="num"> · {formatDateTime(c.lastAt)}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.canConfigure && <BotSettingsForm initial={data.settings} />}
    </div>
  )
}

function BotSettingsForm({ initial }: { initial: WaBoard['settings'] }) {
  const [f, setF] = useState(initial)
  const { pending, error, saved, run } = useRun()
  const check = (key: 'enabled' | 'sharePrices' | 'ackComplaints', label: string, help: string) => (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1" checked={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.checked })} />
      <span><span className="text-bone">{label}</span><span className="block text-xs text-muted">{help}</span></span>
    </label>
  )
  return (
    <form className="glass space-y-4 p-5" aria-labelledby="wa-settings" onSubmit={(e) => { e.preventDefault(); run(() => saveBotSettings(f)) }}>
      <h2 id="wa-settings" className="title-gold text-lg">Ajustes del asistente</h2>
      {check('enabled', 'Asistente encendido', 'Apagado solo contesta a los celulares de prueba.')}
      <Field label="Celulares de prueba" hint="Separados por coma. Ejemplo: 71234567, 69876543">
        {(id, d) => <input id={id} aria-describedby={d} className="field" value={f.testPhones} onChange={(e) => setF({ ...f, testPhones: e.target.value })} />}
      </Field>
      {check('sharePrices', 'Puede informar precios', 'Usa los precios de Configuración → Tratamientos. Actívalo solo si están validados.')}
      {check('ackComplaints', 'Acusar recibo de reclamos', 'Apagado: ante un reclamo no se contesta nada y solo se avisa al equipo.')}
      <Field label="Información autorizada" hint="Lo que el asistente puede contar: formas de pago, estacionamiento, cómo llegar, políticas de cambios, promociones vigentes.">
        {(id, d) => <textarea id={id} aria-describedby={d} rows={8} maxLength={6000} className="field" value={f.info} onChange={(e) => setF({ ...f, info: e.target.value })} />}
      </Field>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex items-center justify-end gap-3">
        {saved && <span role="status" className="text-sm text-ok">Guardado</span>}
        <button className="btn btn-primary" disabled={pending}>Guardar ajustes</button>
      </div>
    </form>
  )
}
