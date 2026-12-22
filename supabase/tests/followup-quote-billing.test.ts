import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, createDb, ID, type Db } from './harness'

let db: Db
const appointment='00000000-0000-4000-8000-000000000201', cabinet='00000000-0000-4000-8000-0000000000b1'
const start=(id:string)=>as(db,{uid:ID.dentistA},async tx=>(await tx.query<{value:{encounterId:string;sessionId:string}}>('select public.start_care($1) value',[id])).rows[0].value)
const finish=(id:string,key:string)=>as(db,{uid:ID.dentistA},async tx=>(await tx.query<{value:{totalCents:number;invoiceId:string}}>(
  'select public.finish_care_financial($1,$2,null,0,0,null,null) value',[id,key])).rows[0].value)
beforeEach(async()=>{db=await createDb();await db.exec('update clinical_private.runtime set enabled=true')})
afterEach(async()=>{await db?.close()})

async function confirmedQuote() {
  const source=await start(appointment)
  const treatment=(await db.query<{id:string;price_cents:number}>("select id,price_cents from public.treatments where code='consulta' and clinic_id=$1",[ID.clinic])).rows[0]
  const quote=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{proposalId:string;quotedPriceCents:number}}>(
    'select public.followup_propose($1,$2,$3,$4) value',[source.encounterId,randomUUID(),'Cotización ficticia confirmada',treatment.id]))).rows[0].value
  await finish(source.encounterId,'fixture-finish-original')
  await db.query('update public.treatments set price_cents=price_cents+4500 where id=$1',[treatment.id])
  const when=(await db.query<{value:string}>(`select (((now() at time zone 'America/La_Paz')::date+n+time '10:00') at time zone 'America/La_Paz')::text value
    from generate_series(14,27) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5 limit 1`)).rows[0].value
  const booked=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{appointmentId:string}}>(
    'select public.followup_confirm_appointment($1,$2,$3,$4,$5) value',[quote.proposalId,randomUUID(),ID.dentistA,cabinet,when]))).rows[0].value
  return {treatment,quote,booked}
}

it('copies the confirmed quote to the visit plan once and bills that amount after the catalog changes',async()=>{
  const {treatment,quote,booked}=await confirmedQuote()
  const initial=await start(booked.appointmentId), repeated=await start(booked.appointmentId)
  expect(repeated).toEqual(initial)
  const items=(await db.query<{id:string;price_cents:number}>('select id,price_cents from public.treatment_plan_items where encounter_id=$1 and treatment_id=$2',[initial.encounterId,treatment.id])).rows
  expect(items).toHaveLength(1);expect(items[0].price_cents).toBe(quote.quotedPriceCents)
  expect((await db.query<{price_cents:number}>('select price_cents from public.treatments where id=$1',[treatment.id])).rows[0].price_cents).toBe(quote.quotedPriceCents+4500)
  const context=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{applied:boolean;planItemId:string}}>('select public.followup_appointment_quote_context($1) value',[booked.appointmentId]))).rows[0].value
  expect(context).toMatchObject({applied:true,planItemId:items[0].id})
  const invoice=await finish(initial.encounterId,'fixture-finish-followup')
  expect(invoice.totalCents).toBe(quote.quotedPriceCents)
  expect((await db.query('select unit_price_cents from public.invoice_items where invoice_id=$1',[invoice.invoiceId])).rows).toEqual([{unit_price_cents:quote.quotedPriceCents}])
})

it('does not silently reapply a removed quoted item on a repeated start',async()=>{
  const {booked,treatment,quote}=await confirmedQuote(), initial=await start(booked.appointmentId)
  const item=(await db.query<{id:string}>('select id from public.treatment_plan_items where encounter_id=$1',[initial.encounterId])).rows[0].id
  await as(db,{uid:ID.dentistA},tx=>tx.query('delete from public.treatment_plan_items where id=$1',[item]))
  expect(await start(booked.appointmentId)).toEqual(initial)
  expect((await db.query('select id from public.treatment_plan_items where encounter_id=$1',[initial.encounterId])).rows).toHaveLength(0)
  const context=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{applied:boolean;planItemId:string|null}}>('select public.followup_appointment_quote_context($1) value',[booked.appointmentId]))).rows[0].value
  expect(context).toMatchObject({applied:true,planItemId:null})
  await as(db,{uid:ID.dentistA},tx=>tx.query(`insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
    select clinic_id,patient_id,id,$2,'in_progress',0,$3 from public.encounters where id=$1`,[initial.encounterId,treatment.id,ID.dentistA]))
  await expect(finish(initial.encounterId,'fixture-finish-readded')).rejects.toThrow('FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED')
  expect((await db.query('select id from public.invoices where encounter_id=$1',[initial.encounterId])).rows).toHaveLength(0)
  const replacement=(await db.query<{id:string;price_cents:number}>('select id,price_cents from public.treatment_plan_items where encounter_id=$1',[initial.encounterId])).rows[0]
  const key=randomUUID()
  const reconcile=(actor:string=ID.dentistA,reason='Reaplicación ficticia',price=replacement.price_cents)=>as(db,{uid:actor},tx=>tx.query<{value:{reconciliationId:string;planItemId:string;quotedPriceCents:number}}>(
    'select public.followup_reconcile_quote($1,$2,$3,$4,1,$5) value',[initial.encounterId,replacement.id,key,price,reason]))
  await expect(reconcile(ID.reception)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(reconcile(ID.dentistB)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(reconcile(ID.dentistA,'Reaplicación ficticia',replacement.price_cents+1)).rejects.toThrow('FOLLOWUP_QUOTE_CONFLICT')
  await expect(as(db,{uid:ID.dentistA},tx=>tx.query('select public.followup_reconcile_quote($1,$2,$3,$4,2,$5)',
    [initial.encounterId,replacement.id,randomUUID(),replacement.price_cents,'Versión obsoleta ficticia']))).rejects.toThrow('FOLLOWUP_QUOTE_CONFLICT')
  const result=(await reconcile()).rows[0].value
  expect(result).toMatchObject({planItemId:replacement.id,quotedPriceCents:quote.quotedPriceCents})
  expect((await reconcile()).rows[0].value).toEqual(result)
  await expect(reconcile(ID.dentistA,'Otra razón ficticia')).rejects.toThrow('FOLLOWUP_KEY_CONFLICT')
  expect((await db.query('select previous_price_cents,quoted_price_cents,reason from clinical_private.followup_quote_reconciliations where encounter_id=$1',[initial.encounterId])).rows)
    .toEqual([{previous_price_cents:replacement.price_cents,quoted_price_cents:quote.quotedPriceCents,reason:'Reaplicación ficticia'}])
  expect((await finish(initial.encounterId,'fixture-finish-reconciled')).totalCents).toBe(quote.quotedPriceCents)
})

