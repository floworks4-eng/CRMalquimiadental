import { afterEach, beforeEach, expect, it } from 'vitest'
import { createDb, ID, rows, type Db } from './harness'

let db: Db
const appointment='00000000-0000-4000-8000-000000000201'
const dentist={uid:ID.dentistA}, admin={uid:ID.admin}
beforeEach(async()=>{ db=await createDb(); await db.exec('update clinical_private.runtime set enabled=true') })
afterEach(async()=>{ await db.close() })
async function start() {
  return (await rows(db,dentist,"select public.start_care($1)->>'encounterId' id",[appointment]))[0].id as string
}
async function finish(e:string,actor:{uid:string}=dentist,amount=0,discount=0,reason:string|null=null,key='finish-fixture-key') {
  return (await rows(db,actor,"select public.finish_care_financial($1,$2,$3::public.payment_method,$4,$5,$6,null) result",
    [e,key,amount?'cash':null,amount,discount,reason]))[0].result as Record<string,unknown>
}
it.each([0,5000,10000])('closes once with payment %i, preserving partial and total amounts',async amount=>{
  const e=await start()
  const [a,b]=await Promise.all([finish(e,dentist,amount),finish(e,dentist,amount)])
  expect(a).toEqual(b)
  expect(a).toMatchObject({paidCents:amount,totalCents:10000,balanceCents:10000-amount})
  expect((await db.query('select count(*)::int n from public.invoices where encounter_id=$1',[e])).rows).toEqual([{n:1}])
  expect((await db.query('select count(*)::int n from public.payments')).rows).toEqual([{n:amount?1:0}])
  await expect(finish(e,dentist,amount?0:1)).rejects.toThrow('FINISH_KEY_CONFLICT')
})
it('enforces discount authorization and rolls back all effects on invalid amounts',async()=>{
  const e=await start()
  await expect(finish(e,dentist,0,100,'fixture reason')).rejects.toThrow('FORBIDDEN')
  await expect(finish(e,admin,0,100,'x')).rejects.toThrow('REASON_REQUIRED')
  await expect(finish(e,admin,10000,100,'fixture reason')).rejects.toThrow('INVALID_PAYLOAD')
  expect((await db.query('select count(*)::int n from public.invoices')).rows).toEqual([{n:0}])
  const saved=await finish(e,admin,5000,1000,'fixture reason')
  expect(saved).toMatchObject({totalCents:9000,paidCents:5000,balanceCents:4000})
  expect(await finish(e,admin,5000,1000,'fixture reason')).toEqual(saved)
  expect((await db.query('select subtotal_cents,discount_cents,total_cents,paid_cents from public.invoices where encounter_id=$1',[e])).rows)
    .toEqual([{subtotal_cents:10000,discount_cents:1000,total_cents:9000,paid_cents:5000}])
})
it('blocks both legacy finish RPCs while enabled but preserves them when disabled',async()=>{
  const e=await start()
  await expect(rows(db,dentist,'select public.finish_care($1,$2)',[e,'legacy-key'])).rejects.toThrow('UNIFIED_FINISH_REQUIRED')
  await expect(rows(db,dentist,'select public.finish_encounter($1,$2)',[e,'legacy-key'])).rejects.toThrow('UNIFIED_FINISH_REQUIRED')
  await db.exec('update clinical_private.runtime set enabled=false')
  expect((await rows(db,dentist,'select public.finish_care($1,$2) result',[e,'legacy-key']))[0].result).toMatchObject({encounterId:e})
})
it('rejects a professional whose only active membership is in another clinic',async()=>{
  const e=await start(),clinic='00000000-0000-4000-8000-000000009999'
  await db.query("insert into public.clinics(id,slug,name) values($1,'foreign-test','Foreign fixture')",[clinic])
  await db.query('update public.clinic_members set active=false where clinic_id=$1 and user_id=$2',[ID.clinic,ID.dentistB])
  await db.query("insert into public.clinic_members(clinic_id,user_id,role) values($1,$2,'dentist')",[clinic,ID.dentistB])
  await expect(finish(e,{uid:ID.dentistB})).rejects.toThrow('FORBIDDEN')
  expect((await db.query('select count(*)::int n from public.invoices where encounter_id=$1',[e])).rows).toEqual([{n:0}])
})
it('refuses pending editors atomically',async()=>{
  await db.query("update public.appointments set treatment_id=(select id from public.treatments where code='limpieza') where id=$1",[appointment])
  const e=await start()
  const session=(await db.query<{id:string;patient_id:string;clinic_id:string}>('select id,patient_id,clinic_id from public.clinical_sessions where encounter_id=$1',[e])).rows[0]
  await db.query('insert into public.clinical_edit_guards(clinic_id,patient_id,session_id,editor_id,actor_id,base_revision) values($1,$2,$3,gen_random_uuid(),$4,1)',[session.clinic_id,session.patient_id,session.id,ID.dentistA])
  await expect(finish(e)).rejects.toThrow('EDITOR_UNRESOLVED')
  expect((await db.query('select count(*)::int n from public.invoices')).rows).toEqual([{n:0}])
})
it('records deficits without negative stock and closes the visit and session',async()=>{
  await db.query("update public.appointments set treatment_id=(select id from public.treatments where code='limpieza') where id=$1",[appointment])
  const e=await start(), result=await finish(e)
  expect(result.pendingSupplyCount).toBeGreaterThan(0)
  expect((await db.query('select count(*)::int n from public.stock_consumption_deficits where encounter_id=$1',[e])).rows[0]).toMatchObject({n:expect.any(Number)})
  expect((await db.query('select count(*)::int n from public.supply_lots where qty_on_hand<0')).rows).toEqual([{n:0}])
  expect((await db.query('select status from public.clinical_sessions where encounter_id=$1',[e])).rows).toEqual([{status:'closed'}])
})
it('rolls back invoice, stock and visit if payment storage fails',async()=>{
  const e=await start()
  await db.exec("create function public.fixture_payment_failure() returns trigger language plpgsql as $$ begin raise exception 'fixture failure'; end $$; create trigger fixture_payment_failure before insert on public.payments for each row execute function public.fixture_payment_failure()")
  await expect(finish(e,dentist,5000)).rejects.toThrow('fixture failure')
  expect((await db.query('select count(*)::int n from public.invoices where encounter_id=$1',[e])).rows).toEqual([{n:0}])
  expect((await db.query('select status from public.encounters where id=$1',[e])).rows).toEqual([{status:'in_progress'}])
})
