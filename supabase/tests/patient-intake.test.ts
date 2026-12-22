import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ID, as, createDb, rows, type Db } from './harness'

const migration = '20261125003653_patient_initial_intake_schema.sql'
const patient = '00000000-0000-4000-8000-000000000101'
const otherPatient = '00000000-0000-4000-8000-000000000105'
const tables = ['patient_intake_form_versions', 'patient_intake_requests', 'patient_intake_submissions',
  'patient_intake_acceptances', 'patient_intake_reviews', 'clinical_edit_guards']
let db: Db
let form: string

async function formFixture(database: Db) {
  return (await database.query<{ id: string }>(`insert into public.patient_intake_form_versions
    (clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
    values ($1,$2,'{"clinicalFields":{"fixtureQuestion":{"type":"answer","allowNotApplicable":false}}}',
      'fixture-only','FICTICIO: prueba de integridad, sin validez jurídica',
      sha256(convert_to('FICTICIO: prueba de integridad, sin validez jurídica','UTF8')),$3) returning id`,
  [ID.clinic, randomUUID(), ID.admin])).rows[0].id
}

async function requestFixture(database = db, overrides: { patientId?: string; author?: string; formId?: string } = {}) {
  const appointment = randomUUID()
  const p = overrides.patientId ?? patient
  const dentist = p === otherPatient ? ID.dentistB : ID.dentistA
  // Direct privileged SQL only in a fictional test DB; scheduling availability belongs to existing RPC tests.
  const offset = (await database.query<{ count: number }>('select count(*)::int as count from public.appointments')).rows[0].count
  await database.query(`insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
    values($1,$2,$3,$4,'00000000-0000-4000-8000-0000000000b1',
      ((now() at time zone 'America/La_Paz')::date + time '00:00') at time zone 'America/La_Paz' + $5 * interval '2 minutes',
      ((now() at time zone 'America/La_Paz')::date + time '00:00') at time zone 'America/La_Paz' + ($5 * interval '2 minutes') + interval '1 minute','scheduled')`,
  [appointment, ID.clinic, p, dentist, offset])
  return (await database.query<{ id: string }>(`insert into public.patient_intake_requests
    (clinic_id,patient_id,appointment_id,dentist_id,form_version_id,token_hash,appointment_snapshot,patient_updated_at,created_by)
    values($1,$2,$3,$4,$5,sha256(convert_to($6,'UTF8')),'{}',now(),$7) returning id`,
  [ID.clinic, p, appointment, dentist, overrides.formId ?? form, randomUUID(), overrides.author ?? dentist])).rows[0].id
}

