import { beforeEach,expect,it,vi } from 'vitest'
import { POST } from './route'
const m=vi.hoisted(()=>({ access:vi.fn(),reserve:vi.fn(),upload:vi.fn(),download:vi.fn(),finalize:vi.fn() }))
vi.mock('@/server/journal',()=>({journalAccess:m.access}))
vi.mock('@/server/supabase/admin',()=>({createAdminClient:()=>({storage:{from:()=>({download:m.download})},rpc:m.finalize})}))
const clinic='00000000-0000-4000-8000-000000000001',patient='00000000-0000-4000-8000-000000000002',session='00000000-0000-4000-8000-000000000003',guard='00000000-0000-4000-8000-000000000004',key='00000000-0000-4000-8000-000000000005',uploadId='00000000-0000-4000-8000-000000000006',fileId='00000000-0000-4000-8000-000000000007'
const path=`${clinic}/${patient}/${uploadId}.pdf`,bytes=Buffer.from('%PDF-fixture')
function req(origin='http://localhost',content=bytes) {
  const form=new FormData()
  form.set('file',new File([content],'fixture.pdf',{type:'application/pdf'}));form.set('sessionId',session);form.set('guardId',guard)
  form.set('generation','1');form.set('key',key);form.set('category','document');form.set('patientVisible','true')
  return new Request('http://localhost/fixture',{method:'POST',headers:{origin},body:form})
}
const call=(request=req())=>POST(request,{params:Promise.resolve({id:patient})})
beforeEach(()=>{
  vi.clearAllMocks()
  m.access.mockResolvedValue({db:{rpc:m.reserve,storage:{from:()=>({upload:m.upload})}},session:{userId:guard},clinicId:clinic})
  m.reserve.mockResolvedValue({data:{uploadId,status:'pending',path},error:null})
  m.upload.mockResolvedValue({error:null});m.download.mockResolvedValue({data:new Blob([bytes]),error:null})
  m.finalize.mockResolvedValue({data:{uploadId,fileId,status:'committed'},error:null})
})
it('verifica bytes y recupera el mismo recibo tras respuesta perdida',async()=>{
  m.finalize.mockResolvedValueOnce({data:null,error:{message:'connection lost'}})
  expect((await call()).status).toBe(503)
  m.reserve.mockResolvedValueOnce({data:{uploadId,status:'committed',path},error:null})
  const response=await call();expect(response.status).toBe(200)
  expect(await response.json()).toEqual({uploadId,fileId,status:'committed'})
  expect(m.upload).toHaveBeenCalledTimes(1);expect(m.download).toHaveBeenCalledTimes(2)
  expect(m.reserve.mock.calls[0][1]).toEqual(m.reserve.mock.calls[1][1])
})
it('no finaliza si el objeto almacenado difiere o no esta disponible',async()=>{
  m.download.mockResolvedValueOnce({data:new Blob([Buffer.from('%PDF-fixturE')]),error:null})
  expect((await call()).status).toBe(409)
  m.download.mockResolvedValueOnce({data:null,error:{message:'offline'}})
  expect((await call()).status).toBe(503)
  expect(m.finalize).not.toHaveBeenCalled()
})
it('rechaza firma invalida y origen externo antes de reservar',async()=>{
  expect((await call(req('http://evil.example'))).status).toBe(403)
  expect((await call(req('http://localhost',Buffer.from('fake')))).status).toBe(400)
  expect(m.reserve).not.toHaveBeenCalled()
})
it('rechaza rutas inesperadas antes de usar el servicio privilegiado',async()=>{
  m.reserve.mockResolvedValueOnce({data:{uploadId,status:'pending',path:'other/path'},error:null})
  expect((await call()).status).toBe(409)
  expect(m.download).not.toHaveBeenCalled();expect(m.finalize).not.toHaveBeenCalled()
})


it('recupera un objeto existente tras una respuesta incierta de Storage',async()=>{
  m.upload.mockResolvedValueOnce({error:{message:'already exists'}})
  const response=await call()
  expect(response.status).toBe(200);expect(m.finalize).toHaveBeenCalledOnce()
})

it('rechaza solicitudes sobredimensionadas antes de reservar',async()=>{
  const request=req();const headers=new Headers(request.headers);headers.set('content-length',String(4*1024*1024))
  const oversized=new Request(request.url,{method:'POST',headers,body:await request.arrayBuffer()})
  expect((await call(oversized)).status).toBe(400);expect(m.reserve).not.toHaveBeenCalled()
})
