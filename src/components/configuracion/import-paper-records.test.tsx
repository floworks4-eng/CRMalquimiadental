// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ImportPaperRecords } from './import-paper-records'

const actions = vi.hoisted(() => ({ create: vi.fn(), search: vi.fn() }))
vi.mock('@/server/actions/patients', () => ({ createPaperPatient: actions.create, searchPatientPicker: actions.search }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })
beforeEach(() => actions.create.mockResolvedValue({ ok: true, data: { id: '11111111-1111-4111-8111-111111111111' } }))

async function prepare() {
  render(<ImportPaperRecords />)
  fireEvent.click(screen.getByRole('button', { name: 'Nuevo paciente desde papel' }))
  fireEvent.change(screen.getByLabelText('Nombre y apellido del paciente'), { target: { value: 'Paciente Ficticio' } })
  fireEvent.change(screen.getByLabelText('Seleccionar fotos o PDF'), { target: { files: [new File(['%PDF-fixture'], 'fixture.pdf', { type: 'application/pdf' })] } })
  fireEvent.click(screen.getByRole('button', { name: /Guardar 1 ficha/ }))
}

it('bloquea el reenvío cuando se pierde la respuesta y ofrece revisar el historial', async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error('offline')); vi.stubGlobal('fetch', fetchMock)
  await prepare()
  await screen.findByText(/No se pudo confirmar la operación/)
  expect(screen.getByRole('button', { name: /Guardar 1 ficha/ }).matches(':disabled')).toBe(true)
  expect(screen.getByRole('link', { name: 'Revisar historial del paciente' }).getAttribute('href')).toContain('/pacientes/')
  fireEvent.click(screen.getByRole('button', { name: /Guardar 1 ficha/ }))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const leaving = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(leaving)
  expect(leaving.defaultPrevented).toBe(true)
})

it('permite corregir un rechazo previo al registro y confirma solo un recibo válido', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'Archivo inválido' }) })
    .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ file: { id: '22222222-2222-4222-8222-222222222222' } }) })
  vi.stubGlobal('fetch', fetchMock); await prepare()
  await screen.findByText('Archivo inválido')
  expect(screen.getByRole('button', { name: /Guardar 1 ficha/ }).matches(':disabled')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: /Guardar 1 ficha/ }))
  await screen.findByText(/Fichas guardadas para/)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('no anuncia éxito si llega una respuesta 201 sin recibo válido', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({}) }))
  await prepare(); await screen.findByText(/No se pudo confirmar la operación/)
  expect(screen.queryByText(/Fichas guardadas para/)).toBeNull()
})

it('trata un timeout HTTP como resultado incierto', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 408, json: async () => ({}) }))
  await prepare(); await screen.findByText(/No se pudo confirmar la operación/)
  expect(screen.getByRole('button', { name: /Guardar 1 ficha/ }).matches(':disabled')).toBe(true)
})