type BundleOptions = {
  birthDate?: string; representative?: Record<string, unknown>; answers?: unknown;
  omit?: 'acceptance' | 'anamnesis' | 'consumption'; acceptanceText?: string; signerRole?: string;
  formId?: string; patientId?: string
}
async function bundle(requestId: string, options: BundleOptions = {}, database = db) {
  const submission = randomUUID(), anamnesis = randomUUID(), acceptance = randomUUID()
  const p = options.patientId ?? patient
  const f = options.formId ?? form
  const birth = options.birthDate ?? '1990-04-12'
  const representative = options.representative ?? null
  const answers = options.answers ?? { fixtureQuestion: { value: 'unknown', detail: null } }
  const payload = { identification: { givenNames: 'Nombre Ficticio', familyNames: 'Apellido', birthDate: birth }, clinicalAnswers: answers }
  await database.transaction(async tx => {
    await tx.query(`insert into public.patient_intake_submissions(id,clinic_id,patient_id,request_id,form_version_id,anamnesis_id,acceptance_id,
      submission_key,payload_hash,original_payload,given_names,family_names,birth_date,identification,representative,age_years,age_reference_date)
      values($1,$2,$3,$4,$5,$6,$7,$8,sha256(convert_to($9::jsonb::text,'UTF8')),$9::jsonb,
        'Nombre Ficticio','Apellido',$10,'{}',$11,
        extract(year from age((now() at time zone 'America/La_Paz')::date,$10::date)),(now() at time zone 'America/La_Paz')::date)`,
    [submission, ID.clinic, p, requestId, f, anamnesis, acceptance, randomUUID(), JSON.stringify(payload), birth, representative])
    if (options.omit !== 'anamnesis') await tx.query(`insert into public.anamnesis_versions
      (id,clinic_id,patient_id,source,submitted_by,intake_submission_id,declared_answers)
      values($1,$2,$3,'patient_intake',null,$4,$5)`, [anamnesis, ID.clinic, p, submission, answers])
    if (options.omit !== 'acceptance') {
      const signer = representative ?? { givenNames: 'Nombre Ficticio', familyNames: 'Apellido' }
      await tx.query(`insert into public.patient_intake_acceptances(id,submission_id,patient_id,clinic_id,form_version_id,
        acceptance_version,accepted,accepted_text,accepted_text_hash,mechanism,signer_role,signer,accepted_payload_hash,accepted_at)
        select $1,s.id,s.patient_id,s.clinic_id,s.form_version_id,f.acceptance_version,true,
          coalesce($3,f.acceptance_text),f.acceptance_hash,'explicit_button_v1',$4,$5,s.payload_hash,s.received_at
        from public.patient_intake_submissions s join public.patient_intake_form_versions f on f.id=s.form_version_id where s.id=$2`,
      [acceptance, submission, options.acceptanceText ?? null, options.signerRole ?? (representative ? 'representative' : 'patient'), signer])
    }
    if (options.omit !== 'consumption') await tx.query(`update public.patient_intake_requests set status='consumed',consumed_at=(select received_at from public.patient_intake_submissions where request_id=$1) where id=$1`, [requestId])
  })
  return { submission, anamnesis, acceptance }
}

