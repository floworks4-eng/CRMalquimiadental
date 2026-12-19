import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import { as, createDb, ID, rows, type Db } from './harness'
let db: Db
const appointment='00000000-0000-4000-8000-000000000201', patient='00000000-0000-4000-8000-000000000101'
const dentist={uid:ID.dentistA}
beforeEach(async()=>{db=await createDb();await db.exec('update clinical_private.runtime set enabled=true')})
afterEach(async()=>{await db.close()})
const start=()=>rows(db,dentist,'select public.start_care($1) result',[appointment])
async function declaration(){
  const form=randomUUID()
  await db.query(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
    values($1,$2,'fixture','{"fixtureOnly":true,"clinicalFields":{"fixtureQuestion":{"type":"answer"}}}','fixture','FICTICIO',sha256(convert_to('FICTICIO','UTF8')),$3)`,[form,ID.clinic,ID.admin])
  const prepared=(await rows(db,dentist,"select public.intake_manage('prepare',$1,$2,null,$3,0,null,null) result",[appointment,form,randomUUID()]))[0].result as {credential:string;requestId:string}
  const payload={submissionKey:randomUUID(),formVersion:'fixture',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:{fixtureQuestion:{value:'unknown',detail:null}},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
  await as(db,'service',tx=>tx.query('select public.intake_receive($1,$2,true)',[createHash('sha256').update(prepared.credential).digest(),payload]))
  return (await db.query<{id:string}>('select id from public.patient_intake_submissions where request_id=$1',[prepared.requestId])).rows[0].id
}
async function review(id:string){await db.query(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,answers_reviewed,patient_updated_at,patient_revision,appointment_snapshot,reviewed_by,previous_version)
  values($1,$2,$3,'reviewed',true,true,(select updated_at from public.patients where id=$2),(select intake_revision from public.patients where id=$2),'{}',$4,0)`,[ID.clinic,patient,id,ID.dentistA])}
it('requires reviewed declaration for new patients; receiving does not start; retries recover one session',async()=>{
  await db.query("update public.patients set status='new' where id=$1",[patient])
  await expect(start()).rejects.toThrow('INTAKE_REVIEW_REQUIRED')
  const id=await declaration()
  expect((await db.query('select id from public.clinical_sessions')).rows).toHaveLength(0)
  await expect(start()).rejects.toThrow('INTAKE_REVIEW_REQUIRED')
  await expect(rows(db,dentist,'select public.start_encounter($1)',[appointment])).rejects.toThrow('INTAKE_REVIEW_REQUIRED')
  await review(id)
  const [a,b]=await Promise.all([start(),start()]);expect(a).toEqual(b)
  expect((await db.query('select id from public.clinical_sessions where patient_id=$1',[patient])).rows).toHaveLength(1)
  expect((await db.query('select submission_id from clinical_private.session_initial_review')).rows).toEqual([{submission_id:id}])
  await expect(db.exec('delete from clinical_private.session_initial_review')).rejects.toThrow('IMMUTABLE')
  expect((await rows(db,dentist,'select public.start_encounter($1) id',[appointment]))[0].id).toBe((a[0].result as {encounterId:string}).encounterId)
})
it('blocks stale identity review and cancellation',async()=>{
  await db.query("update public.patients set status='new' where id=$1",[patient]);const id=await declaration();await review(id)
  await db.query("update public.patients set given_names='Changed' where id=$1",[patient]);await expect(start()).rejects.toThrow('INTAKE_REVIEW_REQUIRED')
  await db.query("update public.appointments set status='cancelled' where id=$1",[appointment]);await expect(start()).rejects.toThrow('INVALID_TRANSITION')
})
it('requires reconfirmation after rescheduling',async()=>{
  await db.query("update public.patients set status='new' where id=$1",[patient]);const id=await declaration();await review(id)
  await db.query("update public.appointments set starts_at=starts_at+interval '1 second',ends_at=ends_at+interval '1 second' where id=$1",[appointment])
  await expect(start()).rejects.toThrow('INTAKE_REVIEW_REQUIRED')
})
it('permits an existing active patient with no historical initial form',async()=>{
  const a=await start();expect((a[0].result as {sessionId:string}).sessionId).toBeTruthy()
})
it('blocks a historical manual open session and an unrelated professional',async()=>{
  await db.query("insert into public.clinical_sessions(clinic_id,patient_id,title,created_by) values($1,$2,'Fictional manual',$3)",[ID.clinic,patient,ID.dentistA])
  await expect(start()).rejects.toThrow('MULTIPLE_OPEN_SESSIONS')
  await expect(rows(db,{uid:ID.dentistB},'select public.start_care($1)',[appointment])).rejects.toThrow('FORBIDDEN')
  expect((await db.query("select id from public.clinical_sessions where patient_id=$1 and status='open'",[patient])).rows).toHaveLength(1)
})
