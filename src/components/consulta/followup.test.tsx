// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Followup } from './followup'

const { action } = vi.hoisted(() => ({ action: vi.fn() }))
vi.mock('@/server/actions/followup', () => ({ followup: action }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
it('conserva la operación y su clave tras una respuesta perdida', async () => {
  action.mockResolvedValueOnce({ ok: true, data: [] }).mockRejectedValueOnce(new Error('desconexión'))
    .mockResolvedValueOnce({ ok: true, data: { proposalId: '00000000-0000-4000-8000-000000000001' } }).mockResolvedValueOnce({ ok: true, data: [] })
  const pending = vi.fn()
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[]} canCreate onPendingChange={pending} />)
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1))
  fireEvent.change(screen.getByLabelText('Recomendación'), { target: { value: 'Seguimiento ficticio' } })
  expect(pending).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByRole('button', { name: 'Guardar propuesta' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar la misma operación' }))
  await waitFor(() => expect(action).toHaveBeenCalledTimes(4))
  expect(action.mock.calls[1][0]).toEqual(action.mock.calls[2][0])
  expect((screen.getByLabelText('Recomendación') as HTMLTextAreaElement).value).toBe('')
  expect(pending).toHaveBeenLastCalledWith(false)
})

it('permite corregir un horario rechazado sin fingir que se reservó', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  action.mockResolvedValueOnce({ ok: true, data: [{ proposalId: id, recommendation: 'Ficticia', treatmentId: null, treatmentName: null, quotedPriceCents: null, quotedDuration: null, appointmentId: null, appointmentStatus: null, startsAt: null, quoteVersion: 1, previousProposalId: null, hasNewer: false }] })
    .mockResolvedValueOnce({ ok: false, error: { code: 'SLOT_TAKEN', message: 'Ese horario acaba de ocuparse.' } })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[]} canCreate />)
  fireEvent.change(await screen.findByLabelText('Fecha y hora en La Paz'), { target: { value: '2026-12-28T10:00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cita' }))
  expect(await screen.findByText('Ese horario acaba de ocuparse.')).toBeTruthy()
  expect((screen.getByLabelText('Fecha y hora en La Paz') as HTMLInputElement).disabled).toBe(false)
  expect(screen.queryByText(/Cita registrada/)).toBeNull()
  vi.restoreAllMocks()
})

it('muestra una cita cancelada sin ofrecer una nueva reserva de la misma propuesta', async () => {
  const id='00000000-0000-4000-8000-000000000001'
  action.mockResolvedValueOnce({ok:true,data:[{proposalId:id,recommendation:'Ficticia',treatmentId:null,treatmentName:null,quotedPriceCents:null,quotedDuration:null,
    appointmentId:'00000000-0000-4000-8000-000000000005',appointmentStatus:'cancelled',startsAt:'2026-12-28T14:00:00Z',quoteVersion:1,previousProposalId:null,hasNewer:false}]})
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[]} canCreate />)
  expect(await screen.findByText(/Cita registrada:.*Cancelada/)).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Confirmar cita'})).toBeNull()
})

it('crea una versión nueva y conserva visible la cotización anterior', async () => {
  const id='00000000-0000-4000-8000-000000000001', next='00000000-0000-4000-8000-000000000005', treatment='00000000-0000-4000-8000-000000000006'
  const original={proposalId:id,recommendation:'Propuesta ficticia',treatmentId:treatment,treatmentName:'Tratamiento ficticio',quotedPriceCents:10000,quotedDuration:30,
    appointmentId:null,appointmentStatus:null,startsAt:null,quoteVersion:1,previousProposalId:null,hasNewer:false}
  const revised={...original,proposalId:next,quotedPriceCents:12000,quoteVersion:2,previousProposalId:id}
  action.mockResolvedValueOnce({ok:true,data:[original]}).mockResolvedValueOnce({ok:true,data:{proposalId:next}})
    .mockResolvedValueOnce({ok:true,data:[{...original,hasNewer:true},revised]})
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004"
    treatments={[{id:treatment,name:'Tratamiento ficticio',priceCents:12000,requiresTooth:false,category:null}]} canCreate />)
  fireEvent.click(await screen.findByRole('button',{name:'Crear nueva versión'}))
  fireEvent.click(screen.getByRole('button',{name:'Guardar nueva versión'}))
  await screen.findByText(/Cotización versión 2/)
  expect(screen.getByText(/Cotización versión 1/)).toBeTruthy()
  expect(screen.getByText(/Hay una versión posterior/)).toBeTruthy()
  expect(action.mock.calls[1][0]).toMatchObject({operation:'revise',previousId:id,treatmentId:treatment})
})


it('conserva la clave si una respuesta exitosa no contiene un recibo valido', async () => {
  action.mockResolvedValueOnce({ok:true,data:[]}).mockResolvedValueOnce({ok:true,data:{}})
    .mockResolvedValueOnce({ok:true,data:{proposalId:'00000000-0000-4000-8000-000000000001'}}).mockResolvedValueOnce({ok:true,data:[]})
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[]} canCreate />)
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1))
  fireEvent.change(screen.getByLabelText('Recomendación'), {target:{value:'Ficticia'}})
  fireEvent.click(screen.getByRole('button',{name:'Guardar propuesta'}))
  expect((screen.getByLabelText('Recomendación') as HTMLTextAreaElement).value).toBe('Ficticia')
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar la misma operación'}))
  await waitFor(() => expect(action).toHaveBeenCalledTimes(4))
  expect(action.mock.calls[1][0]).toEqual(action.mock.calls[2][0])
})

it('considera pendiente una seleccion de tratamiento aun sin texto', async () => {
  action.mockResolvedValue({ok:true,data:[]})
  const pending=vi.fn(), treatment='00000000-0000-4000-8000-000000000006'
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[{id:treatment,name:'Ficticio',priceCents:1000,requiresTooth:false,category:null}]} canCreate onPendingChange={pending} />)
  fireEvent.change(screen.getByLabelText('Tratamiento para cotizar (opcional)'),{target:{value:treatment}})
  await waitFor(()=>expect(pending).toHaveBeenLastCalledWith(true))
})


it('conserva la reserva incierta ante recibo de cita invalido y reintenta con la misma clave', async () => {
  const id='00000000-0000-4000-8000-000000000001'
  const item={proposalId:id,recommendation:'Ficticia',treatmentId:null,treatmentName:null,quotedPriceCents:null,quotedDuration:null,appointmentId:null,appointmentStatus:null,startsAt:null,quoteVersion:1,previousProposalId:null,hasNewer:false}
  action.mockResolvedValueOnce({ok:true,data:[item]}).mockResolvedValueOnce({ok:true,data:{appointmentId:'invalid'}})
    .mockResolvedValueOnce({ok:true,data:{appointmentId:'00000000-0000-4000-8000-000000000005'}}).mockResolvedValueOnce({ok:true,data:[]})
  vi.spyOn(window,'confirm').mockReturnValue(true)
  render(<Followup encounterId="00000000-0000-4000-8000-000000000002" dentistId="00000000-0000-4000-8000-000000000003" cabinetId="00000000-0000-4000-8000-000000000004" treatments={[]} canCreate />)
  fireEvent.change(await screen.findByLabelText('Fecha y hora en La Paz'),{target:{value:'2026-12-28T10:00'}})
  fireEvent.click(screen.getByRole('button',{name:'Confirmar cita'}))
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar la misma operaci\u00f3n'}))
  await waitFor(()=>expect(action).toHaveBeenCalledTimes(4))
  expect(action.mock.calls[1][0]).toEqual(action.mock.calls[2][0])
  vi.restoreAllMocks()
})
