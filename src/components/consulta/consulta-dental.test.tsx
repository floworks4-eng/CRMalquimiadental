// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ConsultaView } from './consulta-view'
import type { ConsultaData } from '@/server/queries/clinical'

const actions = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn(), notes: vi.fn(), editor: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: actions.refresh }) }))
vi.mock('@/server/actions/clinical-editor', () => ({ clinicalEditor: actions.editor }))
vi.mock('@/components/intake/intake-preparation', () => ({ IntakePreparation: () => <div>Formulario protegido ficticio</div> }))
vi.mock('./followup', () => ({ Followup: () => null }))
vi.mock('./clinical-attachments', async () => {
  const { useEffect } = await import('react')
  return { ClinicalAttachments: ({ onPendingChange }: { onPendingChange: (pending: boolean) => void }) => {
    useEffect(() => onPendingChange(false), [onPendingChange]); return null
  } }
})
vi.mock('./quote-reconciliation', () => ({ QuoteReconciliation: () => null }))
vi.mock('@/server/actions/clinical', () => ({
  addFinding: actions.add,
  removeFinding: actions.remove,
  addAddendum: vi.fn(),
  addPlanItem: vi.fn(),
  finishEncounter: vi.fn(),
  removePlanItem: vi.fn(),
  saveEncounterNotes: actions.notes,
  setPlanItemToday: vi.fn(),
  startEncounter: vi.fn(),
}))
vi.mock('../dental-render', () => ({ DentalRender: () => <div>Modelo 3D</div> }))

const data: ConsultaData = {
  appointment: {
    id: 'appointment',
    startsAt: '2026-11-01T14:00:00Z',
    endsAt: '2026-11-01T15:00:00Z',
    status: 'in_progress',
    source: 'phone',
    notes: null,
    cancellationReason: null,
    checkedInAt: null,
    updatedAt: '2026-11-01T14:00:00Z',
    patient: { id: 'patient', fullName: 'Paciente de prueba' },
    dentist: { id: 'dentist', fullName: 'Odontólogo' },
    cabinet: { id: 'cabinet', name: 'Consultorio' },
    treatment: null,
    campaignName: null,
  },
  patient: { id: 'patient', fullName: 'Paciente de prueba', birthDate: '1990-01-01', phone: null },
  encounter: {
    id: 'encounter',
    status: 'in_progress',
    chiefComplaint: null,
    notes: null,
    startedAt: '2026-11-01T14:00:00Z',
    finishedAt: null,
  },
  toothStates: [],
  findings: [
    { tooth: 16, condition: 'corona', surfaces: ['M'], encounterId: 'encounter', recordedAt: '2026-11-01T14:00:00Z', notes: null },
  ],
  anamnesis: null,
  plan: [],
  treatments: [],
  supplies: [],
  invoice: null,
  addenda: [],
  canFinish: true,
  canDiscount: false,
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})
beforeEach(() => {
  vi.clearAllMocks()
  actions.editor.mockReset()
  actions.add.mockResolvedValue({ ok: true, data: undefined })
  actions.remove.mockResolvedValue({ ok: true, data: undefined })
})
afterEach(cleanup)

it('muestra el formulario local solo cuando el circuito clínico protegido está disponible', () => {
  const pending = { ...data, patient: { ...data.patient, status: 'new' as const }, appointment: { ...data.appointment, status: 'checked_in' as const }, encounter: null, intakeLocalEnabled: true, currentDental: null }
  const view = render(<ConsultaView data={pending} />)
  expect(screen.queryByText('Formulario protegido ficticio')).toBeNull()
  expect(screen.getByRole('button', { name: 'INICIAR ATENCIÓN' }).matches(':disabled')).toBe(false)
  view.rerender(<ConsultaView data={{ ...pending, currentDental: undefined }} />)
  expect(screen.queryByText('Formulario protegido ficticio')).toBeNull()
  view.rerender(<ConsultaView data={{ ...pending, currentDental: [] }} />)
  expect(screen.getByText('Formulario protegido ficticio')).toBeTruthy()
})

