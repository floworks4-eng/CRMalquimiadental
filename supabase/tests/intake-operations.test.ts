import { afterAll, beforeAll, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { normalizeName } from '../../src/lib/domain/text'
import { as, createDb, ID, type Db } from './harness'

let db: Db, form: string
const patient = '00000000-0000-4000-8000-000000000101'
const digest = (v: string) => createHash('sha256').update(v).digest()
type Prepared = { requestId: string; credential: string; requestRevision: number; appointmentRevision: number; created: boolean }
async function appointment() {
  const id = randomUUID(), count = (await db.query<{ n: number }>('select count(*)::int n from public.appointments')).rows[0].n
  await db.query(`insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at)
    values($1,$2,$3,$4,'00000000-0000-4000-8000-0000000000b1',
    ((now() at time zone 'America/La_Paz')::date+time '00:00') at time zone 'America/La_Paz'+$5*interval '2 minutes',
    ((now() at time zone 'America/La_Paz')::date+time '00:01') at time zone 'America/La_Paz'+$5*interval '2 minutes')`, [id, ID.clinic, patient, ID.dentistA, count])
  return id
}
async function manage(apt: string, action = 'prepare', previous?: Prepared, key = randomUUID(), actor: string = ID.dentistA, reason: string | null = null) {
  const revision = (await db.query<{ intake_revision: number }>('select intake_revision from public.appointments where id=$1', [apt])).rows[0].intake_revision
  return as(db, { uid: actor }, async tx => (await tx.query<{ result: Prepared }>(
    'select public.intake_manage($1,$2,$3,$4,$5,$6,$7,$8) result',
    [action, apt, form, previous?.requestId ?? null, key, revision, previous?.requestRevision ?? null, reason])).rows[0].result)
}
const payload = () => ({ submissionKey: randomUUID(), formVersion: 'fixture-operations',
  identification: { givenNames: 'Paciente Ficticio', familyNames: 'Prueba', birthDate: '1990-04-12' },
  clinicalAnswers: { fixtureQuestion: { value: 'unknown', detail: null } },
  acceptance: { accepted: true, acceptanceVersion: 'fixture-only', mechanism: 'explicit_button_v1', signerRole: 'patient', signer: { givenNames: 'Paciente Ficticio', familyNames: 'Prueba' } },
})
const receive = (token: string, body: unknown) => as(db, 'service', async tx => (await tx.query<{ result: unknown }>(
  'select public.intake_receive($1,$2,true) result', [digest(token), body])).rows[0].result)
const context = (token: string, body: unknown = null) => as(db, 'service', async tx => (await tx.query<{ result: Record<string, unknown> | null }>(
  'select public.intake_contract($1,$2,true) result', [digest(token), body])).rows[0].result)
beforeAll(async () => {
  db = await createDb()
  await db.query('update clinical_private.runtime set enabled=true')
  form = randomUUID()
  await db.query(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
    values($1,$2,'fixture-operations','{"fixtureOnly":true,"clinicalFields":{"fixtureQuestion":{"type":"answer"}}}',
    'fixture-only','FICTICIO sin valor jurídico',sha256(convert_to('FICTICIO sin valor jurídico','UTF8')),$3)`, [form, ID.clinic, ID.admin])
})
afterAll(async () => { await db?.close() })

it('fails closed when the clinical runtime is disabled, without creating a request', async () => {
  const apt = await appointment()
  await db.query('update clinical_private.runtime set enabled=false')
  try {
    await expect(manage(apt)).rejects.toThrow('INTAKE_DISABLED')
    await expect(context('fictitious-token')).rejects.toThrow('INTAKE_DISABLED')
    await expect(as(db, { uid: ID.dentistA }, tx => tx.query('select public.intake_wait($1)', [apt]))).rejects.toThrow('INTAKE_DISABLED')
    expect((await db.query('select id from public.patient_intake_requests where appointment_id=$1', [apt])).rows).toHaveLength(0)
  } finally { await db.query('update clinical_private.runtime set enabled=true') }
})

it('prepares once, recovers staff receipt without another credential, and rejects changed idempotency content', async () => {
  const apt = await appointment(), key = randomUUID(), first = await manage(apt, 'prepare', undefined, key)
  expect(first.credential).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const retry = await manage(apt, 'prepare', undefined, key)
  expect(retry.requestId).toBe(first.requestId); expect(retry.created).toBe(false); expect(retry.credential).toBeUndefined()
  await expect(manage(await appointment(), 'prepare', undefined, key)).rejects.toThrow('INTAKE_CONFLICT')
})
it('regenerates atomically and invalidates old credentials without creating clinical sessions', async () => {
  const apt = await appointment(), first = await manage(apt), replacement = await manage(apt, 'regenerate', first, undefined, ID.dentistA, 'Regeneración ficticia')
  expect(await context(first.credential)).toBeNull()
  expect((await context(replacement.credential))?.formVersion).toBe('fixture-operations')
  expect((await db.query('select id from public.clinical_sessions')).rows).toHaveLength(0)
  expect((await db.query('select id from public.patient_intake_requests where appointment_id=$1 and status=$2', [apt, 'pending'])).rows).toHaveLength(1)
})
it('a failed regeneration rolls back its revocation and retains the previous valid request', async () => {
  const apt=await appointment(), first=await manage(apt)
  await expect(as(db,{uid:ID.dentistA},tx=>tx.query('select public.intake_manage($1,$2,$3,$4,$5,0,1,$6)',
    ['regenerate',apt,randomUUID(),first.requestId,randomUUID(),'Invalid fixture form']))).rejects.toThrow('INTAKE_FORM_NOT_READY')
  expect(await context(first.credential)).not.toBeNull()
})
it('returns only a blank definition and never internal IDs or patient values', async () => {
  const prepared = await manage(await appointment()), data = await context(prepared.credential)
  expect(Object.keys(data!).sort()).toEqual(['acceptanceText', 'acceptanceVersion', 'clinicalFields', 'formVersion'])
  expect(JSON.stringify(data)).not.toContain(patient)
})
it('allows an explicitly motivated new declaration after reprogramming, preserving the original instead of overwriting', async () => {
  const apt=await appointment(), first=await manage(apt)
  await receive(first.credential,payload())
  const original=(await db.query<{id:string}>('select id from public.patient_intake_submissions where request_id=$1',[first.requestId])).rows[0].id
  await db.query("update public.appointments set starts_at=starts_at+interval '1 second',ends_at=ends_at+interval '1 second' where id=$1",[apt])
  const correction=await as(db,{uid:ID.dentistA},async tx=>(await tx.query<{result:Prepared}>(
    "select public.intake_manage('prepare',$1,$2,null,$3,1,null,'Changed fictional antecedents',$4) result",[apt,form,randomUUID(),original])).rows[0].result)
  expect(await context(correction.credential)).not.toBeNull()
  await receive(correction.credential,payload())
  expect((await db.query('select id from public.patient_intake_submissions where id=$1',[original])).rows).toHaveLength(1)
  expect((await db.query('select id from public.patient_intake_requests where supersedes_submission_id=$1',[original])).rows).toHaveLength(1)
})
it('receives once, recovers a lost acknowledgment with exactly the same key and payload, and never reopens answers', async () => {
  const prepared = await manage(await appointment()), body = payload()
  const first = await receive(prepared.credential, body), replay = await receive(prepared.credential, body)
  expect(replay).toEqual(first)
  expect(Object.keys(first as object).sort()).toEqual(['receipt', 'status'])
  expect(await context(prepared.credential)).toBeNull()
  expect(await context(prepared.credential, { ...body, identification: { ...body.identification, givenNames: 'Otro' } })).toBeNull()
  await expect(receive(prepared.credential, { ...body, submissionKey: randomUUID() })).rejects.toThrow('INTAKE_UNAVAILABLE')
  expect((await db.query('select id from public.patient_intake_submissions where request_id=$1', [prepared.requestId])).rows).toHaveLength(1)
})
it('concurrent equal submissions recover one receipt, different content cannot overwrite it', async () => {
  const prepared = await manage(await appointment()), body = payload()
  const results = await Promise.all([receive(prepared.credential, body), receive(prepared.credential, body)])
  expect(results[0]).toEqual(results[1])
  await expect(receive(prepared.credential, { ...body, clinicalAnswers: { fixtureQuestion: { value: 'no', detail: null } } })).rejects.toThrow('INTAKE_UNAVAILABLE')
})
it.each(['cancelled', 'no_show'])('revokes pending requests when agenda changes to %s', async state => {
  const apt = await appointment(), prepared = await manage(apt)
  await db.query('update public.appointments set status=$1 where id=$2', [state, apt])
  expect(await context(prepared.credential)).toBeNull()
  await expect(receive(prepared.credential, payload())).rejects.toThrow('INTAKE_UNAVAILABLE')
  expect((await db.query('select status from public.patient_intake_requests where id=$1', [prepared.requestId])).rows).toEqual([{ status: 'revoked' }])
})
it('confirmation preserves the QR, but rescheduling and reactivation cannot revive an old token', async () => {
  const apt = await appointment(), prepared = await manage(apt)
  await db.query("update public.appointments set status='confirmed' where id=$1", [apt])
  expect(await context(prepared.credential)).not.toBeNull()
  await db.query("update public.appointments set starts_at=starts_at+interval '1 second',ends_at=ends_at+interval '1 second' where id=$1", [apt])
  expect(await context(prepared.credential)).toBeNull()
})
it('does not grant reception, other dentist or inactive members preparation rights', async () => {
  const apt = await appointment()
  for (const actor of [ID.reception, ID.dentistB]) await expect(manage(apt, 'prepare', undefined, undefined, actor)).rejects.toThrow('INTAKE_FORBIDDEN')
  await db.query('update public.clinic_members set active=false where user_id=$1', [ID.dentistA])
  try { await expect(manage(apt)).rejects.toThrow('INTAKE_FORBIDDEN') }
  finally { await db.query('update public.clinic_members set active=true where user_id=$1', [ID.dentistA]) }
})
it('returns only an administrative indicator to reception, and no data to another dentist', async () => {
  const apt = await appointment(), prepared = await manage(apt)
  await receive(prepared.credential, payload())
  const status = await as(db, { uid: ID.reception }, tx => tx.query('select public.intake_wait($1) status', [apt]))
  expect(status.rows).toEqual([{ status: { formStatus: 'received' } }])
  await expect(as(db, { uid: ID.dentistB }, tx => tx.query('select public.intake_wait($1)', [apt]))).rejects.toThrow('INTAKE_FORBIDDEN')
})
it('limits the private declaration to the assigned dentist or administrator and the matching appointment', async () => {
  const apt = await appointment(), prepared = await manage(apt), body = payload()
  await receive(prepared.credential, body)
  const submission = (await db.query<{ id: string }>('select id from public.patient_intake_submissions where request_id=$1', [prepared.requestId])).rows[0].id
  const get = (actor: string, a = apt, s = submission) => as(db, { uid: actor }, tx => tx.query<{ data: Record<string, unknown> }>('select public.intake_review_context($1,$2) data', [a, s]))
  const value = (await get(ID.dentistA)).rows[0].data
  expect(value).toMatchObject({ submissionId: submission, formVersion: 'fixture-operations', identity: body.identification, answers: body.clinicalAnswers, reviewVersion: 0, reviewOutcome: null })
  expect(JSON.stringify(value)).not.toContain(prepared.credential)
  expect((await get(ID.admin)).rows[0].data).toMatchObject({ submissionId: submission })
  await expect(get(ID.reception)).rejects.toThrow('INTAKE_FORBIDDEN')
  await expect(get(ID.dentistB)).rejects.toThrow('INTAKE_FORBIDDEN')
  await expect(get(ID.dentistA, await appointment())).rejects.toThrow('INTAKE_FORBIDDEN')
  await expect(as(db, 'anon', tx => tx.query('select public.intake_review_context($1,$2)', [apt, submission]))).rejects.toThrow(/permission denied/)
})

async function reviewFixture(body: unknown = payload()) {
  const apt = await appointment(), prepared = await manage(apt)
  await receive(prepared.credential, body)
  const submission = (await db.query<{ id: string }>('select id from public.patient_intake_submissions where request_id=$1', [prepared.requestId])).rows[0].id
  const context = (await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { patientRevision: number; appointmentRevision: number; anamnesisVersion: number; reviewVersion: number } }>('select public.intake_review_context($1,$2) value', [apt, submission]))).rows[0].value
  return { apt, submission, context }
}
function resolveReview(v: Awaited<ReturnType<typeof reviewFixture>>, options: { key?: string; actor?: string; decisions?: Record<string, string>; acks?: string[]; reason?: string | null } = {}) {
  return as(db, { uid: options.actor ?? ID.dentistA }, tx => tx.query<{ value: Record<string, unknown> }>(
    "select public.intake_review_resolve($1,$2,$3,$4,$5,$6,$7,'reviewed',true,true,$8,$9,$10) value",
    [v.apt, v.submission, options.key ?? randomUUID(), v.context.patientRevision, v.context.appointmentRevision,
      v.context.anamnesisVersion, v.context.reviewVersion, options.decisions ?? { name: 'apply', birthDate: 'apply' }, options.acks ?? ['fixtureQuestion'], options.reason ?? null]))
}
it('requires explicit choices and acknowledgments, then reconciles atomically and replays the same receipt', async () => {
  const v = await reviewFixture(), key = randomUUID()
  await expect(resolveReview(v, { decisions: { name: 'apply' } })).rejects.toThrow('INTAKE_REVIEW_INVALID')
  await expect(resolveReview(v, { acks: [] })).rejects.toThrow('INTAKE_ACK_REQUIRED')
  const first = (await resolveReview(v, { key })).rows[0].value
  expect(first).toMatchObject({ submissionId: v.submission, outcome: 'reviewed', reviewVersion: 1 })
  expect((await resolveReview(v, { key })).rows[0].value).toEqual(first)
  await expect(resolveReview(v, { key, decisions: { name: 'keep', birthDate: 'keep' } })).rejects.toThrow('INTAKE_REVIEW_KEY_CONFLICT')
  const saved = (await db.query<{ full_name: string; given_names: string; family_names: string }>('select full_name,given_names,family_names from public.patients where id=$1', [patient])).rows[0]
  expect(saved).toEqual({ full_name: 'Paciente Ficticio Prueba', given_names: 'Paciente Ficticio', family_names: 'Prueba' })
  expect((await db.query('select id from public.patient_intake_reviews where submission_id=$1', [v.submission])).rows).toHaveLength(1)
  const read = () => as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { reviewCurrent: boolean } }>('select public.intake_review_context($1,$2) value', [v.apt, v.submission]))
  expect((await read()).rows[0].value.reviewCurrent).toBe(true)
  await db.query('update public.patients set address=address where id=$1', [patient])
  expect((await read()).rows[0].value.reviewCurrent).toBe(false)
})
it('does not merge or partially update a patient when the declared phone belongs to another patient', async () => {
  const body = payload(); const v = await reviewFixture({ ...body, identification: { ...body.identification, mobilePhone: '+59170001002' } })
  const before = (await db.query('select intake_revision,phone_e164 from public.patients where id=$1', [patient])).rows[0]
  await expect(resolveReview(v, { decisions: { name: 'apply', birthDate: 'apply', mobilePhone: 'apply' } })).rejects.toThrow('INTAKE_IDENTITY_CONFLICT')
  expect((await db.query('select intake_revision,phone_e164 from public.patients where id=$1', [patient])).rows[0]).toEqual(before)
  expect((await db.query('select id from public.patient_intake_reviews where submission_id=$1', [v.submission])).rows).toHaveLength(0)
  expect((await resolveReview(v, { decisions: { name: 'keep', birthDate: 'keep', mobilePhone: 'keep' } })).rows[0].value).toMatchObject({ outcome: 'reviewed' })
})
it('normalizes an unprefixed Bolivian country code once, without guessing ambiguous unprefixed numbers', async () => {
  const body=payload(), v=await reviewFixture({ ...body, identification: { ...body.identification, mobilePhone:'59171234567' } })
  await resolveReview(v,{ decisions:{ name:'keep',birthDate:'keep',mobilePhone:'apply' } })
  expect((await db.query<{phone_e164:string}>('select phone_e164 from public.patients where id=$1',[patient])).rows[0].phone_e164).toBe('+59171234567')
  const ambiguous=await reviewFixture({ ...body, identification: { ...body.identification, mobilePhone:'12025550123' } })
  await expect(resolveReview(ambiguous,{ decisions:{ name:'keep',birthDate:'keep',mobilePhone:'apply' } })).rejects.toThrow('INTAKE_PHONE_INVALID')
  expect((await db.query<{phone_e164:string}>('select phone_e164 from public.patients where id=$1',[patient])).rows[0].phone_e164).toBe('+59171234567')
})
it('normalizes validated Bolivian geographic numbers without changing their country code', async () => {
  const body=payload(), v=await reviewFixture({ ...body, identification: { ...body.identification, mobilePhone:'59122123456' } })
  await resolveReview(v,{ decisions:{ name:'keep',birthDate:'keep',mobilePhone:'apply' } })
  expect((await db.query<{phone_e164:string}>('select phone_e164 from public.patients where id=$1',[patient])).rows[0].phone_e164).toBe('+59122123456')
})
it('preserves a validated international prefix instead of defaulting it to Bolivia', async () => {
  const body=payload(), v=await reviewFixture({ ...body, identification: { ...body.identification, mobilePhone:'+12025550123' } })
  await resolveReview(v,{ decisions:{ name:'keep',birthDate:'keep',mobilePhone:'apply' } })
  expect((await db.query<{phone_e164:string}>('select phone_e164 from public.patients where id=$1',[patient])).rows[0].phone_e164).toBe('+12025550123')
})
it('preserves international prefixes and formatting consistently with phone validation', async () => {
  const samples=[['+44 20 7946 0958','+442079460958'],['0044 20 7946 0958','+442079460958'],['+34 612 34 56 78','+34612345678'],['+1 (202) 555-0123','+12025550123']]
  for(const [raw,expected] of samples){
    const parsed=parsePhoneNumberFromString(raw,'BO');expect(parsed?.isValid()).toBe(true);expect(parsed?.number).toBe(expected)
    const body=payload(),v=await reviewFixture({...body,identification:{...body.identification,mobilePhone:raw}})
    await resolveReview(v,{decisions:{name:'keep',birthDate:'keep',mobilePhone:'apply'}})
    expect((await db.query<{phone_e164:string}>('select phone_e164 from public.patients where id=$1',[patient])).rows[0].phone_e164).toBe(expected)
  }
})
it('keeps residence, zone and address distinct when applying a declared residence', async () => {
  const body=payload(), v=await reviewFixture({ ...body, identification: { ...body.identification, residence:'Residencia ficticia',address:'Dirección ficticia' } })
  const before=(await db.query<{zone:string|null}>('select zone from public.patients where id=$1',[patient])).rows[0].zone
  await resolveReview(v,{ decisions:{ name:'keep',birthDate:'keep',residence:'apply',address:'apply' } })
  const current=(await db.query('select zone,residence,address from public.patients where id=$1',[patient])).rows[0]
  expect(current).toEqual({zone:before,residence:'Residencia ficticia',address:'Dirección ficticia'})
  const context=(await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{patient:{residence:string}}}>('select public.intake_review_context($1,$2) value',[v.apt,v.submission]))).rows[0].value
  expect(context.patient.residence).toBe('Residencia ficticia')
})
it('rejects stale patient state and requires a reason for administrative intervention', async () => {
  const v = await reviewFixture()
  await expect(resolveReview(v, { actor: ID.admin })).rejects.toThrow('INTAKE_REASON_REQUIRED')
  await expect(resolveReview(v, { actor: ID.reception, reason: 'Fixture' })).rejects.toThrow('INTAKE_FORBIDDEN')
  await db.query('update public.patients set address=address where id=$1', [patient])
  await expect(resolveReview(v)).rejects.toThrow('INTAKE_REVIEW_CONFLICT')
})
it('requires explicit reconfirmation of a received declaration after rescheduling', async () => {
  const v = await reviewFixture()
  await resolveReview(v, { decisions: { name: 'keep', birthDate: 'keep' } })
  await db.query("update public.appointments set starts_at=starts_at+interval '7 days',ends_at=ends_at+interval '7 days' where id=$1", [v.apt])
  const context = (await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: typeof v.context & { requiresReconfirmation: boolean } }>('select public.intake_review_context($1,$2) value', [v.apt, v.submission]))).rows[0].value
  expect(context.requiresReconfirmation).toBe(true)
  const updated = { ...v, context }
  await expect(resolveReview(updated)).rejects.toThrow('INTAKE_REVIEW_CONFLICT')
  const result = await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { outcome: string } }>(
    "select public.intake_review_resolve($1,$2,$3,$4,$5,$6,$7,'reconfirmed',true,true,$8,$9,null) value",
    [v.apt, v.submission, randomUUID(), context.patientRevision, context.appointmentRevision, context.anamnesisVersion, context.reviewVersion,
      { name: 'keep', birthDate: 'keep' }, ['fixtureQuestion']]))
  expect(result.rows[0].value.outcome).toBe('reconfirmed')
  const after = (await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { reviewCurrent: boolean } }>('select public.intake_review_context($1,$2) value', [v.apt, v.submission]))).rows[0].value
  expect(after.reviewCurrent).toBe(true)
})
it('reconfirms a received but not yet reviewed declaration after rescheduling without fabricating prior review', async () => {
  const v = await reviewFixture()
  await db.query("update public.appointments set starts_at=starts_at+interval '8 days',ends_at=ends_at+interval '8 days' where id=$1", [v.apt])
  const c = (await as(db, { uid: ID.dentistA }, tx => tx.query<{ value: typeof v.context & { requiresReconfirmation: boolean } }>('select public.intake_review_context($1,$2) value', [v.apt,v.submission]))).rows[0].value
  expect(c.requiresReconfirmation).toBe(true); expect(c.reviewVersion).toBe(0)
  const call = (confirmed: boolean) => as(db, { uid: ID.dentistA }, tx => tx.query<{ value: { outcome: string; reviewVersion: number } }>(
    "select public.intake_review_resolve($1,$2,$3,$4,$5,$6,$7,'reconfirmed',$8,true,$9,$10,null) value",
    [v.apt,v.submission,randomUUID(),c.patientRevision,c.appointmentRevision,c.anamnesisVersion,c.reviewVersion,confirmed,{ name:'keep',birthDate:'keep' },['fixtureQuestion']]))
  await expect(call(false)).rejects.toThrow('INTAKE_REVIEW_INVALID')
  expect((await call(true)).rows[0].value).toMatchObject({ outcome:'reconfirmed',reviewVersion:1 })
  expect((await db.query('select outcome,version from public.patient_intake_reviews where submission_id=$1',[v.submission])).rows).toEqual([{ outcome:'reconfirmed',version:1 }])
})
it('uses shared counters for 10/token and 60/IP, independent of authenticated polling', async () => {
  const ip = digest(randomUUID()), token = digest(randomUUID())
  const attempt = (t: Uint8Array) => as(db, 'service', async tx => (await tx.query<{ allowed: boolean }>('select public.intake_rate($1,$2,10,60) allowed', [t, ip])).rows[0].allowed)
  for (let i = 0; i < 10; i++) expect(await attempt(token)).toBe(true)
  expect(await attempt(token)).toBe(false)
  // 49 additional patients plus the original 11 attempts share this same IP.
  for (let i = 0; i < 49; i++) expect(await attempt(digest(randomUUID()))).toBe(true)
  expect(await attempt(digest(randomUUID()))).toBe(false)
  const apt = await appointment()
  for (let i = 0; i < 65; i++) await as(db, { uid: ID.dentistA }, tx => tx.query('select public.intake_wait($1)', [apt]))
})
it('rolls back declarations, acceptance, anamnesis and consumption if an intermediate database write fails', async () => {
  const prepared = await manage(await appointment())
  await db.exec(`create function intake_private.fixture_failure() returns trigger language plpgsql as $$begin raise exception 'FIXTURE_FAILURE'; end$$;
    create trigger fixture_failure after insert on public.patient_intake_acceptances for each row execute function intake_private.fixture_failure();`)
  try { await expect(receive(prepared.credential, payload())).rejects.toThrow('INTAKE_STORAGE_FAILURE') }
  finally { await db.exec('drop trigger fixture_failure on public.patient_intake_acceptances; drop function intake_private.fixture_failure()') }
  expect((await db.query('select id from public.patient_intake_submissions where request_id=$1', [prepared.requestId])).rows).toHaveLength(0)
  expect((await db.query('select status from public.patient_intake_requests where id=$1', [prepared.requestId])).rows).toEqual([{ status: 'pending' }])
})
it('does not expose the new RPCs or private counters to anonymous users', async () => {
  expect((await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'intake_%' and has_function_privilege('anon',p.oid,'EXECUTE')`)).rows).toHaveLength(0)
  await expect(as(db, 'anon', tx => tx.query('select public.intake_wait($1)', [randomUUID()]))).rejects.toThrow(/permission denied/)
  await expect(as(db, { uid: ID.dentistA }, tx => tx.query('select public.intake_receive($1,$2,true)', [digest('fixture'), payload()]))).rejects.toThrow(/permission denied/)
})
it('rejects the exact deadline for both expiry and the 24 hour acknowledgment window', async () => {
  const result = await db.query(`select intake_private.before_deadline('2026-11-25T00:00:00Z','2026-11-24T23:59:59.999999Z') as before,
    intake_private.before_deadline('2026-11-25T00:00:00Z','2026-11-25T00:00:00Z') as exact,
    intake_private.before_deadline('2026-11-25T00:00:00Z','2026-11-25T00:00:00.000001Z') as after`)
  expect(result.rows).toEqual([{ before:true, exact:false, after:false }])
})


