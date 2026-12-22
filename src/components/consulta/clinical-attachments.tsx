'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { clinicalEditor } from '@/server/actions/clinical-editor'

const attachmentSchema = z.object({
  uploadId: z.uuid(), guardId: z.uuid(), generation: z.number().int().positive(), actorId: z.uuid(), key: z.uuid(),
  status: z.enum(['pending', 'committed']), name: z.string(), mime: z.string(), size: z.number().int(),
  category: z.string(), visible: z.boolean(), reason: z.string().nullable(), canRetry: z.boolean(), fileId: z.uuid().nullable(),
}).refine(item => item.status !== 'committed' || item.fileId !== null)
type Attachment = z.infer<typeof attachmentSchema>
type Upload = { file: File; key: string; guardId: string; generation: number; category: string; visible: boolean; reason: string | null }
type Abandon = { uploadId: string; reason: string }
type Props = { patientId: string; sessionId: string; guard: { guardId: string; generation: number } | null; editing: boolean;
  interventionReason: string; onPendingChange: (pending: boolean) => void }

export function ClinicalAttachments({ patientId, sessionId, guard, editing, interventionReason, onPendingChange }: Props) {
  const [records, setRecords] = useState<Attachment[] | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [category, setCategory] = useState('document')
  const [visible, setVisible] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [reason, setReason] = useState('')
  const [ack, setAck] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [abandonUncertain, setAbandonUncertain] = useState(false)
  const upload = useRef<Upload | null>(null)
  const abandoning = useRef<Abandon | null>(null)
  const running = useRef(false)
  const pending = records === null || records.some(item => item.status === 'pending') || !!file || busy || uncertain
  useEffect(() => { onPendingChange(pending) }, [pending, onPendingChange])
  useEffect(() => () => onPendingChange(false), [onPendingChange])

  const refresh = useCallback(async () => {
    try {
      const response = await clinicalEditor({ operation: 'attachmentStatus', patientId, sessionId })
      const parsed = response.ok ? z.array(attachmentSchema).safeParse(response.data) : null
      if (!parsed?.success) throw new Error('status')
      setRecords(parsed.data)
      return parsed.data
    } catch { setRecords(null); setError('No se pudo comprobar el estado de los adjuntos. El cierre permanece bloqueado.'); return null }
  }, [patientId, sessionId])
  useEffect(() => { void Promise.resolve().then(refresh) }, [refresh])

  const send = async (command: Upload) => {
    if (running.current || abandoning.current) return
    running.current = true; upload.current = command; setBusy(true); setError(''); setMessage('')
    try {
      const body = new FormData()
      body.set('file', command.file); body.set('sessionId', sessionId); body.set('guardId', command.guardId)
      body.set('generation', String(command.generation)); body.set('key', command.key); body.set('category', command.category)
      body.set('patientVisible', String(command.visible)); if (command.reason) body.set('reason', command.reason)
      const response = await fetch(`/api/patients/${patientId}/clinical-attachments`, { method: 'POST', body, cache: 'no-store' })
      const value: unknown = await response.json()
      const parsed = response.ok ? z.object({ uploadId: z.uuid(), fileId: z.uuid(), status: z.literal('committed') }).safeParse(value) : null
      if (!parsed?.success) throw new Error('uncertain')
      upload.current = null; setFile(null); setUncertain(false); setAbandonUncertain(false); setMessage('Adjunto guardado y confirmado.')
      await refresh()
    } catch { setUncertain(true); setAbandonUncertain(false); setError('No se pudo confirmar el adjunto. Conserva el archivo y reintenta sin cambiarlo.') }
    finally { running.current = false; setBusy(false) }
  }
  const discard = async (command: Abandon) => {
    if (running.current) return
    running.current = true; abandoning.current = command; setBusy(true); setError('')
    try {
      const result = await clinicalEditor({ operation: 'attachmentAbandon', patientId, sessionId, uploadId: command.uploadId, reason: command.reason, warningAcknowledged: true })
      const parsed = result.ok ? z.object({ uploadId: z.uuid(), status: z.literal('abandoned') }).safeParse(result.data) : null
      if (!parsed?.success || parsed.data.uploadId !== command.uploadId) throw new Error('uncertain')
      abandoning.current = null; upload.current = null; setFile(null); setUncertain(false); setAbandonUncertain(false); setReason(''); setAck(false); setMessage('Carga abandonada; el objeto puede requerir conciliacion.')
      await refresh()
    } catch { setUncertain(true); setAbandonUncertain(true); setError('No se pudo confirmar el abandono. Reintenta la misma operacion.') }
    finally { running.current = false; setBusy(false) }
  }
  const start = () => {
    if (!file || !guard || !editing || records === null || records.some(item => item.status === 'pending') || busy || uncertain) return
    const command = { file, key: crypto.randomUUID(), guardId: guard.guardId, generation: guard.generation, category, visible,
      reason: interventionReason.trim() || null }
    void send(command)
  }
  const recover = (item: Attachment, selected: File | undefined) => {
    if (file || upload.current || !selected || !item.canRetry || selected.name.slice(0, 240) !== item.name || selected.type !== item.mime || selected.size !== item.size) {
      setError('Selecciona el mismo archivo, con nombre, tipo y tamano originales.'); return
    }
    setFile(selected)
    void send({ file: selected, key: item.key, guardId: item.guardId, generation: item.generation, category: item.category, visible: item.visible, reason: item.reason })
  }
  return <section className="space-y-3 rounded-xl border border-white/10 p-3" aria-label="Adjuntos de la sesion">
    <h3 className="font-semibold">Adjuntos de la sesion</h3>
    <p className="text-sm text-muted">Las cargas pendientes bloquean la resolucion y el cierre.</p>
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    <button type="button" className="btn btn-ghost min-h-11" disabled={busy} onClick={() => void refresh()}>Actualizar adjuntos</button>
    {records === null && <p role="status">Estado de adjuntos sin confirmar.</p>}
    {records?.map(item => <div key={item.uploadId} className="space-y-2 border-t border-white/10 pt-2">
      <p className="break-all text-sm">{item.name} · {item.status === 'committed' ? 'Guardado' : 'Carga pendiente'}</p>
      {item.status === 'pending' && <>
        {item.canRetry && !uncertain && <label className="block text-sm">Seleccionar el mismo archivo para reintentar
          <input type="file" disabled={busy || !!file} onChange={event => recover(item, event.target.files?.[0])} /></label>}
        <label className="block text-sm">Motivo de abandono del adjunto<input className="field mt-1" value={reason} maxLength={500} disabled={busy || (abandonUncertain && uncertain)} onChange={event => setReason(event.target.value)} /></label>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={ack} disabled={busy || (abandonUncertain && uncertain)} onChange={event => setAck(event.target.checked)} /> Entiendo que se abandonara esta carga y puede quedar un objeto pendiente de conciliacion.</label>
        <button type="button" className="btn btn-secondary min-h-11" disabled={busy || (abandonUncertain && uncertain) || !reason.trim() || !ack} onClick={() => void discard({ uploadId: item.uploadId, reason: reason.trim() })}>Abandonar adjunto</button>
      </>}
    </div>)}
    {uncertain && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={() => { if (abandoning.current) void discard(abandoning.current); else if (upload.current) void send(upload.current) }}>Reintentar la misma operacion</button>}
    {editing && guard && !uncertain && <div className="space-y-2 border-t border-white/10 pt-2">
      <label className="block text-sm">Archivo para adjuntar<input type="file" disabled={busy || records === null || records.some(item => item.status === 'pending')} accept="application/pdf,image/jpeg,image/png,image/webp,audio/webm,audio/mp4,audio/mpeg,audio/ogg,audio/wav" onChange={event => {
        const selected = event.target.files?.[0] ?? null; if (selected) onPendingChange(true); setFile(selected); setVisible(!selected?.type.startsWith('audio/')); setCategory(selected?.type.startsWith('audio/') ? 'audio' : selected?.type.startsWith('image/') ? 'image' : 'document')
      }} /></label>
      {file && <><label className="block text-sm">Categoria<select className="field mt-1" value={category} disabled={busy} onChange={event => setCategory(event.target.value)}>
        {Object.entries({document:'Documento',image:'Imagen',radiograph:'Radiografia',history:'Historia',surgical_contract:'Consentimiento',audio:'Audio'}).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select></label><label className="flex gap-2 text-sm"><input type="checkbox" checked={visible} disabled={busy} onChange={event => setVisible(event.target.checked)} /> Visible en la historia publicada</label>
      <button type="button" className="btn btn-secondary min-h-11" disabled={busy || !file.size || file.size > 3 * 1024 * 1024 || (file.type.startsWith('audio/') !== (category === 'audio'))} onClick={start}>Guardar adjunto</button>
      <button type="button" className="btn btn-ghost min-h-11" disabled={busy} onClick={() => setFile(null)}>Quitar archivo seleccionado</button></>}
    </div>}
  </section>
}
