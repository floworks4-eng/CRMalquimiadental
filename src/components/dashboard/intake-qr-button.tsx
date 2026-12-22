'use client'

import { useEffect, useRef, useState } from 'react'
import { QrCode, X } from 'lucide-react'
import { IntakePreparation } from '@/components/intake/intake-preparation'

type Appointment = { id: string; name: string; time: string }

export function IntakeQrButton({ appointments, available }: { appointments: Appointment[]; available: boolean }) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
  }, [open])

  return <>
    <button type="button" className="btn btn-secondary min-h-11" onClick={() => setOpen(true)}>
      <QrCode size={19} aria-hidden /> QR del formulario
    </button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby="intake-qr-title"
      className="glass glass-strong m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto p-5 text-bone backdrop:bg-black/60">
      <div className="flex items-start justify-between gap-4">
        <h2 id="intake-qr-title" className="title-gold text-xl">QR del formulario</h2>
        <button type="button" className="btn btn-ghost p-2" onClick={() => setOpen(false)} aria-label="Cerrar"><X size={18} aria-hidden /></button>
      </div>
      {!available ? <p className="mt-4 text-sm text-muted" role="status">El formulario todavía no está disponible en este entorno.</p> : <>
        <p className="mt-4 text-sm text-muted">Selecciona la cita del paciente nuevo. El QR será exclusivo de esa cita.</p>
        {appointments.length ? <label className="mt-4 block text-sm">Cita del paciente
          <select className="field mt-1" value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">Selecciona una cita…</option>
            {appointments.map(appointment => <option key={appointment.id} value={appointment.id}>{appointment.time} · {appointment.name}</option>)}
          </select>
        </label> : <p className="mt-4 text-sm text-muted">No hay citas de pacientes nuevos disponibles hoy.</p>}
        {selected && <IntakePreparation key={selected} appointmentId={selected} />}
      </>}
    </dialog>
  </>
}
