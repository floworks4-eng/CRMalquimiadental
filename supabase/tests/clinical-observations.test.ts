import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, createDb, ID, rows, type Db } from './harness'

let db: Db
type Context = { sessionRevision: number; legacyRevision: number; teeth: { tooth: number; state: { revision: number; kind: string; legacyConflict: boolean } }[] }
type Visit = { patient: string; session: string }
type Editor = { guardId: string; generation: number }
type Receipt = { receipt: string; sessionRevision: number; messageId: string | null; changeCount: number }
beforeAll(async () => { db = await createDb() })
afterAll(async () => { await db?.close() })
async function fixture(patient: string = randomUUID()): Promise<Visit> {
  await db.query("insert into public.patients(id,clinic_id,full_name,primary_dentist_id) values($1,$2,'Clinical fixture',$3) on conflict(id) do nothing",[patient,ID.clinic,ID.dentistA])
  const a=randomUUID(),e=randomUUID(),s=randomUUID()
  const count=(await db.query<{n:number}>('select count(*)::integer n from public.appointments')).rows[0].n
  await db.query(`insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
    values($1,$2,$3,$4,'00000000-0000-4000-8000-0000000000b1',
    ((now() at time zone 'America/La_Paz')::date+time '00:00') at time zone 'America/La_Paz'+$5*interval '2 minutes',
    ((now() at time zone 'America/La_Paz')::date+time '00:01') at time zone 'America/La_Paz'+$5*interval '2 minutes','in_progress')`,[a,ID.clinic,patient,ID.dentistA,count])
  await db.query('insert into public.encounters(id,clinic_id,patient_id,appointment_id,dentist_id) values($1,$2,$3,$4,$5)',[e,ID.clinic,patient,a,ID.dentistA])
  await db.query("insert into public.clinical_sessions(id,clinic_id,patient_id,encounter_id,title,created_by) values($1,$2,$3,$4,'Clinical fixture',$5)",[s,ID.clinic,patient,e,ID.dentistA])
  return {patient,session:s}
}
async function context(v: Visit) {
  return (await rows(db,{uid:ID.dentistA},'select public.clinical_observation_context($1,$2) result',[v.session,v.patient]))[0].result as Context
}
async function editor(v: Visit,c: Context,uid: string=ID.dentistA,reason: string|null=null,key=randomUUID(),editorId=randomUUID()) {
  return (await rows(db,{uid},'select public.clinical_editor_open($1,$2,$3,$4,$5,$6,$7) result',[v.session,v.patient,editorId,key,c.sessionRevision,c.legacyRevision,reason]))[0].result as Editor
}
function change(c: Context,condition='caries',tooth=16) {
  return {tooth,expectedRevision:c.teeth.find(t=>t.tooth===tooth)!.state.revision,action:'set',condition,surfaces:condition==='sano'?[]:['M']}
}
async function save(v: Visit,c: Context,g: Editor,changes: unknown[],key=randomUUID(),note: string|null='CLINICAL_NOTE_SENTINEL',uid: string=ID.dentistA,reason: string|null=null) {
  return (await rows(db,{uid},'select public.clinical_observations_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',[v.session,v.patient,g.guardId,g.generation,c.sessionRevision,c.legacyRevision,key,note,changes,reason]))[0].result as Receipt
}
async function resolve(v: Visit,g: Editor,action='confirm_saved',saveKey: string|null=null,uid: string=ID.dentistA,warning=false,key=randomUUID()) {
  return rows(db,{uid},'select public.clinical_editor_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9) result',[v.session,v.patient,g.guardId,g.generation,action,saveKey,key,'Explicit fixture resolution',warning])
}
async function close(v: Visit) {
  await db.query("update public.clinical_sessions set status='closed' where id=$1",[v.session])
  await db.query("update public.encounters set status='finished' where id=(select encounter_id from public.clinical_sessions where id=$1)",[v.session])
  await db.query("update public.appointments set status='completed' where id=(select appointment_id from public.encounters where id=(select encounter_id from public.clinical_sessions where id=$1))",[v.session])
}

