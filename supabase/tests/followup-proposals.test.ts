import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, createDb, ID, type Db } from './harness'

let db: Db, encounter: string, treatment: string
const appointment = '00000000-0000-4000-8000-000000000201'
beforeAll(async () => {
  db = await createDb()
  treatment = (await db.query<{ id: string }>('select id from public.treatments where clinic_id=$1 and active limit 1', [ID.clinic])).rows[0].id
  await db.exec('update clinical_private.runtime set enabled=true')
  const value = await as(db, { uid: ID.dentistA }, tx => tx.query<{ result: { encounterId: string } }>('select public.start_care($1) result', [appointment]))
  encounter = value.rows[0].result.encounterId
})
afterAll(async () => { await db?.close() })

it('freezes the catalog quote, creates no debt or appointment, and replays the same proposal', async () => {
  const key = randomUUID(), recommend = 'Recomendación ficticia de prueba'
  const call = (text = recommend, actor: string = ID.dentistA) => as(db, { uid: actor }, tx => tx.query<{ result: { proposalId: string; quotedPriceCents: number } }>('select public.followup_propose($1,$2,$3,$4) result', [encounter, key, text, treatment]))
  const counts = async () => (await db.query('select (select count(*) from public.appointments) appointments,(select count(*) from public.invoices) invoices,(select count(*) from public.payments) payments')).rows[0]
  const before = await counts(), first = (await call()).rows[0].result
  await db.query('update public.treatments set price_cents=price_cents+1234 where id=$1', [treatment])
  expect((await call()).rows[0].result).toEqual(first)
  expect(await counts()).toEqual(before)
  await expect(call('Otro contenido')).rejects.toThrow('FOLLOWUP_KEY_CONFLICT')
  await expect(call(recommend, ID.reception)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(call(recommend, ID.dentistB)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(as(db, { uid: ID.reception }, tx => tx.query('select public.followup_list($1)', [encounter]))).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  const listed = await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { proposalId: string }[] }>('select public.followup_list($1) value', [encounter]))
  expect(listed.rows[0].value.map(item => item.proposalId)).toContain(first.proposalId)
  expect((await db.query<{ quoted_price_cents: number }>('select quoted_price_cents from clinical_private.followup_proposals where id=$1', [first.proposalId])).rows[0].quoted_price_cents).toBe(first.quotedPriceCents)
})

it('keeps the proposal feature inaccessible while the clinical gate is off', async () => {
  await db.exec('update clinical_private.runtime set enabled=false')
  try { await expect(as(db, { uid: ID.dentistA }, tx => tx.query('select public.followup_list($1)', [encounter]))).rejects.toThrow('FOLLOWUP_FORBIDDEN') }
  finally { await db.exec('update clinical_private.runtime set enabled=true') }
})

it('versions a quote explicitly, preserves each price and refuses booking the superseded version', async () => {
  const first=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{proposalId:string;quotedPriceCents:number}}>(
    'select public.followup_propose($1,$2,$3,$4) value',[encounter,randomUUID(),'Cotización ficticia',treatment]))).rows[0].value
  await db.query('update public.treatments set price_cents=price_cents+4321 where id=$1',[treatment])
  const key=randomUUID()
  const revise=(text='Revisión ficticia', actor:string=ID.dentistA)=>as(db,{uid:actor},tx=>tx.query<{value:{proposalId:string;quoteVersion:number;quotedPriceCents:number}}>(
    'select public.followup_revise($1,$2,$3,$4) value',[first.proposalId,key,text,treatment]))
  const revised=(await revise()).rows[0].value
  expect(revised).toMatchObject({quoteVersion:2,quotedPriceCents:first.quotedPriceCents+4321})
  expect((await revise()).rows[0].value).toEqual(revised)
  await expect(revise('Otro contenido')).rejects.toThrow('FOLLOWUP_KEY_CONFLICT')
  await expect(revise('Revisión ficticia',ID.reception)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(as(db,{uid:ID.dentistA},tx=>tx.query('select public.followup_confirm_appointment($1,$2,$3,$4,$5)',
    [first.proposalId,randomUUID(),ID.dentistA,'00000000-0000-4000-8000-0000000000b1','2030-01-07T14:00:00Z']))).rejects.toThrow('FOLLOWUP_SUPERSEDED')
  const stored=(await db.query('select quote_version,quoted_price_cents,previous_proposal_id from clinical_private.followup_proposals where id in ($1,$2) order by quote_version',[first.proposalId,revised.proposalId])).rows
  expect(stored).toEqual([{quote_version:1,quoted_price_cents:first.quotedPriceCents,previous_proposal_id:null},
    {quote_version:2,quoted_price_cents:revised.quotedPriceCents,previous_proposal_id:first.proposalId}])
})

