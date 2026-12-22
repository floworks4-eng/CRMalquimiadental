import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks=vi.hoisted(()=>({ access:vi.fn(), rpc:vi.fn(), storage:vi.fn() }))
vi.mock('@/server/journal',()=>({ journalAccess:mocks.access,journalFailure:()=>new Response(null,{status:500}) }))
vi.mock('@/server/supabase/admin',()=>({ createAdminClient:()=>({ storage:{from:mocks.storage} }) }))
beforeEach(()=>{
  vi.clearAllMocks()
  mocks.access.mockResolvedValue({db:{rpc:mocks.rpc,storage:{from:mocks.storage}},session:{userId:'fixture'},clinicId:'fixture'})
})
it('rechaza antes de leer o subir archivos si el circuito protegido está activo o no se puede consultar',async()=>{
  for(const result of [{data:false,error:null},{data:null,error:{message:'fixture'}}]) {
    mocks.rpc.mockResolvedValueOnce(result)
    const request=new Request('http://localhost/api/patients/fixture/journal/files',{method:'POST',body:'fixture'})
    const read=vi.spyOn(request,'formData')
    const response=await POST(request,{params:Promise.resolve({id:'fixture'})})
    expect(response.status).toBe(409);expect(read).not.toHaveBeenCalled();expect(mocks.storage).not.toHaveBeenCalled()
  }
})
it('conserva la validación anterior de archivos cuando la compuerta está apagada',async()=>{
  mocks.rpc.mockResolvedValue({data:true,error:null})
  const request=new Request('http://localhost/api/patients/fixture/journal/files',{method:'POST',body:new FormData()})
  const response=await POST(request,{params:Promise.resolve({id:'fixture'})})
  expect(response.status).toBe(400);expect(mocks.storage).not.toHaveBeenCalled()
})


it.each([
  [{code:'P0001',message:'CLINICAL_EDITOR_REQUIRED'},true],
  [{code:'',message:'network error'},false],
])('only removes an uploaded object after a confirmed gate rollback',async(error,shouldRemove)=>{
  const remove=vi.fn().mockResolvedValue({error:null})
  const upload=vi.fn().mockResolvedValue({error:null})
  mocks.storage.mockReturnValue({upload,remove})
  mocks.rpc.mockResolvedValue({data:true,error:null})
  const query={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),maybeSingle:vi.fn().mockResolvedValue({data:{id:'fixture'}})}
  const inserted={insert:vi.fn().mockReturnThis(),select:vi.fn().mockReturnThis(),single:vi.fn().mockResolvedValue({data:null,error})}
  mocks.access.mockResolvedValue({db:{rpc:mocks.rpc,storage:{from:mocks.storage},from:(name:string)=>name==='clinical_sessions'?query:inserted},session:{userId:'fixture'},clinicId:'fixture'})
  const body=new FormData()
  body.set('file',new File([new Uint8Array([137,80,78,71,13,10,26,10])],'fixture.png',{type:'image/png'}))
  body.set('sessionId','00000000-0000-4000-8000-000000000001');body.set('category','image')
  const response=await POST(new Request('http://localhost/fixture',{method:'POST',body}),{params:Promise.resolve({id:'fixture'})})
  expect(response.status).toBe(500);expect(upload).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledTimes(shouldRemove?1:0)
})