async function review(submission: string, author = ID.dentistA as string, reason: string | null = null, expected?: number) {
  const previous = expected ?? (await db.query<{ version: number }>('select coalesce(max(version),0) as version from public.patient_intake_reviews where submission_id=$1', [submission])).rows[0].version
  return db.query(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,
    answers_reviewed,patient_updated_at,patient_revision,appointment_snapshot,reviewed_by,intervention_reason,previous_version)
    values($1,$2,$3,'reviewed',true,true,(select updated_at from public.patients where id=$2),
      (select intake_revision from public.patients where id=$2),'{}',$4,$5,$6) returning version`, [ID.clinic, patient, submission, author, reason, previous])
}

beforeAll(async () => { db = await createDb(); form = await formFixture(db) })
afterAll(async () => { await db?.close() })

describe('initial intake storage and integrity', () => {
  it('rebuilds empty schema, preserves the seed and contains no live definition', async () => {
    expect((await db.query('select id from public.patients')).rows).toHaveLength(12)
    expect((await db.query('select id from public.patient_intake_form_versions where publication_ready')).rows).toHaveLength(0)
  })
  it('preparing only creates a 30 minute request and never changes patient identity or opens care', async () => {
    const before = (await db.query('select to_jsonb(p) as data from public.patients p where id=$1', [patient])).rows
    const count = (await db.query('select count(*) from public.clinical_sessions')).rows
    const id = await requestFixture()
    expect((await db.query(`select expires_at-created_at=interval '30 minutes' as valid from public.patient_intake_requests where id=$1`, [id])).rows).toEqual([{ valid: true }])
    expect((await db.query('select to_jsonb(p) as data from public.patients p where id=$1', [patient])).rows).toEqual(before)
    expect((await db.query('select count(*) from public.clinical_sessions')).rows).toEqual(count)
  })
  it('requires the appointment patient/dentist/clinic and prevents reception from authoring requests', async () => {
    await expect(requestFixture(db, { author: ID.reception })).rejects.toThrow('FORBIDDEN_INTAKE_AUTHOR')
  })
  it('enforces one pending request per appointment and an explicit revoked predecessor for regeneration', async () => {
    const id = await requestFixture()
    const copy = () => db.query(`insert into public.patient_intake_requests(clinic_id,patient_id,appointment_id,dentist_id,form_version_id,
      token_hash,appointment_snapshot,patient_updated_at,created_by,replaces_request_id,reason)
      select clinic_id,patient_id,appointment_id,dentist_id,form_version_id,sha256(convert_to($2,'UTF8')),
        appointment_snapshot,patient_updated_at,created_by,id,'Regeneración ficticia' from public.patient_intake_requests where id=$1 returning id`, [id, randomUUID()])
    await expect(copy()).rejects.toThrow('INVALID_REPLACEMENT')
    await db.query(`update public.patient_intake_requests set status='revoked',revoked_at=now(),reason='Regenerar fixture' where id=$1`, [id])
    expect((await copy()).rows).toHaveLength(1)
    await expect(copy()).rejects.toThrow(/unique/)
  })
  it('stores declaration, acceptance and anamnesis together without attributing the patient answers to staff', async () => {
    const id = await requestFixture()
    const saved = await bundle(id)
    const av = (await db.query(`select source,submitted_by,declared_answers from public.anamnesis_versions where id=$1`, [saved.anamnesis])).rows[0]
    expect(av).toMatchObject({ source: 'patient_intake', submitted_by: null, declared_answers: { fixtureQuestion: { value: 'unknown', detail: null } } })
    expect((await db.query('select status from public.patient_intake_requests where id=$1', [id])).rows).toEqual([{ status: 'consumed' }])
  })
  it.each(['acceptance', 'anamnesis', 'consumption'] as const)('rolls back the entire submission if %s is missing', async omit => {
    const id = await requestFixture()
    await expect(bundle(id, { omit })).rejects.toThrow()
    expect((await db.query('select id from public.patient_intake_submissions where request_id=$1', [id])).rows).toHaveLength(0)
    expect((await db.query('select status from public.patient_intake_requests where id=$1', [id])).rows).toEqual([{ status: 'pending' }])
  })
  it('allows only one submission per request even for repeated writers', async () => {
    const id = await requestFixture()
    const outcomes = await Promise.allSettled([bundle(id), bundle(id)])
    expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await db.query('select id from public.patient_intake_submissions where request_id=$1', [id])).rows).toHaveLength(1)
  })
  it.each([{}, { fixtureQuestion: { value: null } }, { fixtureQuestion: { value: 'not_applicable' } }])('rejects absent/null or inapplicable closed answers: %j', async answers => {
    await expect(bundle(await requestFixture(), { answers })).rejects.toThrow('EXPLICIT_ANSWER_REQUIRED')
  })
  it('preserves no and unknown distinctly and does not demand invented details', async () => {
    for (const value of ['yes', 'no', 'unknown']) {
      const saved = await bundle(await requestFixture(), { answers: { fixtureQuestion: { value, detail: null } } })
      expect((await db.query<{ declared_answers: unknown }>('select declared_answers from public.anamnesis_versions where id=$1', [saved.anamnesis])).rows[0].declared_answers).toEqual({ fixtureQuestion: { value, detail: null } })
    }
  })
  it('requires representative data for minors and checks who accepted', async () => {
    await expect(bundle(await requestFixture(), { birthDate: '2020-01-01' })).rejects.toThrow('REPRESENTATIVE_REQUIRED')
    const representative = { givenNames: 'Tutor Ficticio', familyNames: 'Apellido', relationship: 'tutor' }
    await bundle(await requestFixture(), { birthDate: '2020-01-01', representative })
    await expect(bundle(await requestFixture(), { birthDate: '2020-01-01', representative, signerRole: 'patient' })).rejects.toThrow('INVALID_SIGNER')
  })
  it('requires a reason for an adult representative', async () => {
    await expect(bundle(await requestFixture(), { representative: { givenNames: 'Tutor', familyNames: 'Ficticio', relationship: 'familiar' } })).rejects.toThrow('INVALID_REPRESENTATIVE')
  })
  it('rejects another patient in the same request instead of moving or merging records', async () => {
    await expect(bundle(await requestFixture(), { patientId: otherPatient })).rejects.toThrow(/foreign key/)
  })
  it('compares appointment snapshots in UTC even if connections use different timezones', async () => {
    const id = await requestFixture()
    await db.exec("set timezone='America/La_Paz'")
    try { await bundle(id) } finally { await db.exec("set timezone='UTC'") }
  })
  it('rejects a changed acceptance text or another form version', async () => {
    await expect(bundle(await requestFixture(), { acceptanceText: 'Texto alterado' })).rejects.toThrow('ACCEPTANCE_MISMATCH')
    await expect(bundle(await requestFixture(), { formId: await formFixture(db) })).rejects.toThrow('FORM_UNAVAILABLE')
  })
  it('does not accept a revoked request, or one whose appointment was cancelled or rescheduled', async () => {
    const revoked = await requestFixture()
    await db.query(`update public.patient_intake_requests set status='revoked',revoked_at=now(),reason='fixture revoke' where id=$1`, [revoked])
    await expect(bundle(revoked)).rejects.toThrow('FORM_UNAVAILABLE')
    for (const change of ["status='cancelled'", "starts_at=starts_at+interval '1 second',ends_at=ends_at+interval '1 second'"]) {
      const id = await requestFixture()
      await db.query(`update public.appointments set ${change} where id=(select appointment_id from public.patient_intake_requests where id=$1)`, [id])
      await expect(bundle(id)).rejects.toThrow('FORM_UNAVAILABLE')
    }
  })
  it('rejects an expired request without relying on a cleanup worker', async () => {
    const id = await requestFixture()
    // Privileged fixture only: place a request in the past without waiting thirty minutes.
    await db.transaction(async tx => {
      await tx.exec('alter table public.patient_intake_requests disable trigger intake_validate')
      await tx.query(`update public.patient_intake_requests set created_at=now()-interval '31 minutes',expires_at=now()-interval '1 minute' where id=$1`, [id])
      await tx.exec('set constraints all immediate')
      await tx.exec('alter table public.patient_intake_requests enable trigger intake_validate')
    })
    await expect(bundle(id)).rejects.toThrow('FORM_UNAVAILABLE')
  })
  it('keeps originals immutable and reviews append-only with real authors and admin reasons', async () => {
    const saved = await bundle(await requestFixture())
    await expect(db.query('update public.patient_intake_submissions set given_names=$1 where id=$2', ['Otro', saved.submission])).rejects.toThrow('IMMUTABLE_INTAKE_RECORD')
    await expect(db.query('update public.anamnesis_versions set declared_answers=$1 where id=$2', [{}, saved.anamnesis])).rejects.toThrow('IMMUTABLE_INTAKE_ANAMNESIS')
    await expect(review(saved.submission, ID.dentistB)).rejects.toThrow('FORBIDDEN_REVIEWER')
    await expect(review(saved.submission, ID.admin)).rejects.toThrow('ADMIN_REASON_REQUIRED')
    expect((await review(saved.submission)).rows).toEqual([{ version: 1 }])
    expect((await review(saved.submission, ID.admin, 'Sustitución ficticia documentada')).rows).toEqual([{ version: 2 }])
    await expect(review(saved.submission, ID.dentistA, null, 1)).rejects.toThrow('REVIEW_REVISION_CONFLICT')
  })
  it('increments anamnesis versions without duplicate sequence numbers under competing inserts', async () => {
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => db.query<{ version: number }>(`insert into public.anamnesis_versions(clinic_id,patient_id,notes) values($1,$2,'fixture') returning version`, [ID.clinic, patient])))
    const versions = outcomes.map(r => r.rows[0].version)
    expect(new Set(versions).size).toBe(6)
  })
  it('rejects a stale patient revision and records reconfirmation after rescheduling without replacing the declaration', async () => {
    const id = await requestFixture()
    const saved = await bundle(id)
    await review(saved.submission)
    await expect(db.query(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,
      answers_reviewed,patient_updated_at,appointment_snapshot,reviewed_by,previous_version)
      values($1,$2,$3,'reviewed',true,true,'2000-01-01','{}',$4,1)`, [ID.clinic, patient, saved.submission, ID.dentistA])).rejects.toThrow('PATIENT_REVISION_CONFLICT')
    await db.query(`update public.appointments set starts_at=starts_at+interval '1 second',ends_at=ends_at+interval '1 second'
      where id=(select appointment_id from public.patient_intake_requests where id=$1)`, [id])
    await db.query(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,
      answers_reviewed,patient_updated_at,appointment_snapshot,reviewed_by,previous_version)
      values($1,$2,$3,'reconfirmed',true,true,(select updated_at from public.patients where id=$2),'{}',$4,1)`, [ID.clinic, patient, saved.submission, ID.dentistA])
    expect((await db.query('select outcome,version from public.patient_intake_reviews where submission_id=$1 order by version', [saved.submission])).rows)
      .toEqual([{ outcome: 'reviewed', version: 1 }, { outcome: 'reconfirmed', version: 2 }])
    expect((await db.query('select id from public.patient_intake_submissions where request_id=$1', [id])).rows).toHaveLength(1)
  })
  it('does not copy answers, names or acceptance text into the new technical audit records', async () => {
    const saved = await bundle(await requestFixture())
    const audit = (await db.query('select "before","after" from public.audit_log where entity_id=any($1::uuid[])', [[saved.submission, saved.anamnesis, saved.acceptance]])).rows
    expect(audit.length).toBeGreaterThan(0)
    expect(JSON.stringify(audit)).not.toMatch(/Nombre Ficticio|fixtureQuestion|sin validez/)
  })
  it('increments an opaque patient revision even for two updates with the same transaction timestamp', async () => {
    await db.transaction(async tx => {
      const first = (await tx.query<{ intake_revision: number; updated_at: string }>('update public.patients set address=address where id=$1 returning intake_revision,updated_at', [patient])).rows[0]
      const second = (await tx.query<{ intake_revision: number; updated_at: string }>('update public.patients set address=address where id=$1 returning intake_revision,updated_at', [patient])).rows[0]
      expect(Number(second.intake_revision)).toBe(Number(first.intake_revision) + 1)
      expect(second.updated_at).toEqual(first.updated_at)
    })
  })
  it('blocks close for an abandoned editor until explicit audited resolution and rejects late mutations', async () => {
    const session = randomUUID(), guard = randomUUID()
    await db.query(`insert into public.clinical_sessions(id,clinic_id,patient_id,title,created_by) values($1,$2,$3,'Sesión ficticia',$4)`, [session, ID.clinic, patient, ID.dentistA])
    await db.query(`insert into public.clinical_edit_guards(id,clinic_id,patient_id,session_id,editor_id,actor_id,base_revision)
      values($1,$2,$3,$4,$5,$6,1)`, [guard, ID.clinic, patient, session, randomUUID(), ID.dentistA])
    await expect(db.query(`update public.clinical_sessions set status='closed' where id=$1`, [session])).rejects.toThrow('EDITOR_UNRESOLVED')
    await db.query(`update public.clinical_edit_guards set state='uncertain',operation_key=$2 where id=$1`, [guard, randomUUID()])
    await expect(db.query(`update public.clinical_sessions set status='closed' where id=$1`, [session])).rejects.toThrow('EDITOR_UNRESOLVED')
    await expect(db.query(`update public.clinical_edit_guards set state='resolved',resolved_at=now(),resolved_by=$2,resolution='abandoned' where id=$1`, [guard, ID.admin])).rejects.toThrow()
    await db.query(`update public.clinical_edit_guards set state='resolved',resolved_at=now(),resolved_by=$2,resolution='abandoned',
      abandonment_acknowledged=true,resolution_reason='Advertencia aceptada; operación ficticia comprobada' where id=$1`, [guard, ID.admin])
    expect((await db.query('select generation,state from public.clinical_edit_guards where id=$1', [guard])).rows).toEqual([{ generation: 2, state: 'resolved' }])
    await expect(db.query(`update public.clinical_edit_guards set state='saving',generation=1 where id=$1`, [guard])).rejects.toThrow('INVALID_EDITOR_TRANSITION')
    await db.query(`update public.clinical_sessions set status='closed' where id=$1`, [session])
    expect((await db.query(`select "after"->>'resolvedBy' as actor from public.audit_log where entity_id=$1 and "after"->>'state'='resolved'`, [guard])).rows).toEqual([{ actor: ID.admin }])
  })
})

describe('access boundaries and upgrade', () => {
  it('denies anonymous direct access and authenticated writes; only clinical readers can read evidence', async () => {
    const saved = await bundle(await requestFixture())
    for (const table of tables) {
      const privileges = (await db.query(`select has_table_privilege('anon',$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as anon,
        has_table_privilege('authenticated',$1,'INSERT,UPDATE,DELETE,TRUNCATE') as staff`, [`public.${table}`])).rows
      expect(privileges).toEqual([{ anon: false, staff: false }])
      await expect(rows(db, 'anon', `select * from public.${table}`)).rejects.toThrow(/permission denied/)
    }
    expect(await rows(db, { uid: ID.dentistA }, 'select id from public.patient_intake_submissions where id=$1', [saved.submission])).toHaveLength(1)
    expect(await rows(db, { uid: ID.reception }, 'select id from public.patient_intake_submissions')).toHaveLength(0)
    expect(await rows(db, { uid: ID.dentistB }, 'select id from public.patient_intake_submissions where id=$1', [saved.submission])).toHaveLength(0)
    const foreignClinic = randomUUID()
    await db.query(`insert into public.clinics(id,slug,name) values($1,$2,'Clínica ficticia ajena')`, [foreignClinic, `test-${foreignClinic.slice(0,8)}`])
    const other = randomUUID()
    await db.query(`insert into public.patients(id,clinic_id,full_name) values($1,$2,'Paciente Ficticio Ajeno')`, [other, foreignClinic])
    // Cross-clinic relationship rejected even when the writer is a trusted service.
    await expect(bundle(await requestFixture(), { patientId: other })).rejects.toThrow(/foreign key/)
    await db.query(`update public.clinic_members set active=false where clinic_id=$1 and user_id=$2`, [ID.clinic, ID.dentistA])
    try {
      expect(await rows(db, { uid: ID.dentistA }, 'select id from public.patient_intake_submissions where id=$1', [saved.submission])).toHaveLength(0)
    } finally { await db.query(`update public.clinic_members set active=true where clinic_id=$1 and user_id=$2`, [ID.clinic, ID.dentistA]) }
    expect((await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='intake_private' and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))`)).rows).toHaveLength(0)
    await expect(as(db, { uid: ID.dentistA }, tx => tx.query('update public.patient_intake_requests set status=$1', ['revoked']))).rejects.toThrow(/permission denied/)
  })
  it('upgrades a fictional legacy database without changing data, contact index or old grants', async () => {
    const legacy = await createDb({ through: '20261118043919_clinical_assessment_record.sql' })
    try {
      await legacy.query(`insert into public.anamnesis_versions(clinic_id,patient_id,notes) values($1,$2,'Histórico ficticio')`, [ID.clinic, patient])
      const snapshot = async () => (await legacy.query(`select
        (select jsonb_agg(to_jsonb(p)-array['intake_revision','given_names','family_names','identity_document','marital_status','occupation','landline_phone'] order by id) from public.patients p) as patients,
        (select jsonb_agg(to_jsonb(a)-array['intake_submission_id','declared_answers'] order by id) from public.anamnesis_versions a) as anamnesis,
        (select indexdef from pg_indexes where indexname='patients_phone_unique') as contact_index,
        (select relacl::text from pg_class where oid='public.patients'::regclass) as grants`)).rows
      const before = await snapshot()
      await legacy.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'))
      expect(await snapshot()).toEqual(before)
      expect((await legacy.query(`select id from public.patients where given_names is not null or family_names is not null`)).rows).toHaveLength(0)
      expect((await legacy.query(`select id from public.anamnesis_versions where intake_submission_id is not null`)).rows).toHaveLength(0)
    } finally { await legacy.close() }
  })
})