it('books only on explicit confirmation, rejects an occupied slot and replays a cancelled booking without duplication', async () => {
  const make = async () => (await as(db, { uid: ID.dentistA }, tx => tx.query<{ result: { proposalId: string } }>('select public.followup_propose($1,$2,$3,$4) result', [encounter, randomUUID(), 'Seguimiento ficticio', treatment]))).rows[0].result.proposalId
  const first = await make(), second = await make(), key = randomUUID()
  const when = (await db.query<{ starts: string }>(`select (((now() at time zone 'America/La_Paz')::date+n+time '10:00') at time zone 'America/La_Paz')::text starts
    from generate_series(14,27) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5 limit 1`)).rows[0].starts
  const book = (proposal: string, operationKey: string, actor: string = ID.dentistA) => as(db, { uid: actor }, tx => tx.query<{ result: { appointmentId: string } }>(
    'select public.followup_confirm_appointment($1,$2,$3,$4,$5) result', [proposal, operationKey, ID.dentistA, '00000000-0000-4000-8000-0000000000b1', when]))
  await expect(book(first, key, ID.reception)).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  const booked = (await book(first, key)).rows[0].result
  expect((await book(first, key)).rows[0].result).toEqual(booked)
  await expect(db.query("update clinical_private.followup_proposals set appointment_id=$1,booking_key=$2,booking_actor_id=$3,booking_hash=decode('aa','hex') where id=$4",
    [booked.appointmentId,randomUUID(),ID.dentistA,second])).rejects.toThrow(/duplicate key/)
  const context=await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{quoteVersion:number;treatmentId:string}}>('select public.followup_appointment_quote_context($1) value',[booked.appointmentId]))
  expect(context.rows[0].value).toMatchObject({quoteVersion:1,treatmentId:treatment})
  await expect(as(db,{uid:ID.reception},tx=>tx.query('select public.followup_appointment_quote_context($1)',[booked.appointmentId]))).rejects.toThrow('FOLLOWUP_FORBIDDEN')
  await expect(book(second, randomUUID())).rejects.toThrow('SLOT_TAKEN')
  await db.query("update public.appointments set status='cancelled' where id=$1", [booked.appointmentId])
  expect((await book(first, key)).rows[0].result).toEqual(booked)
  expect((await db.query('select id from public.appointments where id=$1', [booked.appointmentId])).rows).toHaveLength(1)
  expect((await book(second, randomUUID())).rows[0].result.appointmentId).not.toBe(booked.appointmentId)
})
it('allows a separate proposal after closing without creating another invoice or payment', async () => {
  await as(db,{uid:ID.dentistA},tx=>tx.query("select public.finish_care_financial($1,'fixture-finish-key',null,0,0,null,null)",[encounter]))
  const before=(await db.query('select (select count(*) from public.invoices) invoices,(select count(*) from public.payments) payments')).rows[0]
  const proposed=await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{proposalId:string}}>('select public.followup_propose($1,$2,$3,$4) value',[encounter,randomUUID(),'Seguimiento posterior ficticio',treatment]))
  expect(proposed.rows[0].value.proposalId).toBeTruthy()
  expect((await db.query('select (select count(*) from public.invoices) invoices,(select count(*) from public.payments) payments')).rows[0]).toEqual(before)
})
