// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QuoteReconciliation } from './quote-reconciliation'

const { action,refresh }=vi.hoisted(()=>({action:vi.fn(),refresh:vi.fn()}))
vi.mock('@/server/actions/followup',()=>({followup:action}))
vi.mock('next/navigation',()=>({useRouter:()=>({refresh})}))
afterEach(()=>{cleanup();vi.restoreAllMocks();action.mockReset();refresh.mockReset()})
const encounter='00000000-0000-4000-8000-000000000001', item='00000000-0000-4000-8000-000000000002'
const quote={treatmentId:'00000000-0000-4000-8000-000000000003',treatmentName:'Tratamiento ficticio',quotedPriceCents:10000,quoteVersion:2,applied:true,planItemId:null}
const candidates=[{id:item,treatmentId:quote.treatmentId,treatmentName:quote.treatmentName,tooth:null,surfaces:[],status:'in_progress' as const,priceCents:15000,encounterId:encounter,completedEncounterId:null,createdAt:'2026-12-20T12:00:00Z'}]

it('exige selección, motivo y confirmación; repite exactamente la conciliación si se pierde la respuesta',async()=>{
  action.mockRejectedValueOnce(new Error('desconexión')).mockResolvedValueOnce({ok:true,data:{reconciliationId:'00000000-0000-4000-8000-000000000004',planItemId:item,quotedPriceCents:10000,quoteVersion:2}})
  vi.spyOn(window,'confirm').mockReturnValue(true)
  render(<QuoteReconciliation encounterId={encounter} quote={quote} candidates={candidates} />)
  const button=screen.getByRole('button',{name:'Aplicar cotización confirmada'}) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Tratamiento del plan'),{target:{value:item}})
  fireEvent.change(screen.getByLabelText('Motivo de conciliación'),{target:{value:'Restaurar cotización ficticia'}})
  expect(button.disabled).toBe(false)
  fireEvent.click(button)
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar la misma conciliación'}))
  await screen.findByText(/Cotización aplicada/)
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce())
  expect(action.mock.calls[0][0]).toEqual(action.mock.calls[1][0])
  expect(action.mock.calls[0][0]).toMatchObject({operation:'reconcile',itemId:item,expectedPriceCents:15000,expectedVersion:2})
})

it('no anuncia éxito si la conciliación se rechaza por cambios concurrentes',async()=>{
  action.mockResolvedValueOnce({ok:false,error:{code:'CONFLICT',message:'El plan cambió.'}})
  vi.spyOn(window,'confirm').mockReturnValue(true)
  render(<QuoteReconciliation encounterId={encounter} quote={quote} candidates={candidates} />)
  fireEvent.change(screen.getByLabelText('Tratamiento del plan'),{target:{value:item}})
  fireEvent.change(screen.getByLabelText('Motivo de conciliación'),{target:{value:'Motivo ficticio'}})
  fireEvent.click(screen.getByRole('button',{name:'Aplicar cotización confirmada'}))
  expect(await screen.findByText('El plan cambió.')).toBeTruthy()
  expect(screen.queryByText(/Cotización aplicada/)).toBeNull()
  expect(screen.getByRole('button',{name:'Actualizar plan'})).toBeTruthy()
})

it('exige retirar el tratamiento cotizado anterior antes de asignarlo a otro',()=>{
  render(<QuoteReconciliation encounterId={encounter} quote={{...quote,planItemId:'00000000-0000-4000-8000-000000000009'}} candidates={candidates} />)
  expect(screen.getByText(/Retíralo antes de asignar/)).toBeTruthy()
  expect((screen.getByLabelText('Tratamiento del plan') as HTMLSelectElement).disabled).toBe(true)
})
