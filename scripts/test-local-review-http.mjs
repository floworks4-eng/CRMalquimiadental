import { chromium } from 'playwright'
// Real HTTP/Auth/PostgREST integration, only in the explicitly named disposable local stack.
import { spawn, spawnSync } from 'node:child_process'
import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import { mkdirSync, readdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--reuse')) throw new Error('Only --reuse is accepted; no remote destinations.')
const workdir = '.local-dev/review-fixture-http', dest = `${workdir}/supabase`, container = 'supabase_db_alquimia_review_fixture_261219'
const origin = 'http://localhost:3316', base = 'http://127.0.0.1:3316'
const adminId = '00000000-0000-4000-8000-0000000000a1', dentistId = '00000000-0000-4000-8000-0000000000a2'
const clinic = '00000000-0000-4000-8000-0000000000c1', patient = '00000000-0000-4000-8000-000000000101'
const run = (program, args, input) => {
  const result = spawnSync(program, args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) throw new Error(`Local command failed: ${program} ${args[0]}; output suppressed to protect credentials.`)
  return result.stdout
}
const cli = (...args) => run(process.execPath, ['node_modules/supabase/dist/supabase.js', ...args, '--workdir', workdir])
const q = value => "'" + String(value).replaceAll("'", "''") + "'"
const exists = spawnSync('docker', ['inspect', container], { stdio: 'ignore' }).status === 0
if (exists !== (process.argv[2] === '--reuse')) throw new Error('Use --reuse only for the dedicated existing test stack; never reset it.')
mkdirSync(`${dest}/migrations`, { recursive: true })
let config = readFileSync('supabase/config.toml', 'utf8').replace('project_id = "clinica_alquimia"', 'project_id = "alquimia_review_fixture_261219"')
for (const [a, b] of [['54321','57621'],['54322','57622'],['54320','57620'],['54323','57623'],['54324','57624'],['54325','57625'],['54326','57626'],['54327','57627'],['54329','57629'],['8083','57683']]) config = config.replaceAll(a,b)
config = config.replaceAll('http://localhost:3000', origin).replaceAll('http://127.0.0.1:3000', origin)
writeFileSync(`${dest}/config.toml`, config)
for (const file of readdirSync('supabase/migrations').filter(f => f.endsWith('.sql'))) copyFileSync(`supabase/migrations/${file}`, `${dest}/migrations/${file}`)
copyFileSync('supabase/seed.dev.sql', `${dest}/seed.dev.sql`)
console.log('Starting/checking dedicated local Auth/API stack (no remote link)...')
if (!exists) cli('start', '--exclude', 'realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor')
const inspected = JSON.parse(run('docker', ['inspect', container]))[0]
assert.equal(inspected.Config.Labels['com.supabase.cli.project'], 'alquimia_review_fixture_261219', 'Wrong local stack label')
assert.equal(inspected.State.Running, true, 'The dedicated test stack is not running')
// A new stack applies migrations on initial creation; do not reset an existing database.
const rawStatus = cli('status', '-o', 'json')
const status = JSON.parse(rawStatus.slice(rawStatus.indexOf('{'), rawStatus.lastIndexOf('}') + 1))
assert.equal(status.API_URL, 'http://127.0.0.1:57621')
const sql = statement => run('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-At', '-v', 'ON_ERROR_STOP=1'], statement).trim()
const client = createClient(status.API_URL, status.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const form = randomUUID(), formVersion = `http-fixture-${randomUUID().slice(0,8)}`
sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
  values(${q(form)},${q(clinic)},${q(formVersion)},'{"fixtureOnly":true,"clinicalFields":{"fixtureQuestion":{"type":"answer"},"fixtureDetail":{"type":"text","required":true,"when":{"field":"fixtureQuestion","values":["yes"]}}}}',
    'fixture-only','FICTICIO sin valor jurídico',sha256(convert_to('FICTICIO sin valor jurídico','UTF8')),${q(adminId)});`)
let logs = ''
const logSince=new Date().toISOString()
const privateCredentials=[]
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '3316'], {
  env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: status.API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY, NEXT_PUBLIC_SITE_URL: origin, INTAKE_LOCAL_ENABLED: '1',
    INTAKE_IP_HASH_SECRET: 'local-fixture-secret-not-used-outside-tests', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', data => { logs = (logs + data).slice(-400000) })
server.stderr.on('data', data => { logs = (logs + data).slice(-400000) })
async function login(email) {
  const cookies = new Map()
  const auth = createServerClient(status.API_URL, status.ANON_KEY, { cookies: {
    getAll: () => [...cookies].map(([name,value]) => ({ name,value })),
    setAll: values => values.forEach(({ name,value }) => cookies.set(name,value)),
  } })
  const { data, error } = await auth.auth.signInWithPassword({ email, password: 'DevOnly-Alquimia-2026!' })
  assert.equal(error, null, 'Real local Auth login failed')
  privateCredentials.push(data.session.access_token,data.session.refresh_token)
  return [...cookies].map(([key,value]) => `${key}=${value}`).join('; ')
}
async function post(path, body, { cookie, token, raw, extra } = {}) {
  return fetch(base + path, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/json',
    ...(cookie ? { cookie } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: raw ?? JSON.stringify(body) })
}
async function appointment(patientId = patient) {
  const id = randomUUID(), offset = Number(sql('select count(*) from public.appointments'))
  sql(`insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at)
    values(${q(id)},${q(clinic)},${q(patientId)},${q(dentistId)},'00000000-0000-4000-8000-0000000000b1',
      ((now() at time zone 'America/La_Paz')::date+time '00:00') at time zone 'America/La_Paz'+${offset}*interval '2 minutes',
      ((now() at time zone 'America/La_Paz')::date+time '00:01') at time zone 'America/La_Paz'+${offset}*interval '2 minutes');`)
  return id
}
const input = () => ({ submissionKey: randomUUID(), formVersion, identification: {
  givenNames: 'HTTP_PRIVACY_SENTINEL', familyNames: 'Ficticio', birthDate: '1990-01-01',
}, clinicalAnswers: { fixtureQuestion: { value: 'unknown', detail: null } }, acceptance: {
  accepted: true, acceptanceVersion: 'fixture-only', mechanism: 'explicit_button_v1', signerRole: 'patient',
  signer: { givenNames: 'HTTP_PRIVACY_SENTINEL', familyNames: 'Ficticio' },
} })
let dentist, reception, other
const prepareBody = apt => ({ action: 'prepare', appointmentId: apt, formVersionId: form, requestId: null,
  idempotencyKey: randomUUID(), expectedRevision: 0, expectedRequestRevision: null, reason: null })
async function prepare(apt) {
  const response = await post('/api/intake/manage', prepareBody(apt), { cookie: dentist })
  assert.equal(response.status, 200, 'Authenticated prepare failed')
  return response.json()
}
const psqlArgs = ['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-At','-v','ON_ERROR_STOP=1']
function concurrentSql(statement) {
  return new Promise((resolve,reject) => {
    const child = spawn('docker',psqlArgs,{stdio:['pipe','pipe','pipe']})
    child.stdout.resume(); child.stderr.resume(); child.on('error',reject); child.on('close',resolve); child.stdin.end(statement)
  })
}
async function barrier(statement) {
  const child = spawn('docker',psqlArgs,{stdio:['pipe','pipe','pipe']})
  const ended = new Promise(resolve => child.on('close',resolve))
  child.stderr.resume()
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => { child.stdin.end('rollback;\n'); reject(new Error('Local race barrier failed')) },5000)
    child.on('error',reject)
    child.stdout.on('data',data => { if(String(data).includes('INTAKE_BARRIER')) { clearTimeout(timer); resolve() } })
    child.stdin.write(`begin; ${statement}; select 'INTAKE_BARRIER';\n`)
  })
  return async (waiters) => {
    let reached = false
    try {
      for(let i=0;i<120;i++) {
        if(Number(sql("select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock'"))>=waiters) { reached=true; break }
        await new Promise(resolve => setTimeout(resolve,25))
      }
    } finally { child.stdin.end('commit;\n'); await ended }
    assert.ok(reached,'Expected independent database operations did not overlap')
  }
}
try {
  for (let attempt = 0; attempt < 120; attempt++) {
    try { if ((await fetch(base + '/api/health')).ok) break } catch {}
    if (attempt === 119) throw new Error('Local Next server failed to start; logs suppressed.')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  dentist = await login('valeria@alquimia.test'); reception = await login('paola@alquimia.test'); other = await login('sergio@alquimia.test')

  {
  const patient2 = randomUUID()
  sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patient2}','${clinic}','Segundo paciente ficticio','${dentistId}','active')`)
  const firstApt = await appointment(), secondApt = await appointment(patient2)
  const firstRequest = await prepare(firstApt), secondRequest = await prepare(secondApt)
  const browser = await chromium.launch({ channel:'chrome', headless:true })
  try {
    const contexts = await Promise.all([browser.newContext({viewport:{width:375,height:812},isMobile:true}),browser.newContext({viewport:{width:390,height:844},isMobile:true})])
    const pages = await Promise.all(contexts.map(c=>c.newPage()))
    const requests = [firstRequest,secondRequest]
    await Promise.all(pages.map(async (page,i)=>{
      page.on('pageerror', error => console.log('Browser fixture error:', error.name, error.message.replace(/[A-Za-z0-9_-]{43}/g,'[redacted]')))
      await page.goto(`${origin}/formulario-paciente#token=${requests[i].credential}`)
      await page.getByText('Identificaci\u00f3n',{exact:true}).waitFor()
      try { await page.waitForFunction(() => window.location.hash === '', null, { timeout: 8000 }) }
      catch (error) { console.log('Fixture hydration state:', await page.evaluate(() => ({ hasHash: !!location.hash, inputs: document.querySelectorAll('input').length, status: [...document.querySelectorAll('[role=alert], [role=status]')].map(n=>n.textContent) }))); throw error }
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true)
      assert.equal(await page.getByLabel('Nombres *').inputValue(),'')
      await page.getByLabel('Nombres *').fill(i ? 'Segunda' : 'Primera')
      await page.getByLabel('Apellidos *').fill('Prueba')
      await page.getByLabel('Fecha de nacimiento *').fill('1990-01-01')
      await page.getByRole('button',{name:'Siguiente'}).click()
      assert.equal(await page.getByRole('radio',{name:'No',exact:true}).isChecked(),false)
      await page.getByRole('radio').nth(2).check()
      await page.getByRole('button',{name:'Siguiente'}).click()
      await page.getByRole('checkbox',{name:/Acepto el texto/}).check()
      await page.getByRole('button',{name:'Enviar formulario'}).click()
      await page.getByText(/formulario de prueba fue recibido/).waitFor()
    }))
    assert.equal(sql(`select count(*) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id in ('${firstApt}','${secondApt}')`),'2')
    console.log('PASS mobile browser: two independent fictional patients submit, no default negative and credential fragment removed.')
  } finally { await browser.close() }
  }

  const apt = await appointment(), prepared = await prepare(apt), token = prepared.credential
  const context = await post('/api/public/intake/context', {}, { token })
  assert.equal(context.status, 200)
  const blank = await context.text()
  assert.ok(!blank.includes(patient) && !blank.includes('HTTP_PRIVACY_SENTINEL'))
  console.log('PASS real HTTP: authenticated preparation and blank public definition, no patient identifiers.')
  const body = input()
  body.identification.residence='Residencia ficticia'; body.identification.mobilePhone='59171234567'
  const oldZone=sql(`select coalesce(zone,'') from public.patients where id=${q(patient)}`)
  const responses = await Promise.all([post('/api/public/intake/submit', body, { token }), post('/api/public/intake/submit', body, { token })])
  assert.ok(responses.every(r => r.status === 200), 'Concurrent real HTTP receive failed')
  const [one,two] = await Promise.all(responses.map(r => r.json()))
  assert.deepEqual(one,two); assert.deepEqual(Object.keys(one).sort(), ['receipt','status'])
  // Deliberately discard a confirmed response and retry the exact logical operation.
  const recovered = await post('/api/public/intake/submit', body, { token })
  assert.deepEqual(await recovered.json(),one)
  assert.equal((await post('/api/public/intake/submit', { ...body, clinicalAnswers: { fixtureQuestion: { value:'no', detail:null } } }, { token })).status,410)
  assert.equal((await post('/api/public/intake/context', {}, { token })).status,410)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(prepared.requestId)}`),'1')
  {
    const submissionId=sql(`select id from public.patient_intake_submissions where request_id=${q(prepared.requestId)}`)
    const requested={appointmentId:apt,submissionId}
    assert.equal((await post('/api/intake/review-context',requested,{cookie:reception})).status,403)
    assert.equal((await post('/api/intake/review-context',requested,{cookie:other})).status,403)
    const read=await post('/api/intake/review-context',requested,{cookie:dentist})
    assert.equal(read.status,200)
    const review=await read.json()
    const command={...requested,key:randomUUID(),patientRevision:review.patientRevision,appointmentRevision:review.appointmentRevision,
      anamnesisVersion:review.anamnesisVersion,reviewVersion:review.reviewVersion,outcome:'reviewed',identityConfirmed:true,answersReviewed:true,
      decisions:{name:'keep',birthDate:'keep',residence:'apply',mobilePhone:'apply'},acknowledgments:['fixtureQuestion'],reason:null}
    const saved=await post('/api/intake/review-resolve',command,{cookie:dentist})
    assert.equal(saved.status,200)
    await saved.body.cancel()
    const retry=await post('/api/intake/review-resolve',command,{cookie:dentist})
    assert.equal(retry.status,200)
    assert.equal((await retry.json()).outcome,'reviewed')
    assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id=${q(submissionId)}`),'1')
    assert.equal(sql(`select phone_e164 from public.patients where id=${q(patient)}`),'+59171234567')
    assert.equal(sql(`select residence from public.patients where id=${q(patient)}`),'Residencia ficticia')
    assert.equal(sql(`select coalesce(zone,'') from public.patients where id=${q(patient)}`),oldZone)
    console.log('PASS real HTTP/Auth: private review permissions, discarded reply and exact receipt replay.')
  }
  const lost=await prepare(await appointment()), lostBody=input()
  const discarded=await post('/api/public/intake/submit',lostBody,{token:lost.credential})
  assert.equal(discarded.status,200)
  await discarded.body.cancel() // Discard acknowledgment bytes after server commit, before reading the receipt.
  const recoveredLost=await post('/api/public/intake/submit',lostBody,{token:lost.credential})
  const recoveredReceipt=await recoveredLost.json()
  assert.equal(recoveredLost.status,200)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(lost.requestId)}`),'1')
  assert.equal(recoveredReceipt.receipt,sql(`select receipt_id from public.patient_intake_submissions where request_id=${q(lost.requestId)}`))
  console.log('PASS real HTTP: concurrent duplicate, discarded acknowledgment and exact replay; no overwrite or prior responses.')
  const indicator = await post('/api/intake/wait', { appointmentId: apt }, { cookie: reception })
  assert.deepEqual(await indicator.json(),{ formStatus:'received' })
  assert.equal((await post('/api/intake/wait', { appointmentId: apt }, { cookie: other })).status,403)
  assert.equal((await post('/api/intake/manage', prepareBody(await appointment()), { cookie: reception })).status,403)
  sql(`update public.clinic_members set active=false where user_id=${q(dentistId)};`)
  assert.equal((await post('/api/intake/wait', { appointmentId: apt }, { cookie: dentist })).status,403)
  sql(`update public.clinic_members set active=true where user_id=${q(dentistId)};`)
  console.log('PASS real Auth: reception DTO, foreign dentist and deactivated membership rejected.')
  const foreignClinic=randomUUID(), foreignPatient=randomUUID(), foreignCabinet=randomUUID(), foreignAppointment=randomUUID()
  const foreignAccount=await client.auth.admin.createUser({email:`foreign-${foreignClinic.slice(0,8)}@alquimia.test`,password:'LocalFixture-Only-2026!',email_confirm:true,user_metadata:{full_name:'Foreign fixture'}})
  assert.equal(foreignAccount.error,null,'Could not create isolated foreign-clinic fixture user')
  const foreignDentist=foreignAccount.data.user.id
  sql(`insert into public.clinics(id,slug,name) values(${q(foreignClinic)},${q('fixture-'+foreignClinic.slice(0,8))},'Clínica ficticia ajena');
    insert into public.clinic_members(clinic_id,user_id,role) values(${q(foreignClinic)},${q(foreignDentist)},'clinic_admin');
    insert into public.patients(id,clinic_id,full_name) values(${q(foreignPatient)},${q(foreignClinic)},'Paciente ficticio ajeno');
    insert into public.cabinets(id,clinic_id,name) values(${q(foreignCabinet)},${q(foreignClinic)},'Gabinete ficticio ajeno');
    insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at)
    values(${q(foreignAppointment)},${q(foreignClinic)},${q(foreignPatient)},${q(foreignDentist)},${q(foreignCabinet)},now()+interval '3 hours',now()+interval '3 hours 1 minute');`)
  assert.equal((await post('/api/intake/manage',prepareBody(foreignAppointment),{cookie:dentist})).status,403)
  assert.equal((await post('/api/intake/wait',{appointmentId:foreignAppointment},{cookie:reception})).status,403)
  console.log('PASS real Auth: another clinic cannot be selected through manipulated appointment IDs.')
  const secondApt = await appointment(), second = await prepare(secondApt)
  for (const bad of [{ ...input(),patientId:patient },{ ...input(),clinicalAnswers:{fixtureQuestion:{value:'yes'}} },{ ...input(),clinicalAnswers:{fixtureQuestion:{value:'no'},fixtureDetail:'inconsistent'} }]) {
    assert.equal((await post('/api/public/intake/submit',bad,{token:second.credential})).status,422)
  }
  assert.equal((await post('/api/public/intake/submit',{}, { token:second.credential,raw:'{"a":1,"a":2}' })).status,400)
  assert.equal((await post('/api/public/intake/submit',{}, { token:second.credential,raw:JSON.stringify({ value:'é'.repeat(40000) }) })).status,413)
  const limited = await post('/api/public/intake/context',{}, { token:second.credential,extra:{origin:'http://foreign.invalid'} })
  assert.equal(limited.status,403)
  console.log('PASS real HTTP: strict validation, duplicate keys, conditional answers, origin and UTF8 body limit.')
  const cancelApt = await appointment(), cancelling = await prepare(cancelApt)
  sql(`update public.appointments set status='cancelled' where id=${q(cancelApt)};`)
  assert.equal((await post('/api/public/intake/submit',input(),{token:cancelling.credential})).status,410)
  const regenApt = await appointment(), old = await prepare(regenApt)
  const regenerated = await post('/api/intake/manage', { ...prepareBody(regenApt), action:'regenerate',requestId:old.requestId,expectedRequestRevision:old.requestRevision,reason:'Fixture regeneration' }, { cookie:dentist })
  assert.equal(regenerated.status,200)
  assert.equal((await post('/api/public/intake/context',{}, { token:old.credential })).status,410)
  console.log('PASS real HTTP: agenda cancellation and regeneration invalidate previous credentials.')
  const previousSubmission=sql(`select id from public.patient_intake_submissions where request_id=${q(prepared.requestId)}`)
  const corrected=await post('/api/intake/manage',{...prepareBody(apt),supersedesSubmissionId:previousSubmission,reason:'Changed fictional antecedents'}, {cookie:dentist})
  assert.equal(corrected.status,200)
  const correction=await corrected.json()
  assert.equal((await post('/api/public/intake/context',{}, {token:correction.credential})).status,200)
  assert.equal((await post('/api/public/intake/submit',input(),{token:correction.credential})).status,200)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where id=${q(previousSubmission)}`),'1')
  assert.equal(sql(`select count(*) from public.patient_intake_requests where supersedes_submission_id=${q(previousSubmission)}`),'1')
  console.log('PASS real HTTP: an explicitly requested corrective declaration preserves and links the previous version.')
  const raceApt = await appointment(), racing = await prepare(raceApt)
  const releaseRegeneration = await barrier(`select 1 from public.patients where id=${q(patient)} for update`)
  const simultaneousSend = post('/api/public/intake/submit',input(),{token:racing.credential})
  const simultaneousRegeneration = post('/api/intake/manage',{...prepareBody(raceApt),action:'regenerate',requestId:racing.requestId,expectedRequestRevision:racing.requestRevision,reason:'Concurrent fixture'}, {cookie:dentist})
  await releaseRegeneration(2)
  const [sendResult,regenerationResult] = await Promise.all([simultaneousSend,simultaneousRegeneration])
  assert.ok((sendResult.status===200 && regenerationResult.status===409) || (sendResult.status===410 && regenerationResult.status===200),'Unsafe regeneration/receive race outcome')
  const cancelRaceApt = await appointment(), cancelRace = await prepare(cancelRaceApt)
  const releaseCancel = await barrier(`select 1 from public.appointments where id=${q(cancelRaceApt)} for update`)
  const receivingDuringCancel = post('/api/public/intake/submit',input(),{token:cancelRace.credential})
  const cancelInParallel = concurrentSql(`update public.appointments set status='cancelled' where id=${q(cancelRaceApt)};`)
  await releaseCancel(2)
  const cancelledResponse = await receivingDuringCancel
  assert.ok([200,410].includes(cancelledResponse.status)); assert.equal(await cancelInParallel,0)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(cancelRace.requestId)}`),cancelledResponse.status===200?'1':'0')
  console.log('PASS independent DB connections: cancellation/regeneration race with HTTP submission serializes without partial writes.')
  const expireApt = await appointment(), expiring = await prepare(expireApt)
  sql(`begin; alter table public.patient_intake_requests disable trigger intake_validate;
    update public.patient_intake_requests set created_at=now()-interval '29 minutes 59 seconds',expires_at=now()+interval '1 second' where id=${q(expiring.requestId)};
    set constraints all immediate; alter table public.patient_intake_requests enable trigger intake_validate; commit;`)
  const releaseExpiry = await barrier(`select 1 from public.appointments where id=${q(expireApt)} for update`)
  const expiringResponse = post('/api/public/intake/submit',input(),{token:expiring.credential})
  await new Promise(resolve => setTimeout(resolve,1100))
  await releaseExpiry(1)
  assert.equal((await expiringResponse).status,410)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(expiring.requestId)}`),'0')
  console.log('PASS real DB clock: a submission waiting on a lock cannot commit after QR expiry.')
  const rollbackApt = await appointment(), rollingBack = await prepare(rollbackApt)
  sql(`create function intake_private.fixture_failure() returns trigger language plpgsql as $$begin raise exception 'FIXTURE_INTERNAL_FAILURE'; end$$;
    create trigger fixture_failure after insert on public.patient_intake_acceptances for each row execute function intake_private.fixture_failure();`)
  try {
    const failure = await post('/api/public/intake/submit',input(),{token:rollingBack.credential})
    assert.equal(failure.status,503); assert.deepEqual(await failure.json(),{error:'TEMPORARY_FAILURE'})
    assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(rollingBack.requestId)}`),'0')
  } finally { sql('drop trigger fixture_failure on public.patient_intake_acceptances; drop function intake_private.fixture_failure();') }
  console.log('PASS real HTTP rollback: intermediate storage error is sanitized and leaves no partial declaration.')
  sql('truncate intake_private.rate_buckets;')
  const rateApt = await appointment(), rating = await prepare(rateApt)
  for(let i=0;i<10;i++) assert.equal((await post('/api/public/intake/submit',{}, {token:rating.credential})).status,422)
  assert.equal((await post('/api/public/intake/submit',{}, {token:rating.credential})).status,429)
  assert.equal((await post('/api/public/intake/submit',{}, {token:rating.credential,extra:{'x-forwarded-for':'203.0.113.5'}})).status,429)
  for(let i=0;i<65;i++) assert.equal((await post('/api/intake/wait',{appointmentId:rateApt},{cookie:dentist})).status,200)
  console.log('PASS real HTTP: shared rate counter persists across failed submissions; authenticated polling is independent.')
  const networkPatients=[]
  for(let i=0;i<7;i++) {
    const id=randomUUID()
    sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id) values(${q(id)},${q(clinic)},'NAT fixture',${q(dentistId)});`)
    networkPatients.push(await prepare(await appointment(id)))
  }
  const secondOfMinute=Number(sql('select extract(second from clock_timestamp())'))
  if(secondOfMinute>45) await new Promise(resolve => setTimeout(resolve,(60-secondOfMinute)*1000+20))
  sql('truncate intake_private.rate_buckets;')
  for(const person of networkPatients.slice(0,6)) for(let i=0;i<10;i++) assert.equal((await post('/api/public/intake/submit',{}, {token:person.credential})).status,422)
  assert.equal((await post('/api/public/intake/submit',{}, {token:networkPatients[6].credential,extra:{'x-forwarded-for':'203.0.113.9'}})).status,429)
  assert.equal((await post('/api/intake/wait',{appointmentId:rateApt},{cookie:dentist})).status,200)
  console.log('PASS real HTTP same network: six patients can each attempt ten submissions; a seventh meets the shared 60/IP limit without blocking staff polling.')
  sql('truncate intake_private.rate_buckets;')
  sql(`begin;
    alter table public.patient_intake_submissions disable trigger intake_no_update;
    alter table public.patient_intake_submissions disable trigger intake_validate;
    alter table public.patient_intake_acceptances disable trigger intake_no_update;
    alter table public.patient_intake_acceptances disable trigger intake_validate;
    alter table public.patient_intake_requests disable trigger intake_validate;
    update public.patient_intake_submissions set received_at=received_at-interval '24 hours',replay_until=replay_until-interval '24 hours',
      age_reference_date=((received_at-interval '24 hours') at time zone 'America/La_Paz')::date where request_id=${q(prepared.requestId)};
    update public.patient_intake_acceptances set accepted_at=accepted_at-interval '24 hours' where submission_id=(select id from public.patient_intake_submissions where request_id=${q(prepared.requestId)});
    update public.patient_intake_requests set created_at=created_at-interval '24 hours',expires_at=expires_at-interval '24 hours',consumed_at=consumed_at-interval '24 hours' where id=${q(prepared.requestId)};
    set constraints all immediate;
    alter table public.patient_intake_submissions enable trigger intake_no_update;
    alter table public.patient_intake_submissions enable trigger intake_validate;
    alter table public.patient_intake_acceptances enable trigger intake_no_update;
    alter table public.patient_intake_acceptances enable trigger intake_validate;
    alter table public.patient_intake_requests enable trigger intake_validate; commit;`)
  assert.equal((await post('/api/public/intake/submit',body,{token})).status,410)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id=${q(prepared.requestId)}`),'1')
  console.log('PASS real HTTP with aged fixture timestamps: acknowledgment closes after 24 hours without deleting the declaration.')
  const forbidden = await client.rpc('intake_wait',{p_appointment:apt})
  assert.ok(forbidden.error, 'service role must not impersonate a staff session')
  for(const secret of [token,second.credential,status.SERVICE_ROLE_KEY,status.ANON_KEY,'HTTP_PRIVACY_SENTINEL',...privateCredentials]) assert.ok(!logs.includes(secret),'Sensitive value appeared in application logs')
  for(const name of [container,'supabase_auth_alquimia_review_fixture_261219','supabase_rest_alquimia_review_fixture_261219','supabase_kong_alquimia_review_fixture_261219']) {
    const result = spawnSync('docker',['logs','--since',logSince,name],{encoding:'utf8',maxBuffer:16*1024*1024})
    assert.equal(result.status,0,'Cannot inspect local infrastructure logs')
    const output=result.stdout+result.stderr
    for(const secret of [token,second.credential,status.SERVICE_ROLE_KEY,'HTTP_PRIVACY_SENTINEL',...privateCredentials]) assert.ok(!output.includes(secret),'Sensitive value appeared in local infrastructure logs')
  }
  console.log('PASS application logs: no fixture clinical values or credentials found. No clinical editing enabled.')
} finally {
  server.kill()
}
