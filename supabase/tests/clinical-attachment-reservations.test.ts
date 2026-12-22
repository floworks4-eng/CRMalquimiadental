import { afterEach,beforeEach,expect,it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as,createDb,ID,rows,type Db } from './harness'
let db:Db, session:string, guard:string, generation:number
const patient='00000000-0000-4000-8000-000000000101',appointment='00000000-0000-4000-8000-000000000201', dentist={uid:ID.dentistA}
beforeEach(async()=>{
  db=await createDb()
  const e=(await rows(db,dentist,"select public.start_care($1)->>'encounterId' id",[appointment]))[0].id
  session=(await db.query<{id:string}>('select id from public.clinical_sessions where encounter_id=$1',[e])).rows[0].id
  await db.exec('update clinical_private.runtime set enabled=true')
  const c=(await rows(db,dentist,'select public.clinical_observation_context($1,$2) value',[session,patient]))[0].value as {sessionRevision:number;legacyRevision:number}
  const g=(await rows(db,dentist,'select public.clinical_editor_open($1,$2,$3,$4,$5,$6,null) value',[session,patient,randomUUID(),randomUUID(),c.sessionRevision,c.legacyRevision]))[0].value as {guardId:string;generation:number}
  guard=g.guardId;generation=g.generation
})
afterEach(async()=>{await db.close()})
it('reserves idempotently and blocks editor resolution until explicit abandonment',async()=>{
  const key=randomUUID(), hash='a'.repeat(64)
  const reserve=(name='fixture.pdf',actor:{uid:string}=dentist)=>rows(db,actor,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',
    [session,patient,guard,generation,key,name,'application/pdf',12,hash,'document',true])
  const a=(await reserve())[0].value as {uploadId:string;status:string;path:string}
  expect((await reserve())[0].value).toEqual(a)
  expect(a).toMatchObject({status:'pending',path:`${ID.clinic}/${patient}/${a.uploadId}.pdf`})
  await expect(reserve('other.pdf')).rejects.toThrow('ATTACHMENT_KEY_CONFLICT')
  await expect(reserve('fixture.pdf',{uid:ID.reception})).rejects.toThrow('OBS_FORBIDDEN')
  const resolve=()=>rows(db,dentist,'select public.clinical_editor_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [session,patient,guard,generation,'abandon',null,randomUUID(),'Fictional editor abandonment',true])
  await expect(resolve()).rejects.toThrow('ATTACHMENT_PENDING')
  await expect(rows(db,dentist,'select public.clinical_attachment_abandon($1,$2,$3,$4,$5)',[session,patient,a.uploadId,'Fictional reason',false])).rejects.toThrow('ATTACHMENT_REASON_REQUIRED')
  const abandon=()=>rows(db,dentist,'select public.clinical_attachment_abandon($1,$2,$3,$4,$5) value',[session,patient,a.uploadId,'Fictional reason',true])
  expect((await abandon())[0].value).toEqual({uploadId:a.uploadId,status:'abandoned'})
  expect((await abandon())[0].value).toEqual({uploadId:a.uploadId,status:'abandoned'})
  await resolve()
  expect((await reserve())[0].value).toMatchObject({status:'abandoned'})
})
it('rejects foreign editors and malformed file descriptions',async()=>{
  const call=(actor:{uid:string},mime:string,category:string)=>rows(db,actor,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [session,patient,guard,generation,randomUUID(),'fixture.pdf',mime,12,'a'.repeat(64),category,true,'Fictional admin reason'])
  await expect(call({uid:ID.dentistB},'application/pdf','document')).rejects.toThrow('OBS_FORBIDDEN')
  await expect(call({uid:ID.admin},'application/pdf','document')).rejects.toThrow('ATTACHMENT_FORBIDDEN')
  await expect(call(dentist,'application/pdf','audio')).rejects.toThrow('ATTACHMENT_INVALID')
})


it('permite recuperacion administrativa con motivo y protege contra escritura tardia',async()=>{
  const key=randomUUID()
  const args=[session,patient,guard,generation,key,'fixture.pdf','application/pdf',12,'b'.repeat(64),'document',true]
  const upload=(await rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',args))[0].value as {uploadId:string}
  await expect(rows(db,{uid:ID.dentistB},'select public.clinical_attachment_abandon($1,$2,$3,$4,$5)',[session,patient,upload.uploadId,'Fictional reason',true])).rejects.toThrow('OBS_FORBIDDEN')
  expect((await rows(db,{uid:ID.admin},'select public.clinical_attachment_abandon($1,$2,$3,$4,$5) value',[session,patient,upload.uploadId,'Fictional admin recovery',true]))[0].value).toEqual({uploadId:upload.uploadId,status:'abandoned'})
  await rows(db,dentist,'select public.clinical_editor_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[session,patient,guard,generation,'abandon',null,randomUUID(),'Fictional editor reason',true])
  await expect(rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null)',[...args.slice(0,4),randomUUID(),...args.slice(5)])).rejects.toThrow('ATTACHMENT_EDITOR_INVALIDATED')
})


it('finaliza una sola vez mediante servicio y deniega acceso o escritura tardia',async()=>{
  const key=randomUUID(),args=[session,patient,guard,generation,key,'fixture.pdf','application/pdf',12,'c'.repeat(64),'document',true]
  const upload=(await rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',args))[0].value as {uploadId:string;path:string}
  const sql='select public.clinical_attachment_finalize_verified($1,$2,$3,$4,$5) value'
  const finalize=(actor:string=ID.dentistA)=>as(db,'service',tx=>tx.query<{value:{uploadId:string;fileId:string;status:string}}>(sql,[session,patient,upload.uploadId,actor,null]))
  await expect(rows(db,dentist,sql,[session,patient,upload.uploadId,ID.dentistA,null])).rejects.toThrow(/permission denied/)
  await expect(finalize(ID.dentistB)).rejects.toThrow('OBS_FORBIDDEN')
  await expect(finalize()).rejects.toThrow('ATTACHMENT_OBJECT_MISSING')
  await db.query("insert into storage.objects(bucket_id,name) values('clinical',$1)",[upload.path])
  const result=(await finalize()).rows[0].value
  expect(result).toMatchObject({uploadId:upload.uploadId,status:'committed'})
  expect((await finalize()).rows[0].value).toEqual(result)
  expect((await db.query('select storage_path,session_id,uploaded_by from public.patient_files where id=$1',[result.fileId])).rows).toEqual([{storage_path:upload.path,session_id:session,uploaded_by:ID.dentistA}])
  expect((await db.query('select count(*)::int n from public.patient_files where protected_upload_id=$1',[upload.uploadId])).rows[0]).toEqual({n:1})
  await expect(rows(db,dentist,'select public.clinical_attachment_abandon($1,$2,$3,$4,$5)',[session,patient,upload.uploadId,'Fixture reason',true])).rejects.toThrow('ATTACHMENT_EDITOR_INVALIDATED')
  await rows(db,dentist,'select public.clinical_editor_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[session,patient,guard,generation,'abandon',null,randomUUID(),'Fixture editor resolution',true])
  await db.query("update public.clinical_sessions set status='closed' where id=$1",[session])
  const replay=(await rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',args))[0].value
  expect(replay).toEqual({uploadId:upload.uploadId,path:upload.path,status:'committed'})
  expect((await finalize()).rows[0].value).toEqual(result)
  await expect(rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null)',[...args.slice(0,4),randomUUID(),...args.slice(5)])).rejects.toThrow('OBS_SESSION_CLOSED')
})

it('no finaliza un adjunto abandonado aunque el objeto aparezca tarde',async()=>{
  const upload=(await rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',[session,patient,guard,generation,randomUUID(),'fixture.pdf','application/pdf',12,'d'.repeat(64),'document',true]))[0].value as {uploadId:string;path:string}
  await rows(db,dentist,'select public.clinical_attachment_abandon($1,$2,$3,$4,$5)',[session,patient,upload.uploadId,'Fixture reason',true])
  await db.query("insert into storage.objects(bucket_id,name) values('clinical',$1)",[upload.path])
  await expect(as(db,'service',tx=>tx.query('select public.clinical_attachment_finalize_verified($1,$2,$3,$4,null)',[session,patient,upload.uploadId,ID.dentistA]))).rejects.toThrow('ATTACHMENT_EDITOR_INVALIDATED')
  expect((await db.query('select count(*)::int n from public.patient_files where protected_upload_id=$1',[upload.uploadId])).rows[0]).toEqual({n:0})
})


it('permite al odontologo asignado recuperar una carga iniciada por administracion',async()=>{
  const admin={uid:ID.admin}, reason='Fictional intervention'
  const c=(await rows(db,admin,'select public.clinical_observation_context($1,$2) value',[session,patient]))[0].value as {sessionRevision:number;legacyRevision:number}
  const g=(await rows(db,admin,'select public.clinical_editor_open($1,$2,$3,$4,$5,$6,$7) value',[session,patient,randomUUID(),randomUUID(),c.sessionRevision,c.legacyRevision,reason]))[0].value as {guardId:string;generation:number}
  const key=randomUUID()
  const upload=(await rows(db,admin,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) value',[session,patient,g.guardId,g.generation,key,'fixture.pdf','application/pdf',12,'e'.repeat(64),'document',true,reason]))[0].value as {uploadId:string}
  const status=(await rows(db,dentist,'select public.clinical_attachment_status($1,$2) value',[session,patient]))[0].value as Array<{uploadId:string;status:string;key:string;reason:string}>
  expect(status).toContainEqual(expect.objectContaining({uploadId:upload.uploadId,status:'pending',key,reason}))
  await expect(rows(db,{uid:ID.reception},'select public.clinical_attachment_status($1,$2)',[session,patient])).rejects.toThrow('OBS_FORBIDDEN')
  await expect(rows(db,{uid:ID.dentistB},'select public.clinical_attachment_status($1,$2)',[session,patient])).rejects.toThrow('OBS_FORBIDDEN')
  expect((await rows(db,dentist,'select public.clinical_attachment_abandon($1,$2,$3,$4,$5) value',[session,patient,upload.uploadId,'Fictional recovery',true]))[0].value).toEqual({uploadId:upload.uploadId,status:'abandoned'})
  expect((await rows(db,dentist,'select public.clinical_attachment_status($1,$2) value',[session,patient]))[0].value).toEqual([])
})


it('no inventa un motivo de intervencion al recuperar un adjunto',async()=>{
  const key=randomUUID(), args=[session,patient,guard,generation,key,'fixture.pdf','application/pdf',12,'f'.repeat(64),'document',true]
  await expect(rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[...args,'Different reason'])).rejects.toThrow('ATTACHMENT_REASON_CONFLICT')
  const upload=(await rows(db,dentist,'select public.clinical_attachment_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null) value',args))[0].value as {uploadId:string}
  const get=async()=>(await rows(db,dentist,'select public.clinical_attachment_status($1,$2) value',[session,patient]))[0].value as Array<{uploadId:string;canRetry:boolean}>
  expect((await get()).find(item=>item.uploadId===upload.uploadId)?.canRetry).toBe(true)
  await db.query("update clinical_private.attachment_uploads set payload_hash=decode('aa','hex') where id=$1",[upload.uploadId])
  expect((await get()).find(item=>item.uploadId===upload.uploadId)?.canRetry).toBe(false)
})
