// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntakePreparation } from './intake-preparation'

const api = vi.hoisted(() => ({ forms: vi.fn() }))
vi.mock('@/server/actions/intake-local', () => ({ listLocalIntakeForms: api.forms }))
vi.mock('./intake-qr', () => ({ IntakeQr: ({ value }: { value: string }) => <output data-testid="fixture-qr">{value}</output> }))
const appointmentId = '00000000-0000-4000-8000-000000000201', formId = '00000000-0000-4000-8000-000000000301', requestId = '00000000-0000-4000-8000-000000000401'
const credential = 'A'.repeat(43)
const initial = { appointmentRevision: 0, requestId: null, requestRevision: null, state: null, expiresAt: null, serverNow: '2026-12-19T12:00:00Z', submissionId: null }
const created = { appointmentRevision: 0, requestId, requestRevision: 1, state: 'pending', expiresAt: '2026-12-19T12:30:00Z', created: true, credential }
beforeEach(() => { api.forms.mockResolvedValue({ ok: true, data: [{ id: formId, version: 'fixture' }] }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks() })

it('prepara un QR ligado a la cita con credencial solo en el fragmento', async () => {
  let current: Record<string, unknown> = initial
  const fetchMock = vi.fn(async (url: string, options: { body: string }) => {
    void options
    if (url.endsWith('/wait')) return { ok: true, json: async () => current }
    current = { ...initial, ...created, serverNow: initial.serverNow, submissionId: null }
    return { ok: true, json: async () => created }
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<IntakePreparation appointmentId={appointmentId} />)
  const button = await screen.findByRole('button', { name: 'Preparar evaluación' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  expect((await screen.findByTestId('fixture-qr')).textContent).toBe(`${window.location.origin}/formulario-paciente#token=${credential}`)
  const command = JSON.parse(fetchMock.mock.calls.find(([url]) => url.endsWith('/manage'))![1].body)
  expect(command).toMatchObject({ action: 'prepare', appointmentId, formVersionId: formId, expectedRevision: 0 })
  expect(screen.getByText('Esperando respuestas.')).toBeTruthy()
})

it('reintenta una preparación incierta con la misma clave y no reconstruye la credencial', async () => {
  const commands: string[] = []
  let managed = 0
  const fetchMock = vi.fn(async (url: string, options: { body: string }) => {
    if (url.endsWith('/wait')) return { ok: true, json: async () => managed > 1 ? { ...initial, ...created, credential: undefined, created: undefined } : initial }
    commands.push(options.body); managed++
    if (managed === 1) throw new Error('offline')
    return { ok: true, json: async () => ({ ...created, created: false, credential: undefined }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<IntakePreparation appointmentId={appointmentId} />)
  const button = await screen.findByRole('button', { name: 'Preparar evaluación' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar la misma operación' }))
  await screen.findByText(/el código ya no está disponible/)
  expect(commands).toHaveLength(2)
  expect(commands[1]).toBe(commands[0])
  expect(screen.queryByTestId('fixture-qr')).toBeNull()
})

it('solicita una corrección con motivo y conserva el comando ante respuesta perdida', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000501', commands: string[] = []
  const consumed = { ...initial, requestId, requestRevision: 1, state: 'consumed', submissionId }
  let attempts = 0
  const fetchMock = vi.fn(async (url: string, options: { body: string }) => {
    if (url.endsWith('/wait')) return { ok: true, json: async () => attempts > 1 ? { ...initial, ...created, credential: undefined, created: undefined } : consumed }
    commands.push(options.body); attempts++
    if (attempts === 1) throw new Error('respuesta perdida')
    return { ok: true, json: async () => ({ ...created, created: false, credential: undefined }) }
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('fetch', fetchMock); render(<IntakePreparation appointmentId={appointmentId} />)
  const reason = await screen.findByLabelText('Motivo de nueva declaración')
  const button = screen.getByRole('button', { name: 'Solicitar nueva declaración' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(reason, { target: { value: 'Corrección ficticia' } })
  fireEvent.click(button); expect(commands).toHaveLength(0)
  fireEvent.click(button)
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar la misma operación' }))
  await screen.findByText(/el código ya no está disponible/)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(commands).toHaveLength(2); expect(commands[1]).toBe(commands[0])
  expect(JSON.parse(commands[0])).toMatchObject({ action: 'prepare', requestId: null, supersedesSubmissionId: submissionId, reason: 'Corrección ficticia', formVersionId: formId })
})
