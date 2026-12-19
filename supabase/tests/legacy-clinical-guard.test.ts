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