it('is disabled after migration and has no RPC to activate the circuit',async()=>{
  const v=await fixture()
  await expect(context(v)).rejects.toThrow('OBS_DISABLED')
  expect((await db.query('select enabled from clinical_private.runtime')).rows).toEqual([{enabled:false}])
  await expect(as(db,{uid:ID.admin},tx=>tx.exec('update clinical_private.runtime set enabled=true'))).rejects.toThrow(/permission denied/)
  await db.exec('update clinical_private.runtime set enabled=true') // Only this fictional test database.
})
it('records two successive sessions on the same tooth, retaining the first snapshot and author',async()=>{
  const first=await fixture(),c=await context(first),g=await editor(first,c),key=randomUUID()
  const receipt=await save(first,c,g,[change(c)],key)
  await resolve(first,g,'confirm_saved',key)
  await close(first)
  const second=await fixture(first.patient),c2=await context(second),g2=await editor(second,c2)
  await save(second,c2,g2,[change(c2,'obturacion')])
  const history=await rows(db,{uid:ID.dentistA},'select session_id,actor_id,after_state from public.clinical_tooth_events where patient_id=$1 order by revision',[first.patient])
  expect(history).toMatchObject([{session_id:first.session,actor_id:ID.dentistA,after_state:{condition:'caries'}},{session_id:second.session,actor_id:ID.dentistA,after_state:{condition:'obturacion'}}])
  expect((await db.query<{message_id:string}>('select message_id from public.clinical_observation_saves where id=$1',[receipt.receipt])).rows[0].message_id).toBe(receipt.messageId)
  await expect(db.query("update public.clinical_tooth_events set after_state='{}' where session_id=$1",[first.session])).rejects.toThrow('IMMUTABLE')
})
it('clearing a mark is a durable unrecorded state, different from declaring a healthy tooth',async()=>{
  const v=await fixture();let c=await context(v);let g=await editor(v,c);let key=randomUUID()
  await save(v,c,g,[change(c)],key);await resolve(v,g,'confirm_saved',key)
  c=await context(v);g=await editor(v,c);key=randomUUID()
  await save(v,c,g,[{tooth:16,expectedRevision:1,action:'clear'}],key);await resolve(v,g,'confirm_saved',key)
  expect((await context(v)).teeth.find(t=>t.tooth===16)!.state.kind).toBe('unrecorded')
  const projection=(await rows(db,{uid:ID.dentistA},'select public.clinical_dental_projection($1) result',[v.patient]))[0].result as Context['teeth']
  expect(projection.find(t=>t.tooth===16)?.state.kind).toBe('unrecorded')
  await expect(rows(db,{uid:ID.reception},'select public.clinical_dental_projection($1)',[v.patient])).rejects.toThrow('FORBIDDEN')
  await db.exec('update clinical_private.runtime set enabled=false')
  expect((await rows(db,{uid:ID.dentistA},'select public.clinical_dental_projection($1) result',[v.patient]))[0].result).toBeNull()
  await db.exec('update clinical_private.runtime set enabled=true')
  c=await context(v);g=await editor(v,c)
  await save(v,c,g,[change(c,'sano')])
  expect((await context(v)).teeth.find(t=>t.tooth===16)!.state.kind).toBe('healthy')
  expect((await db.query('select action,after_state from public.clinical_tooth_events where patient_id=$1 order by revision',[v.patient])).rows)
    .toMatchObject([{action:'set',after_state:{kind:'marked'}},{action:'clear',after_state:{kind:'unrecorded',condition:null}},{action:'set',after_state:{kind:'healthy',condition:'sano'}}])
})
it('a legacy direct deletion cannot resurrect a previous encounter finding in the new baseline',async()=>{
  const v=await fixture()
  await db.exec('update clinical_private.runtime set enabled=false')
  const encounter=(await db.query<{encounter_id:string}>('select encounter_id from public.clinical_sessions where id=$1',[v.session])).rows[0].encounter_id
  await db.query("insert into public.tooth_findings(clinic_id,patient_id,encounter_id,tooth_fdi,condition,recorded_by) values($1,$2,$3,16,'caries',$4)",[ID.clinic,v.patient,encounter,ID.dentistA])
  await rows(db,{uid:ID.dentistA},"select public.save_patient_tooth_state($1,$2,16,'sano','{}',$3)",[ID.clinic,v.patient,ID.dentistA])
  await rows(db,{uid:ID.dentistA},'delete from public.patient_tooth_states where patient_id=$1',[v.patient])
  await db.exec('update clinical_private.runtime set enabled=true')
  expect((await context(v)).teeth.find(t=>t.tooth===16)!.state.kind).toBe('unrecorded')
  expect((await db.query('select id from public.tooth_findings where encounter_id=$1',[encounter])).rows).toHaveLength(1)
})
it('detects conflicting session and tooth revisions without partially merging a batch',async()=>{
  const v=await fixture(),c=await context(v),a=await editor(v,c),b=await editor(v,c)
  const outcomes=await Promise.allSettled([save(v,c,a,[change(c)]),save(v,c,b,[change(c,'sano')])])
  expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1)
  expect((await db.query('select id from public.clinical_tooth_events where patient_id=$1',[v.patient])).rows).toHaveLength(1)
  const c2=await context(v),g2=await editor(v,c2)
  await expect(save(v,c2,g2,[{...change(c2),expectedRevision:0}])).rejects.toThrow('OBS_REVISION_CONFLICT')
})
it('recovers a lost response and concurrent duplicate by one receipt, rejecting same key with different content',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c),key=randomUUID(),changes=[change(c)]
  const [a,b]=await Promise.all([save(v,c,g,changes,key),save(v,c,g,changes,key)])
  expect(a).toEqual(b)
  const result=await rows(db,{uid:ID.dentistA},'select public.clinical_observation_receipt($1,$2,$3,$4) result',[v.session,v.patient,g.guardId,key])
  expect(result[0].result).toMatchObject({state:'committed',receipt:a.receipt})
  await expect(save(v,c,g,changes,key,'Different note')).rejects.toThrow('OBS_KEY_CONFLICT')
  expect((await db.query('select id from public.clinical_messages where session_id=$1',[v.session])).rows).toHaveLength(1)
})
it('rolls back a note and first dental event when a later change in the batch is invalid',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  await expect(save(v,c,g,[change(c),{tooth:99,expectedRevision:0,action:'clear'}])).rejects.toThrow('OBS_INVALID')
  for(const table of ['clinical_messages','clinical_tooth_events','clinical_tooth_heads','clinical_observation_saves']) expect((await db.query('select 1 from public.'+table+' where patient_id=$1',[v.patient])).rows).toHaveLength(0)
  expect((await db.query('select state,operation_key from public.clinical_edit_guards where id=$1',[g.guardId])).rows).toEqual([{state:'editing',operation_key:null}])
})
it('rolls back every component on an intermediate storage failure and does not expose the cause',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  await db.exec("create function clinical_private.fixture_failure() returns trigger language plpgsql as $$begin raise exception 'private fixture cause'; end$$;create trigger fixture_failure after insert on public.clinical_observation_saves for each row execute function clinical_private.fixture_failure();")
  try { await expect(save(v,c,g,[change(c)])).rejects.toThrow('OBS_STORAGE_FAILURE') }
  finally { await db.exec('drop trigger fixture_failure on public.clinical_observation_saves;drop function clinical_private.fixture_failure()') }
  expect((await db.query('select 1 from public.clinical_tooth_heads where patient_id=$1',[v.patient])).rows).toHaveLength(0)
  expect((await context(v)).sessionRevision).toBe(c.sessionRevision)
})
it('invalidates an abandoned editor with warning, reason and audit; no late key can write',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c),key=randomUUID()
  await expect(resolve(v,g,'abandon',null,ID.admin,false)).rejects.toThrow('OBS_WARNING_REQUIRED')
  const resolutionKey=randomUUID(),done=await resolve(v,g,'abandon',null,ID.admin,true,resolutionKey)
  expect(done[0].result).toMatchObject({generation:2,resolution:'abandoned'})
  expect((await resolve(v,g,'abandon',null,ID.admin,true,resolutionKey))[0].result).toEqual(done[0].result)
  await expect(save(v,c,g,[change(c)],key)).rejects.toThrow('OBS_EDITOR_INVALIDATED')
  expect((await rows(db,{uid:ID.admin},"select actor_id from public.audit_log where entity_id=$1 and \"after\"->>'state'='resolved'",[g.guardId]))[0].actor_id).toBe(ID.admin)
})
it('an interrupted committed editor is listed and must be confirmed rather than abandoned',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c),key=randomUUID()
  const receipt=await save(v,c,g,[change(c)],key)
  await expect(close(v)).rejects.toThrow('EDITOR_UNRESOLVED')
  const status=(await rows(db,{uid:ID.admin},'select public.clinical_editor_status($1,$2) result',[v.session,v.patient]))[0].result
  expect(status).toMatchObject([{guardId:g.guardId,state:'saving',receipt:receipt.receipt}])
  await expect(resolve(v,g,'abandon',null,ID.admin,true)).rejects.toThrow('OBS_ALREADY_COMMITTED')
  await resolve(v,g,'confirm_saved',key,ID.admin)
  await close(v)
  expect(await save(v,c,g,[change(c)],key)).toEqual(receipt) // Read-only replay, not another write.
  await expect(save(v,c,g,[change(c)],randomUUID())).rejects.toThrow('OBS_SESSION_CLOSED')
})
it('rejects another patient/professional, reception, anonymous calls and closed sessions',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  await expect(save(v,c,g,[change(c)],randomUUID(),null,ID.dentistB)).rejects.toThrow('OBS_FORBIDDEN')
  await expect(save({...v,patient:randomUUID()},c,g,[change(c)])).rejects.toThrow('OBS_FORBIDDEN')
  await expect(editor(v,c,ID.reception)).rejects.toThrow('OBS_FORBIDDEN')
  await expect(as(db,'anon',tx=>tx.query('select public.clinical_observation_context($1,$2)',[v.session,v.patient]))).rejects.toThrow(/permission denied/)
  await resolve(v,g,'abandon',null,ID.dentistA,true)
  await close(v)
  await expect(editor(v,c)).rejects.toThrow('OBS_SESSION_CLOSED')
})
it('records the actual administrator author and requires an intervention reason',async()=>{
  const v=await fixture(),c=await context(v)
  await expect(editor(v,c,ID.admin)).rejects.toThrow('OBS_REASON_REQUIRED')
  const g=await editor(v,c,ID.admin,'Explicit substitute')
  await save(v,c,g,[change(c)],randomUUID(),'Admin note',ID.admin,'Explicit substitute')
  expect((await db.query('select actor_id from public.clinical_tooth_events where patient_id=$1',[v.patient])).rows).toEqual([{actor_id:ID.admin}])
  expect((await db.query('select intervention_reason from public.clinical_observation_saves where patient_id=$1',[v.patient])).rows).toEqual([{intervention_reason:'Explicit substitute'}])
})
it('rejects malformed changes and ambiguous clear/healthy operations without consuming the editor',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  for(const invalid of [null,16,{}, {...change(c),tooth:'16'}, {...change(c),tooth:16.1},
    {...change(c),extra:true}, {...change(c),expectedRevision:null}, {...change(c),expectedRevision:-1},
    {...change(c),expectedRevision:1e30}, {...change(c),condition:'unknown'}, {...change(c),surfaces:['M','M']},
    {...change(c),condition:'sano',surfaces:['M']}, {tooth:16,expectedRevision:0,action:'clear',condition:null}]) {
    await expect(save(v,c,g,[invalid])).rejects.toThrow('OBS_INVALID')
  }
  await expect(save(v,c,g,[change(c),change(c)])).rejects.toThrow('OBS_INVALID')
  expect((await db.query('select 1 from public.clinical_observation_saves where patient_id=$1',[v.patient])).rows).toHaveLength(0)
})
it('detects historical/manual open sessions and never closes them automatically',async()=>{
  const v=await fixture(),c=await context(v)
  await db.exec('update clinical_private.runtime set enabled=false')
  await db.query("insert into public.clinical_sessions(clinic_id,patient_id,title,created_by) values($1,$2,'Legacy manual',$3)",[ID.clinic,v.patient,ID.dentistA])
  await db.exec('update clinical_private.runtime set enabled=true')
  await expect(editor(v,c)).rejects.toThrow('OBS_MULTIPLE_SESSIONS')
  expect((await db.query("select 1 from public.clinical_sessions where patient_id=$1 and status='open'",[v.patient])).rows).toHaveLength(2)
})
it('registers editors idempotently and reports an uncommitted operation without clinical content',async()=>{
  const v=await fixture(),c=await context(v),key=randomUUID(),editorId=randomUUID()
  const g=await editor(v,c,ID.dentistA,null,key,editorId)
  expect(await editor(v,c,ID.dentistA,null,key,editorId)).toEqual(g)
  await expect(editor(v,c,ID.dentistA,null,key,randomUUID())).rejects.toThrow('OBS_KEY_CONFLICT')
  expect((await rows(db,{uid:ID.dentistA},'select public.clinical_observation_receipt($1,$2,$3,$4) result',[v.session,v.patient,g.guardId,randomUUID()]))[0].result).toEqual({state:'not_committed'})
  await expect(rows(db,{uid:ID.dentistA},'select public.clinical_editor_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[v.session,v.patient,g.guardId,g.generation,'abandon',null,randomUUID(),'',true])).rejects.toThrow('OBS_REASON_REQUIRED')
})
it('rechecks active membership before a save and rejects a member belonging only to another clinic',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  await db.query('update public.clinic_members set active=false where clinic_id=$1 and user_id=$2',[ID.clinic,ID.dentistA])
  try { await expect(save(v,c,g,[change(c)])).rejects.toThrow('OBS_FORBIDDEN') }
  finally { await db.query('update public.clinic_members set active=true where clinic_id=$1 and user_id=$2',[ID.clinic,ID.dentistA]) }
  const foreignClinic=randomUUID()
  await db.query("insert into public.clinics(id,slug,name) values($1,$2,'Foreign fictional clinic')",[foreignClinic,'fixture-'+foreignClinic.slice(0,8)])
  await db.query('update public.clinic_members set active=false where clinic_id=$1 and user_id=$2',[ID.clinic,ID.dentistB])
  await db.query("insert into public.clinic_members(clinic_id,user_id,role) values($1,$2,'dentist')",[foreignClinic,ID.dentistB])
  try { await expect(editor(v,c,ID.dentistB)).rejects.toThrow('OBS_FORBIDDEN') }
  finally {
    await db.query('update public.clinic_members set active=false where clinic_id=$1 and user_id=$2',[foreignClinic,ID.dentistB])
    await db.query('update public.clinic_members set active=true where clinic_id=$1 and user_id=$2',[ID.clinic,ID.dentistB])
  }
})
it('detects late legacy edits and refuses to overwrite or silently adopt them',async()=>{
  const v=await fixture();let c=await context(v);let g=await editor(v,c);const key=randomUUID()
  await save(v,c,g,[change(c)],key);await resolve(v,g,'confirm_saved',key)
  c=await context(v);g=await editor(v,c)
  await db.exec('update clinical_private.runtime set enabled=false')
  await rows(db,{uid:ID.dentistA},"select public.save_patient_tooth_state($1,$2,16,'sano','{}',$3)",[ID.clinic,v.patient,ID.dentistA])
  await db.exec('update clinical_private.runtime set enabled=true')
  await expect(save(v,c,g,[change(c)])).rejects.toThrow('OBS_REVISION_CONFLICT')
  c=await context(v)
  expect(c.teeth.find(t=>t.tooth===16)!.state.legacyConflict).toBe(true)
  const fresh=await editor(v,c)
  await expect(save(v,c,fresh,[change(c)])).rejects.toThrow('OBS_LEGACY_CONFLICT')
})
it('does not store clinical text in the new technical audit payloads or grant direct writes',async()=>{
  const v=await fixture(),c=await context(v),g=await editor(v,c)
  await save(v,c,g,[change(c)])
  const audit=await rows(db,{uid:ID.admin},"select \"before\",\"after\" from public.audit_log where patient_id=$1 and entity_type in ('clinical_messages','clinical_observation_saves','clinical_tooth_events')",[v.patient])
  expect(JSON.stringify(audit)).not.toContain('CLINICAL_NOTE_SENTINEL')
  for(const table of ['clinical_observation_saves','clinical_tooth_heads','clinical_tooth_events']) {
    expect((await db.query("select has_table_privilege('anon',$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') a,has_table_privilege('authenticated',$1,'INSERT,UPDATE,DELETE,TRUNCATE') w",['public.'+table])).rows).toEqual([{a:false,w:false}])
    expect(await rows(db,{uid:ID.reception},'select 1 from public.'+table+' where patient_id=$1',[v.patient])).toHaveLength(0)
  }
})
