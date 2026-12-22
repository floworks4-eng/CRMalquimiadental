import { afterEach,beforeEach,expect,it } from 'vitest'
import { createDb,ID,rows,type Db } from './harness'
let db:Db
const patient='00000000-0000-4000-8000-000000000101',appointment='00000000-0000-4000-8000-000000000201',dentist={uid:ID.dentistA}
beforeEach(async()=>{db=await createDb()})
afterEach(async()=>{await db.close()})
it('keeps the prior circuit while disabled and rejects its clinical writes after enabling',async()=>{
  const e=(await rows(db,dentist,"select public.start_care($1)->>'encounterId' id",[appointment]))[0].id as string
  const session=(await db.query<{id:string}>('select id from public.clinical_sessions where encounter_id=$1',[e])).rows[0].id
  await rows(db,dentist,"select public.save_patient_tooth_state($1,$2,16,'caries','{}',$3)",[ID.clinic,patient,ID.dentistA])
  await rows(db,dentist,"insert into public.clinical_messages(clinic_id,patient_id,session_id,body,created_by) values($1,$2,$3,'Fictional note',$4)",[ID.clinic,patient,session,ID.dentistA])
  await db.exec('update clinical_private.runtime set enabled=true')
  await expect(rows(db,dentist,"select public.save_patient_tooth_state($1,$2,16,'sano','{}',$3)",[ID.clinic,patient,ID.dentistA])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  await expect(rows(db,dentist,'delete from public.patient_tooth_states where patient_id=$1',[patient])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  await expect(rows(db,dentist,"insert into public.clinical_messages(clinic_id,patient_id,session_id,body,created_by) values($1,$2,$3,'Fictional note',$4)",[ID.clinic,patient,session,ID.dentistA])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  await expect(rows(db,dentist,"update public.encounters set notes='Fictional' where id=$1",[e])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  await expect(rows(db,dentist,"select public.save_tooth_finding($1,$2,16,'caries','{}',null)",[e,patient])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  expect((await db.query('select condition::text from public.patient_tooth_states where patient_id=$1',[patient])).rows).toEqual([{condition:'caries'}])
  await db.exec('update clinical_private.runtime set enabled=false')
  await rows(db,dentist,"select public.save_patient_tooth_state($1,$2,16,'sano','{}',$3)",[ID.clinic,patient,ID.dentistA])
})

it('blocks direct session creation, closure and attachments while preserving the unified financial close',async()=>{
  const e=(await rows(db,dentist,"select public.start_care($1)->>'encounterId' id",[appointment]))[0].id as string
  const session=(await db.query<{id:string}>('select id from public.clinical_sessions where encounter_id=$1',[e])).rows[0].id
  const manual=(await rows(db,dentist,"insert into public.clinical_sessions(clinic_id,patient_id,title,created_by) values($1,$2,'Fictional manual',$3) returning id",[ID.clinic,'00000000-0000-4000-8000-000000000103',ID.dentistA]))[0].id as string
  expect(await rows(db,dentist,"update public.clinical_sessions set status='closed' where id=$1 returning id",[manual])).toHaveLength(1)
  await db.exec('update clinical_private.runtime set enabled=true')
  await expect(rows(db,dentist,"insert into public.clinical_sessions(clinic_id,patient_id,title,created_by) values($1,$2,'Fictional manual',$3)",[ID.clinic,'00000000-0000-4000-8000-000000000104',ID.dentistA])).rejects.toThrow(/row-level security/)
  expect(await rows(db,dentist,"update public.clinical_sessions set status='closed' where id=$1 returning id",[session])).toHaveLength(0)
  expect((await db.query('select status from public.clinical_sessions where id=$1',[session])).rows).toEqual([{status:'open'}])
  await expect(rows(db,dentist,"insert into public.patient_files(clinic_id,patient_id,session_id,kind,storage_path,mime,size_bytes,sha256,uploaded_by) values($1,$2,$3,'document','fixture.pdf','application/pdf',1,'fixture',$4)",[ID.clinic,patient,session,ID.dentistA])).rejects.toThrow('CLINICAL_EDITOR_REQUIRED')
  await rows(db,dentist,"select public.finish_care_financial($1,'fixture-finish-key')",[e])
  expect((await db.query('select status from public.clinical_sessions where id=$1',[session])).rows).toEqual([{status:'closed'}])
})


it('fails closed when runtime configuration is missing',async()=>{
  await db.exec('delete from clinical_private.runtime')
  await expect(rows(db,dentist,'select public.start_care($1)',[appointment])).rejects.toThrow('CLINICAL_RUNTIME_UNAVAILABLE')
  await expect(rows(db,dentist,'select public.start_encounter($1)',[appointment])).rejects.toThrow('CLINICAL_RUNTIME_UNAVAILABLE')
  expect(await rows(db,dentist,'select public.clinical_legacy_journal_allowed() allowed')).toEqual([{allowed:false}])
  expect((await db.query('select count(*)::int count from public.encounters where appointment_id=$1',[appointment])).rows).toEqual([{count:0}])
})
