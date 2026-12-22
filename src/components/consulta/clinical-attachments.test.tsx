// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest'
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import { ClinicalAttachments } from './clinical-attachments'
const { action }=vi.hoisted(()=>({action:vi.fn()}))
vi.mock('@/server/actions/clinical-editor',()=>({clinicalEditor:action}))
afterEach(()=>{cleanup();vi.resetAllMocks();vi.unstubAllGlobals()})
const patientId='00000000-0000-4000-8000-000000000001',sessionId='00000000-0000-4000-8000-000000000002',guardId='00000000-0000-4000-8000-000000000003',uploadId='00000000-0000-4000-8000-000000000004',fileId='00000000-0000-4000-8000-000000000005',key='00000000-0000-4000-8000-000000000006'
const item={uploadId,guardId,generation:1,actorId:patientId,key,status:'pending',name:'fixture.pdf',mime:'application/pdf',size:12,category:'document',visible:true,reason:null,canRetry:false,fileId:null}
const props={patientId,sessionId,guard:{guardId,generation:1},editing:true,interventionReason:'',onPendingChange:vi.fn()}
it('mantiene el mismo archivo y clave hasta recibir confirmacion',async()=>{
  action.mockResolvedValue({ok:true,data:[]})
  const fetchMock=vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ok:true,json:async()=>({uploadId,fileId,status:'committed'})})
  vi.stubGlobal('fetch',fetchMock);render(<ClinicalAttachments {...props} />)
  const picker=await screen.findByLabelText('Archivo para adjuntar')
  await waitFor(()=>expect((picker as HTMLInputElement).disabled).toBe(false))
  fireEvent.change(picker,{target:{files:[new File(['%PDF-fixture'],'fixture.pdf',{type:'application/pdf'})]}})
  expect(props.onPendingChange).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByRole('button',{name:'Guardar adjunto'}))
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar la misma operacion'}))
  await screen.findByText('Adjunto guardado y confirmado.')
  const first=fetchMock.mock.calls[0][1].body as FormData,second=fetchMock.mock.calls[1][1].body as FormData
  expect(second.get('key')).toBe(first.get('key'));expect(second.get('file')).toBe(first.get('file'))
  await waitFor(()=>expect(props.onPendingChange).toHaveBeenLastCalledWith(false))
})
it('recupera una carga ajena solo mediante abandono explicito y reintento identico',async()=>{
  action.mockResolvedValueOnce({ok:true,data:[item]}).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ok:true,data:{uploadId,status:'abandoned'}}).mockResolvedValueOnce({ok:true,data:[]})
  render(<ClinicalAttachments {...props} guard={null} editing={false} />)
  await screen.findByText(/Carga pendiente/)
  expect(screen.queryByLabelText(/Seleccionar el mismo archivo/)).toBeNull()
  expect((screen.getByRole('button',{name:'Abandonar adjunto'}) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Motivo de abandono del adjunto'),{target:{value:'Motivo ficticio'}})
  fireEvent.click(screen.getByRole('checkbox',{name:/Entiendo que se abandonara/}))
  fireEvent.click(screen.getByRole('button',{name:'Abandonar adjunto'}))
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar la misma operacion'}))
  await screen.findByText(/Carga abandonada/)
  expect(action.mock.calls[1][0]).toEqual(action.mock.calls[2][0])
  await waitFor(()=>expect(props.onPendingChange).toHaveBeenLastCalledWith(false))
})
it('mantiene el cierre bloqueado cuando no se puede consultar el estado',async()=>{
  action.mockRejectedValue(new Error('offline'));render(<ClinicalAttachments {...props} />)
  await screen.findByText(/No se pudo comprobar el estado/)
  expect(props.onPendingChange).toHaveBeenLastCalledWith(true)
})


it('conserva audio privado por defecto al seleccionar un archivo',async()=>{
  action.mockResolvedValue({ok:true,data:[]});render(<ClinicalAttachments {...props} />)
  const picker=await screen.findByLabelText('Archivo para adjuntar')
  await waitFor(()=>expect((picker as HTMLInputElement).disabled).toBe(false))
  fireEvent.change(picker,{target:{files:[new File(['audio'],'fixture.ogg',{type:'audio/ogg'})]}})
  expect((screen.getByRole('checkbox',{name:'Visible en la historia publicada'}) as HTMLInputElement).checked).toBe(false)
  expect((screen.getByLabelText('Categoria') as HTMLSelectElement).value).toBe('audio')
})


it('permite abandonar expresamente una subida incierta tras consultar su reserva',async()=>{
  action.mockResolvedValueOnce({ok:true,data:[]}).mockResolvedValueOnce({ok:true,data:[{...item,canRetry:true}]})
    .mockResolvedValueOnce({ok:true,data:{uploadId,status:'abandoned'}}).mockResolvedValueOnce({ok:true,data:[]})
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('offline')));render(<ClinicalAttachments {...props} />)
  const picker=await screen.findByLabelText('Archivo para adjuntar');await waitFor(()=>expect((picker as HTMLInputElement).disabled).toBe(false))
  fireEvent.change(picker,{target:{files:[new File(['%PDF-fixture'],'fixture.pdf',{type:'application/pdf'})]}})
  fireEvent.click(screen.getByRole('button',{name:'Guardar adjunto'}));await screen.findByRole('button',{name:'Reintentar la misma operacion'})
  fireEvent.click(screen.getByRole('button',{name:'Actualizar adjuntos'}));await screen.findByText(/Carga pendiente/)
  fireEvent.change(screen.getByLabelText('Motivo de abandono del adjunto'),{target:{value:'Motivo ficticio'}})
  fireEvent.click(screen.getByRole('checkbox',{name:/Entiendo que se abandonara/}))
  fireEvent.click(screen.getByRole('button',{name:'Abandonar adjunto'}))
  await screen.findByText(/Carga abandonada/);expect(screen.queryByRole('button',{name:'Reintentar la misma operacion'})).toBeNull()
  await waitFor(()=>expect(props.onPendingChange).toHaveBeenLastCalledWith(false))
})
