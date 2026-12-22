'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { z } from 'zod'
import { followup } from '@/server/actions/followup'
import { formatBs } from '@/lib/domain/money'
import type { ConsultaData, PlanItem } from '@/server/queries/clinical'

type Quote = NonNullable<ConsultaData['appointmentQuote']>
type Command = { operation: 'reconcile'; encounterId: string; itemId: string; key: string; expectedPriceCents: number; expectedVersion: number; reason: string }
const receipt = z.object({ reconciliationId:z.uuid(), planItemId:z.uuid(), quotedPriceCents:z.number().int().nonnegative(), quoteVersion:z.number().int().positive() })

export function QuoteReconciliation({ encounterId, quote, candidates }: { encounterId:string; quote:Quote; candidates:PlanItem[] }) {
  const router=useRouter()
  const [selected,setSelected]=useState('')
  const [reason,setReason]=useState('')
  const [busy,setBusy]=useState(false)
  const [uncertain,setUncertain]=useState(false)
  const [stale,setStale]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const pending=useRef<Command|null>(null)
  const running=useRef(false)
  const draft=!!selected || !!reason.trim() || uncertain || busy
  const priorItemElsewhere=!!quote.planItemId && !candidates.some(candidate=>candidate.id===quote.planItemId)
  useEffect(()=>{
    if(!draft) return
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''}
    window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[draft])
  useEffect(()=>{
    if(!draft) return
    const warn=(event:MouseEvent)=>{
      const link=event.target instanceof Element ? event.target.closest('a[href]') : null
      if(!link || link.getAttribute('href')?.startsWith('#') || window.confirm('Hay una conciliación pendiente. ¿Salir y perder el borrador local?')) return
      event.preventDefault();event.stopPropagation()
    }
    document.addEventListener('click',warn,true)
    const navigation=(window as Window & {navigation?:EventTarget}).navigation
    const warnHistory=(event:Event)=>{
      if((event as Event & {navigationType?:string}).navigationType==='traverse' && event.cancelable && !window.confirm('Hay una conciliación pendiente. ¿Salir y perder el borrador local?')) event.preventDefault()
    }
    navigation?.addEventListener('navigate',warnHistory)
    return ()=>{document.removeEventListener('click',warn,true);navigation?.removeEventListener('navigate',warnHistory)}
  },[draft])
  const send=async(command:Command,retry:boolean)=>{
    if(running.current) return
    running.current=true;setBusy(true);setError('')
    try {
      const result=await followup(command)
      if(!result.ok) {
        if(!retry && (result.error.code==='VALIDATION' || result.error.code==='CONFLICT')) {
          pending.current=null;setStale(true);setError(result.error.message);return
        }
        throw new Error('uncertain')
      }
      const parsed=receipt.safeParse(result.data)
      if(!parsed.success || parsed.data.planItemId!==command.itemId || parsed.data.quoteVersion!==command.expectedVersion || parsed.data.quotedPriceCents!==quote.quotedPriceCents) throw new Error('uncertain')
      pending.current=null;setUncertain(false);setSelected('');setReason('');setNotice('Cotización aplicada al tratamiento elegido.');router.refresh()
    } catch {setUncertain(true);setError('No se pudo confirmar la conciliación. Conserva esta pantalla y reintenta la misma operación.')}
    finally {running.current=false;setBusy(false)}
  }
  const submit=()=>{
    const item=candidates.find(candidate=>candidate.id===selected)
    if(!item || quote.quotedPriceCents === null || reason.trim().length<3 || pending.current || stale || busy) return
    if(!window.confirm(`¿Aplicar ${formatBs(quote.quotedPriceCents)} al tratamiento elegido?`)) return
    const command:Command={operation:'reconcile',encounterId,itemId:item.id,key:crypto.randomUUID(),expectedPriceCents:item.priceCents,expectedVersion:quote.quoteVersion,reason:reason.trim()}
    pending.current=command;void send(command,false)
  }
  return <section className="mt-3 space-y-2 rounded-xl border border-warn/30 p-3" aria-label="Conciliar cotización">
    <h3 className="font-semibold">Conciliar cotización</h3>
    <p className="text-sm">Elige el tratamiento de esta atención y confirma el importe cotizado. La decisión queda registrada con motivo.</p>
    {priorItemElsewhere && <p className="text-sm text-warn">El tratamiento cotizado anterior sigue en el plan. Retíralo antes de asignar la cotización a otro tratamiento.</p>}
    {candidates.length===0 ? <p className="text-sm text-warn">Agrega al plan el tratamiento correspondiente antes de conciliar.</p> : <>
      <label className="block text-sm">Tratamiento del plan<select className="field mt-1" value={selected} disabled={busy || uncertain || stale || priorItemElsewhere} onChange={event=>setSelected(event.target.value)}>
        <option value="">Selecciona…</option>{candidates.map(item=><option key={item.id} value={item.id}>{item.treatmentName}{item.tooth ? ` · pieza ${item.tooth}` : ''} · actual {formatBs(item.priceCents)}</option>)}
      </select></label>
      <label className="block text-sm">Motivo de conciliación<input className="field mt-1" maxLength={500} value={reason} disabled={busy || uncertain || stale} onChange={event=>setReason(event.target.value)} /></label>
      <button type="button" className="btn btn-secondary min-h-11" disabled={busy || uncertain || stale || priorItemElsewhere || !selected || reason.trim().length<3} onClick={submit}>Aplicar cotización confirmada</button>
    </>}
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {notice && <p role="status" className="text-sm text-ok">{notice}</p>}
    {stale && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={()=>{setStale(false);setSelected('');setReason('');setError('');router.refresh()}}>Actualizar plan</button>}
    {uncertain && <button type="button" className="btn btn-secondary min-h-11" disabled={busy} onClick={()=>{if(pending.current) void send(pending.current,true)}}>Reintentar la misma conciliación</button>}
  </section>
}