describe('Marcación visual integrada a la consulta', () => {
  it('envía paciente, atención y pieza correctos, y conserva las caras ya registradas al cambiar de hallazgo', async () => {
    render(<ConsultaView data={data} />)
    fireEvent.click(screen.getByRole('button', { name: /pieza 16: Corona/ }))
    const editor = screen.getByRole('dialog', { name: 'Estado del diente' })
    fireEvent.click(within(editor).getByRole('button', { name: 'Roto / fracturado' }))
    await waitFor(() =>
      expect(actions.add).toHaveBeenCalledExactlyOnceWith({
        patientId: 'patient',
        encounterId: 'encounter',
        tooth: 16,
        condition: 'fractura',
        surfaces: ['M'],
      }),
    )
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Estado del diente' })).toBeTruthy())
    expect(actions.refresh).toHaveBeenCalledTimes(1)
  })

  it('muestra el rechazo del servidor en el editor y no anuncia guardado', async () => {
    actions.add.mockResolvedValue({ ok: false, error: { code: 'IMMUTABLE', message: 'Esta atención ya terminó.' } })
    render(<ConsultaView data={data} />)
    fireEvent.click(screen.getByRole('button', { name: /pieza 21:/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Estado del diente' })).getByRole('button', { name: 'Caries' }))
    expect(await screen.findByText('Esta atención ya terminó.')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Estado del diente' })).toBeTruthy()
    expect(screen.queryByText('Estado guardado: Caries · pieza 21')).toBeNull()
    expect(actions.refresh).not.toHaveBeenCalled()
  })

  it('quita únicamente la marca de la pieza elegida en la atención actual', async () => {
    render(<ConsultaView data={data} />)
    fireEvent.click(screen.getByRole('button', { name: /pieza 16: Corona/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Estado del diente' })).getByRole('button', { name: 'Quitar marca de hoy' }))
    await waitFor(() => expect(actions.remove).toHaveBeenCalledExactlyOnceWith({ encounterId: 'encounter', tooth: 16 }))
    expect(actions.add).not.toHaveBeenCalled()
    expect(actions.refresh).toHaveBeenCalledTimes(1)
  })
})


it('shows newer patient-chart state in Consulta and preserves its surfaces when replacing it', async () => {
  render(<ConsultaView data={{ ...data, toothStates: [{ tooth: 16, condition: 'sano', surfaces: ['O'], encounterId: '', recordedAt: '2026-11-02T14:00:00Z', notes: null }] }} />)
  fireEvent.click(screen.getByRole('button', { name: /pieza 16: Sano/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Estado del diente' })).getByRole('button', { name: 'Caries' }))
  await waitFor(() => expect(actions.add).toHaveBeenCalledWith({ patientId: 'patient', encounterId: 'encounter', tooth: 16, condition: 'caries', surfaces: ['O'] }))
})
it('does not restore a historical mark when the canonical projection is empty', () => {
  render(<ConsultaView data={{ ...data, currentDental: [] }} />)
  expect(screen.queryByRole('button', { name: /pieza 16: Corona/ })).toBeNull()
  expect(screen.getByRole('button', { name: /pieza 16:/ })).toBeTruthy()
})
it('shows healthy as an explicit current state when a historical mark exists', () => {
  render(<ConsultaView data={{ ...data, currentDental: [{ tooth: 16, condition: 'sano', surfaces: [], encounterId: '', recordedAt: '', notes: null }] }} />)
  expect(screen.getByRole('button', { name: /pieza 16: Sano/ })).toBeTruthy()
})

const guardId = '00000000-0000-4000-8000-000000000103'
const receipt = '00000000-0000-4000-8000-000000000104'
const unifiedData: ConsultaData = { ...data, currentDental: [], clinicalSessionId: 'session' }
it('muestra las notas confirmadas de la sesión tras refrescar sin mezclarlas con el nuevo borrador', () => {
  actions.editor.mockResolvedValue({ ok: true, data: [] })
  render(<ConsultaView data={{ ...unifiedData, sessionNotes: [{ id: 'saved-note', body: 'Evolución ficticia guardada', createdAt: '2026-12-19T12:00:00Z' }] }} />)
  expect(screen.getByText('Evolución ficticia guardada')).toBeTruthy()
  expect((screen.getByLabelText('Evolución / notas clínicas') as HTMLTextAreaElement).value).toBe('')
})
it('muestra la cotización y advierte si no está aplicada al plan', () => {
  render(<ConsultaView data={{...data, appointmentQuote:{treatmentId:'treatment',treatmentName:'Tratamiento ficticio',quotedPriceCents:10000,quoteVersion:2,applied:true,planItemId:null}}} />)
  expect(screen.getByText(/Cotización registrada versión 2/)).toBeTruthy()
  expect(screen.getByText(/fue retirado o necesita conciliación/)).toBeTruthy()
})
it('bloquea el cierre cuando una cotización confirmada aún requiere conciliación', async () => {
  actions.editor.mockResolvedValue({ok:true,data:[]})
  render(<ConsultaView data={{...unifiedData, appointmentQuote:{treatmentId:'treatment',treatmentName:'Tratamiento ficticio',quotedPriceCents:10000,quoteVersion:2,applied:false,planItemId:null}}} />)
  await screen.findByText(/cotización necesita conciliación antes de finalizar/)
  expect((screen.getByRole('button',{name:'FINALIZAR Y COBRAR'}) as HTMLButtonElement).disabled).toBe(true)
})
it('bloquea el cierre si se pospone el tratamiento cotizado y se añade otro igual', async () => {
  actions.editor.mockResolvedValue({ok:true,data:[]})
  const item={id:'old',treatmentId:'treatment',treatmentName:'Tratamiento ficticio',tooth:null,surfaces:[],status:'planned' as const,priceCents:10000,encounterId:'encounter',completedEncounterId:null,createdAt:'2026-12-20T12:00:00Z'}
  render(<ConsultaView data={{...unifiedData,plan:[item,{...item,id:'replacement',status:'in_progress',priceCents:15000}],
    appointmentQuote:{treatmentId:'treatment',treatmentName:'Tratamiento ficticio',quotedPriceCents:10000,quoteVersion:2,applied:true,planItemId:'old'}}} />)
  await screen.findByText(/cotización necesita conciliación antes de finalizar/)
  expect((screen.getByRole('button',{name:'FINALIZAR Y COBRAR'}) as HTMLButtonElement).disabled).toBe(true)
})
const teeth = [1, 2, 3, 4].flatMap(q => Array.from({ length: 8 }, (_, i) => q * 10 + i + 1))
  .concat([5, 6, 7, 8].flatMap(q => Array.from({ length: 5 }, (_, i) => q * 10 + i + 1)))
function editorResponses() {
  let opened = false
  let saved = false
  actions.editor.mockImplementation(async (input: { operation: string }) => {
    if (input.operation === 'status') return { ok: true, data: opened ? [{ guardId, editorId: receipt, actorId: receipt, generation: 1, state: saved ? 'saving' : 'editing', saveKey: saved ? receipt : null, receipt: saved ? receipt : null }] : [] }
    if (input.operation === 'context') return { ok: true, data: { sessionRevision: 3, legacyRevision: 2, teeth: teeth.map(tooth => ({ tooth, state: { revision: tooth === 16 ? 4 : 0, legacyConflict: false } })) } }
    if (input.operation === 'open') { opened = true; return { ok: true, data: { guardId, generation: 1, state: 'editing', sessionRevision: 3 } } }
    if (input.operation === 'resolve') { opened = false; return { ok: true, data: { guardId, state: 'resolved', resolution: 'saved' } } }
    saved = true
    return { ok: true, data: { receipt, sessionRevision: 4, changeCount: 1 } }
  })
}

it('registra el editor antes de permitir cambios y guarda nota y pieza en un solo lote', async () => {
  editorResponses()
  render(<ConsultaView data={unifiedData} />)
  expect((screen.getByLabelText('Evolución / notas clínicas') as HTMLTextAreaElement).disabled).toBe(true)
  await waitFor(() => expect((screen.getByRole('button', { name: /Registrar editor/ }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Registrar editor clínico' }))
  await screen.findByText(/Editor registrado/)
  expect(actions.editor.mock.calls.map(([command]) => command.operation).filter(operation => operation === 'context' || operation === 'open')).toEqual(['context', 'open'])
  fireEvent.change(screen.getByLabelText('Evolución / notas clínicas'), { target: { value: 'Nota ficticia' } })
  fireEvent.click(screen.getByRole('button', { name: /pieza 16:/ }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Estado del diente' })).getByRole('button', { name: 'Caries' }))
  await screen.findByText(/Cambio pendiente: Caries/)
  fireEvent.click(screen.getByRole('button', { name: 'Guardar nota y cambios dentales' }))
  await screen.findByText(/Guardado confirmado/)
  expect(actions.editor).toHaveBeenCalledWith(expect.objectContaining({ operation: 'save', guardId, generation: 1, sessionRevision: 3, legacyRevision: 2,
    note: 'Nota ficticia', changes: [{ tooth: 16, action: 'set', expectedRevision: 4, condition: 'caries', surfaces: [] }] }))
  expect(actions.add).not.toHaveBeenCalled()
  expect(actions.notes).not.toHaveBeenCalled()
  expect((screen.getByRole('button', { name: 'FINALIZAR Y COBRAR' }) as HTMLButtonElement).disabled).toBe(true)
})

it('bloquea cambios y cierre cuando el registro del editor queda incierto', async () => {
  editorResponses()
  actions.editor.mockImplementation(async (input: { operation: string }) => {
    if (input.operation === 'status') return { ok: true, data: [] }
    if (input.operation === 'context') return { ok: true, data: { sessionRevision: 3, legacyRevision: 2, teeth: teeth.map(tooth => ({ tooth, state: { revision: 0, legacyConflict: false } })) } }
    throw new Error('offline')
  })
  render(<ConsultaView data={unifiedData} />)
  await waitFor(() => expect((screen.getByRole('button', { name: /Registrar editor/ }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Registrar editor clínico' }))
  await screen.findByText(/No se pudo confirmar el registro/)
  expect((screen.getByLabelText('Evolución / notas clínicas') as HTMLTextAreaElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'FINALIZAR Y COBRAR' }) as HTMLButtonElement).disabled).toBe(true)
  expect(actions.add).not.toHaveBeenCalled()
})

it('conserva la nota y no anuncia éxito cuando el resultado del guardado es incierto', async () => {
  editorResponses()
  actions.editor.mockImplementation(async (input: { operation: string }) => {
    if (input.operation === 'status') return { ok: true, data: [] }
    if (input.operation === 'context') return { ok: true, data: { sessionRevision: 3, legacyRevision: 2, teeth: teeth.map(tooth => ({ tooth, state: { revision: 0, legacyConflict: false } })) } }
    if (input.operation === 'open') return { ok: true, data: { guardId, generation: 1, state: 'editing', sessionRevision: 3 } }
    throw new Error('offline')
  })
  render(<ConsultaView data={unifiedData} />)
  await waitFor(() => expect((screen.getByRole('button', { name: /Registrar editor/ }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Registrar editor clínico' }))
  await screen.findByText(/Editor registrado/)
  fireEvent.change(screen.getByLabelText('Evolución / notas clínicas'), { target: { value: 'Nota ficticia' } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar nota y cambios dentales' }))
  await screen.findByText(/No se pudo confirmar el guardado/)
  expect((screen.getByLabelText('Evolución / notas clínicas') as HTMLTextAreaElement).value).toBe('Nota ficticia')
  expect(screen.queryByText(/Guardado confirmado/)).toBeNull()
  expect((screen.getByRole('button', { name: 'FINALIZAR Y COBRAR' }) as HTMLButtonElement).disabled).toBe(true)
})

it('recupera un recibo tras perder la respuesta y confirma la resolución', async () => {
  let saveCommand: Record<string, unknown> | undefined
  let resolved = false
  actions.editor.mockImplementation(async (command: Record<string, unknown>) => {
    if (command.operation === 'status') return { ok: true, data: saveCommand && !resolved ? [{ guardId, editorId: receipt, actorId: receipt, generation: 1, state: 'saving', saveKey: saveCommand.key, receipt }] : [] }
    if (command.operation === 'context') return { ok: true, data: { sessionRevision: 3, legacyRevision: 2, teeth: teeth.map(tooth => ({ tooth, state: { revision: 0, legacyConflict: false } })) } }
    if (command.operation === 'open') return { ok: true, data: { guardId, generation: 1, state: 'editing', sessionRevision: 3 } }
    if (command.operation === 'save') { saveCommand = command; throw new Error('respuesta perdida') }
    if (command.operation === 'receipt') return { ok: true, data: { state: 'committed', receipt, sessionRevision: 4, changeCount: 0 } }
    if (command.operation === 'resolve') { resolved = true; return { ok: true, data: { guardId, state: 'resolved', resolution: 'saved' } } }
  })
  render(<ConsultaView data={unifiedData} />)
  await waitFor(() => expect((screen.getByRole('button', { name: /Registrar editor/ }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Registrar editor clínico' }))
  await screen.findByText(/Editor registrado/)
  fireEvent.change(screen.getByLabelText('Evolución / notas clínicas'), { target: { value: 'Nota ficticia' } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar nota y cambios dentales' }))
  await screen.findByText(/No se pudo confirmar el guardado/)
  fireEvent.click(screen.getByRole('button', { name: 'Consultar recibo' }))
  await screen.findByText(/Guardado confirmado/)
  expect(actions.editor).toHaveBeenCalledWith(expect.objectContaining({ operation: 'receipt', guardId, key: saveCommand?.key }))
  fireEvent.change(screen.getByLabelText('Motivo de resolución'), { target: { value: 'Recibo verificado' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar guardado y resolver' }))
  await waitFor(() => expect(actions.editor).toHaveBeenCalledWith(expect.objectContaining({ operation: 'resolve', action: 'confirm_saved', saveKey: saveCommand?.key, reason: 'Recibo verificado' })))
  await screen.findByRole('button', { name: 'Registrar editor clínico' })
})

it('exige motivo y advertencia para abandonar un editor interrumpido', async () => {
  let resolved = false
  actions.editor.mockImplementation(async (command: Record<string, unknown>) => {
    if (command.operation === 'status') return { ok: true, data: resolved ? [] : [{ guardId, editorId: receipt, actorId: receipt, generation: 1, state: 'editing', saveKey: null, receipt: null }] }
    if (command.operation === 'resolve') { resolved = true; return { ok: true, data: { guardId, state: 'resolved', resolution: 'abandoned' } } }
  })
  render(<ConsultaView data={unifiedData} />)
  const abandon = await screen.findByRole('button', { name: 'Abandonar editor' }) as HTMLButtonElement
  expect(abandon.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Motivo de resolución'), { target: { value: 'Interrupción ficticia' } })
  expect(abandon.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: /Entiendo que abandonar/ }))
  fireEvent.click(abandon)
  await waitFor(() => expect(actions.editor).toHaveBeenCalledWith(expect.objectContaining({ operation: 'resolve', action: 'abandon', warningAcknowledged: true, reason: 'Interrupción ficticia' })))
})

it('reintenta una respuesta perdida con la misma clave y el contenido exacto', async () => {
  const saves: Record<string, unknown>[] = []
  actions.editor.mockImplementation(async (command: Record<string, unknown>) => {
    if (command.operation === 'status') return { ok: true, data: [] }
    if (command.operation === 'context') return { ok: true, data: { sessionRevision: 3, legacyRevision: 2, teeth: teeth.map(tooth => ({ tooth, state: { revision: 0, legacyConflict: false } })) } }
    if (command.operation === 'open') return { ok: true, data: { guardId, generation: 1, state: 'editing', sessionRevision: 3 } }
    if (command.operation === 'save') {
      saves.push(command)
      if (saves.length === 1) throw new Error('respuesta perdida')
      return { ok: true, data: { receipt, sessionRevision: 4, changeCount: 0 } }
    }
  })
  render(<ConsultaView data={unifiedData} />)
  await waitFor(() => expect((screen.getByRole('button', { name: /Registrar editor/ }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Registrar editor clínico' }))
  await screen.findByText(/Editor registrado/)
  fireEvent.change(screen.getByLabelText('Evolución / notas clínicas'), { target: { value: 'Nota ficticia' } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar nota y cambios dentales' }))
  await screen.findByText(/No se pudo confirmar el guardado/)
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar la misma operación' }))
  await screen.findByText(/Guardado confirmado/)
  expect(saves).toHaveLength(2)
  expect(saves[1]).toEqual(saves[0])
})

it('reintenta una resolución incierta con la misma clave y motivo', async () => {
  const attempts: Record<string, unknown>[] = []
  let resolved = false
  actions.editor.mockImplementation(async (command: Record<string, unknown>) => {
    if (command.operation === 'status') return { ok: true, data: resolved ? [] : [{ guardId, editorId: receipt, actorId: receipt, generation: 1, state: 'editing', saveKey: null, receipt: null }] }
    if (command.operation === 'resolve') {
      attempts.push(command)
      if (attempts.length === 1) throw new Error('respuesta perdida')
      resolved = true
      return { ok: true, data: { guardId, state: 'resolved', resolution: 'abandoned' } }
    }
  })
  render(<ConsultaView data={unifiedData} />)
  await screen.findByRole('button', { name: 'Abandonar editor' })
  fireEvent.change(screen.getByLabelText('Motivo de resolución'), { target: { value: 'Interrupción ficticia' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /Entiendo que abandonar/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Abandonar editor' }))
  await screen.findByText(/No se pudo confirmar la resolución/)
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar resolución' }))
  await waitFor(() => expect(attempts).toHaveLength(2))
  expect(attempts[1]).toEqual(attempts[0])
})