it('preserves legacy pricing while the gate is disabled and refuses silent retroactive reconciliation',async()=>{
  const {treatment,quote,booked}=await confirmedQuote()
  await db.exec('update clinical_private.runtime set enabled=false')
  const legacy=await start(booked.appointmentId)
  const price=(await db.query<{price_cents:number}>('select price_cents from public.treatment_plan_items where encounter_id=$1 and treatment_id=$2',[legacy.encounterId,treatment.id])).rows[0].price_cents
  expect(price).toBe(quote.quotedPriceCents+4500)
  const plan=(await db.query<{id:string}>('select id from public.treatment_plan_items where encounter_id=$1',[legacy.encounterId])).rows[0].id
  await expect(as(db,{uid:ID.dentistA},tx=>tx.query('select public.followup_reconcile_quote($1,$2,$3,$4,1,$5)',
    [legacy.encounterId,plan,randomUUID(),price,'Motivo ficticio']))).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await db.exec('update clinical_private.runtime set enabled=true')
  await expect(start(booked.appointmentId)).rejects.toThrow('FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED')
  await expect(finish(legacy.encounterId,'fixture-finish-unreconciled')).rejects.toThrow('FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED')
  await as(db,{uid:ID.dentistA},tx=>tx.query('select public.followup_reconcile_quote($1,$2,$3,$4,1,$5)',
    [legacy.encounterId,plan,randomUUID(),price,'Conciliación ficticia de atención previa']))
  expect((await start(booked.appointmentId)).encounterId).toBe(legacy.encounterId)
  expect((await finish(legacy.encounterId,'fixture-finish-legacy-reconciled')).totalCents).toBe(quote.quotedPriceCents)
})

it('rejects closing if the quoted plan item was changed outside the approved workflow',async()=>{
  const {booked}=await confirmedQuote(), initial=await start(booked.appointmentId)
  await db.query('update public.treatment_plan_items set price_cents=price_cents+1 where encounter_id=$1',[initial.encounterId])
  await expect(finish(initial.encounterId,'fixture-finish-changed')).rejects.toThrow('FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED')
  expect((await db.query('select id from public.invoices where encounter_id=$1',[initial.encounterId])).rows).toHaveLength(0)
})

it('does not bypass the quote by postponing its item and adding the same treatment again',async()=>{
  const {booked,treatment,quote}=await confirmedQuote(), initial=await start(booked.appointmentId)
  const old=(await db.query<{id:string}>('select id from public.treatment_plan_items where encounter_id=$1',[initial.encounterId])).rows[0].id
  await as(db,{uid:ID.dentistA},tx=>tx.query("update public.treatment_plan_items set status='planned' where id=$1",[old]))
  await as(db,{uid:ID.dentistA},tx=>tx.query(`insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
    select clinic_id,patient_id,id,$2,'in_progress',0,$3 from public.encounters where id=$1`,[initial.encounterId,treatment.id,ID.dentistA]))
  await expect(finish(initial.encounterId,'fixture-finish-postponed')).rejects.toThrow('FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED')
  await as(db,{uid:ID.dentistA},tx=>tx.query('delete from public.treatment_plan_items where id=$1',[old]))
  const replacement=(await db.query<{id:string;price_cents:number}>("select id,price_cents from public.treatment_plan_items where encounter_id=$1 and status='in_progress'",[initial.encounterId])).rows[0]
  await as(db,{uid:ID.dentistA},tx=>tx.query('select public.followup_reconcile_quote($1,$2,$3,$4,1,$5)',
    [initial.encounterId,replacement.id,randomUUID(),replacement.price_cents,'Sustitución ficticia']))
  expect((await finish(initial.encounterId,'fixture-finish-replacement')).totalCents).toBe(quote.quotedPriceCents)
})