it('aplica nombres Unicode con la misma normalizacion que la busqueda sin confiar en el cliente',async()=>{
  for(const givenNames of ['Cafe\u1ab0','Jos\u00e9','\u039f\u03a3','\u0915\u093f','\u1c89']) {
    const body=payload(), familyNames='Ficticio'
    const declaration={...body,identification:{...body.identification,givenNames,familyNames},acceptance:{...body.acceptance,signer:{givenNames,familyNames}}}
    const v=await reviewFixture(declaration),key=randomUUID(),decisions={name:'apply',birthDate:'keep'},acks=['fixtureQuestion']
    const source=await as(db,{uid:ID.dentistA},tx=>tx.query<{value:{givenNames:string;familyNames:string}}>('select public.intake_name_projection_source($1,$2) value',[v.apt,v.submission]))
    expect(source.rows[0].value).toEqual({givenNames,familyNames})
    await expect(as(db,{uid:ID.reception},tx=>tx.query('select public.intake_name_projection_source($1,$2)',[v.apt,v.submission]))).rejects.toThrow('INTAKE_FORBIDDEN')
    await expect(as(db,{uid:ID.dentistB},tx=>tx.query('select public.intake_name_projection_source($1,$2)',[v.apt,v.submission]))).rejects.toThrow('INTAKE_FORBIDDEN')
    const args=[v.apt,v.submission,key,v.context.patientRevision,v.context.appointmentRevision,v.context.anamnesisVersion,v.context.reviewVersion,decisions,acks,null]
    const original="select public.intake_review_resolve($1,$2,$3,$4,$5,$6,$7,'reviewed',true,true,$8,$9,$10)"
    await expect(as(db,{uid:ID.dentistA},tx=>tx.query(original,args))).rejects.toThrow('INTAKE_NORMALIZATION_SERVER_REQUIRED')
    const normalized=normalizeName(`${givenNames} ${familyNames}`)
    const sql="select public.intake_review_resolve_server($1,$2,$3,$4,$5,$6,$7,'reviewed',true,true,$8,$9,$10,$11,$12) value"
    const call=(actor:string)=>as(db,'service',tx=>tx.query<{value:Record<string,unknown>}>(sql,[...args,normalized,actor]))
    await expect(as(db,{uid:ID.dentistA},tx=>tx.query(sql,[...args,normalized,ID.dentistA]))).rejects.toThrow(/permission denied/)
    await expect(call(ID.dentistB)).rejects.toThrow('INTAKE_FORBIDDEN')
    const first=(await call(ID.dentistA)).rows[0].value;expect((await call(ID.dentistA)).rows[0].value).toEqual(first)
    expect((await db.query('select reviewed_by from public.patient_intake_reviews where id=$1',[first.reviewId])).rows).toEqual([{reviewed_by:ID.dentistA}])
    await as(db,'service',async tx=>{
      await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({role:'service_role'})])
      await tx.query(sql,[...args,normalized,ID.dentistA])
      const claims=(await tx.query<{claims:string}>('select current_setting($1,true) claims',['request.jwt.claims'])).rows[0].claims
      expect(JSON.parse(claims)).toEqual({role:'service_role'})
    })
    const stored=(await db.query<{full_name:string;normalized_name:string}>('select full_name,normalized_name from public.patients where id=$1',[patient])).rows[0]
    expect(stored.full_name).toBe(`${givenNames} ${familyNames}`);expect(stored.normalized_name).toBe(normalizeName(stored.full_name))
  }
})
