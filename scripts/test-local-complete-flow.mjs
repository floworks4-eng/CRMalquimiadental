import { spawn, spawnSync } from 'node:child_process'
import { randomUUID,createHash } from 'node:crypto'
import { chromium } from 'playwright'
import sharp from 'sharp'
import jsQR from 'jsqr'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const withStorage = process.env.ALQUIMIA_STORAGE_FIXTURE === '1'
const withFullIntake = process.env.ALQUIMIA_FULL_INTAKE_FIXTURE === '1'
const withClarifications = process.env.ALQUIMIA_CLARIFICATION_FIXTURE === '1'
const withHistory = process.env.ALQUIMIA_HISTORY_FIXTURE === '1'
const withCorrection = process.env.ALQUIMIA_CORRECTION_FIXTURE === '1'
const withAnamnesis = process.env.ALQUIMIA_ANAMNESIS_FIXTURE === '1'
const withPaper = process.env.ALQUIMIA_PAPER_FIXTURE === '1'
const withAgeAlert = process.env.ALQUIMIA_AGE_FIXTURE === '1'
const withCancellation = process.env.ALQUIMIA_CANCELLATION_FIXTURE === '1'
const withIntakeGate = process.env.ALQUIMIA_INTAKE_GATE_FIXTURE === '1'
const withTwoPatients = process.env.ALQUIMIA_TWO_PATIENTS_FIXTURE === '1'
assert.ok(!withHistory || withFullIntake, 'History fixture requires the full intake fixture')
assert.ok(!withCorrection || (!withFullIntake && !withHistory), 'Correction fixture uses the single-question form')
assert.ok(!withPaper || withStorage, 'Paper fixture requires the local Storage fixture')
assert.ok(!withTwoPatients || !withFullIntake, 'Two-patient fixture uses the single-question definition')
const fullIntake = withFullIntake ? (await import('../src/server/intake/full-contract.fixture.ts')).fullFixture : null
const definition = fullIntake ? { fixtureOnly: true, clinicalFields: fullIntake.clinicalFields } : { fixtureOnly: true, clinicalFields: { fixtureQuestion: { type: 'answer', label: 'Pregunta ficticia' } } }
const project = withStorage ? 'alquimia_storage_fixture_261221' : 'alquimia_review_fixture_261219'
const container = `supabase_db_${project}`
const raw = spawnSync('docker', ['inspect', container], { encoding: 'utf8' })
const inspect = JSON.parse(raw.stdout)[0]
assert.equal(inspect.Config.Labels['com.supabase.cli.project'], project)
function sql(input) {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-Atq', '-v', 'ON_ERROR_STOP=1'], { input, encoding: 'utf8' })
  if (result.status !== 0) throw new Error('Fixture SQL error: ' + result.stderr)
  return result.stdout.trim()
}
assert.equal(sql("select count(*) from auth.users where email not like '%@alquimia.test'"), '0')
assert.equal(sql('select enabled from clinical_private.runtime'), 'f')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version in ('20261220003954','20261221012522','20261221013049','20261221013824')"),'4')
const workdir = resolve(withStorage ? '.local-dev/storage-fixture-http' : '.local-dev/review-fixture-http')
const s = spawnSync(process.execPath, ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json', '--workdir', workdir], { encoding: 'utf8' })
assert.equal(s.status, 0)
const status = JSON.parse(s.stdout.slice(s.stdout.indexOf('{'), s.stdout.lastIndexOf('}') + 1))
assert.equal(status.API_URL, withStorage ? 'http://127.0.0.1:57721' : 'http://127.0.0.1:57621')
const clinic = '00000000-0000-4000-8000-0000000000c1', dentist = '00000000-0000-4000-8000-0000000000a2'
const patient = randomUUID(), appointment = randomUUID(), form = randomUUID(), version = 'fixture-qr-' + randomUUID().slice(0, 8)
const unicodeLimit = process.env.ALQUIMIA_UNICODE_LIMIT_FIXTURE === '1'
const declaredGiven = unicodeLimit ? '𝒜'.repeat(80) : process.env.ALQUIMIA_UNICODE_FIXTURE === '1' ? 'Cafe\u1ab0' : 'Paciente'
const declaredFamily = unicodeLimit ? 'x'.repeat(39) : 'Ficticio'
const declaredBirth = withAgeAlert ? '1900-01-01' : '1990-01-01'
sql(`begin;
 insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patient}','${clinic}','Ficha ficticia QR','${dentist}','new');
 insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
 select '${appointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
 from generate_series(((now() at time zone 'America/La_Paz')::date+time '18:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '23:50') at time zone 'America/La_Paz',interval '2 minutes') t
 where not exists(select 1 from public.appointments a where a.clinic_id='${clinic}' and a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1;
 insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
 values('${form}','${clinic}','${version}',$fixture$${JSON.stringify(definition)}$fixture$::jsonb,'fixture','Texto ficticio sin validez',sha256(convert_to('Texto ficticio sin validez','UTF8')),'00000000-0000-4000-8000-0000000000a1'); commit;`)
const production = process.env.ALQUIMIA_TEST_PRODUCTION === '1'
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next',...(production ? ['start'] : ['dev','--webpack']),'--hostname','127.0.0.1','--port','3420'], { env: { ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: status.API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: 'http://localhost:3420', INTAKE_LOCAL_ENABLED: '1', INTAKE_IP_HASH_SECRET: 'local-fixture-secret-not-for-production', NEXT_TELEMETRY_DISABLED: '1' }, stdio:['ignore','pipe','pipe'] })
let serverDiagnostics = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { serverDiagnostics += String(data).split('\n').filter(line => /fast refresh|full reload|error/i.test(line)).map(line=>line.replace(/[A-Za-z0-9_-]{43}/g,'[redacted]')).join('\n') })
let browser
try {
 sql('update clinical_private.runtime set enabled=true')
 if (withHistory) {
   const priorAppointment=randomUUID()
   sql(`insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
     select '${priorAppointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
     from generate_series(((now() at time zone 'America/La_Paz')::date+time '01:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '17:00') at time zone 'America/La_Paz',interval '2 minutes') t
     where not exists(select 1 from public.appointments a where a.clinic_id='${clinic}' and a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1`)
   const prepared=JSON.parse(sql(`begin;set local role authenticated;select set_config('request.jwt.claims','{"sub":"${dentist}","role":"authenticated","aal":"aal2"}',true);
     select public.intake_manage('prepare','${priorAppointment}','${form}',null,'${randomUUID()}',0,null,null,null);commit;`).split('\n').at(-1))
   const priorAnswers=Object.fromEntries(Object.entries(fullIntake.clinicalFields).filter(([,field])=>field.type==='answer').map(([key])=>[key,{value:key==='bruxism'?'yes':'no',...(key==='bruxism'?{detail:'Antecedente ficticio'}:{})}]))
   const prior={submissionKey:randomUUID(),formVersion:version,identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-01-01'},clinicalAnswers:priorAnswers,acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
   sql(`begin;set local role service_role;select public.intake_receive(decode('${createHash('sha256').update(prepared.credential).digest('hex')}','hex'),$fixture$${JSON.stringify(prior)}$fixture$::jsonb,true);commit;`)
 }
 for (let n=0;n<120;n++) { try { if ((await fetch('http://127.0.0.1:3420/api/health')).ok) break } catch {} if(n===119) throw Error('Server unavailable'); await new Promise(r=>setTimeout(r,500)) }
 // Compile both routes before browser contexts connect to the dev server.
 if (!production && process.env.ALQUIMIA_TEST_COLD !== '1') {
   await fetch('http://localhost:3420/formulario-paciente')
   await fetch('http://localhost:3420/api/public/intake/context',{method:'POST',headers:{origin:'http://localhost:3420','content-type':'application/json'},body:'{}'})
 }
 browser = await chromium.launch({channel:'chrome',headless:true})
 if (withPaper) {
   const admin=await browser.newContext(), page=await admin.newPage(), name=`Papel Ficticio ${randomUUID().slice(0,8)}`
   await page.goto('http://localhost:3420/login')
   await page.getByLabel('Correo').fill('doc@alquimia.test');await page.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
   await page.getByRole('button',{name:'Ingresar'}).click();await page.waitForURL(u=>!u.pathname.startsWith('/login'))
   await page.goto('http://localhost:3420/configuracion?tab=importar')
   await page.getByRole('button',{name:'Nuevo paciente desde papel'}).click()
   await page.getByLabel('Nombre y apellido del paciente').fill(name)
   await page.getByLabel('Seleccionar fotos o PDF').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-ficticio')})
   let dropped=false
   await page.route('**/api/patients/*/files',async route=>{const response=await route.fetch();assert.equal(response.status(),201);dropped=true;await route.abort('failed')},{times:1})
   await page.getByRole('button',{name:/Guardar 1 ficha/}).click()
   await page.getByText(/No se pudo confirmar la operación/).waitFor();assert.equal(dropped,true)
   assert.equal(await page.getByRole('button',{name:/Guardar 1 ficha/}).isDisabled(),true)
   const paperPatient=sql(`select id from public.patients where clinic_id='${clinic}' and full_name='${name}'`)
   assert.match(paperPatient,/^[0-9a-f-]{36}$/)
   assert.equal(sql(`select count(*) from public.patient_files where patient_id='${paperPatient}'`),'1')
   assert.equal(sql(`select count(*) from public.patient_files f join storage.objects o on o.bucket_id='clinical' and o.name=f.storage_path where f.patient_id='${paperPatient}'`),'1')
   await admin.close()
 }
 const professional = await browser.newContext(), p = await professional.newPage()
 if (process.env.ALQUIMIA_TEST_COLD === '1') {
   p.on('framenavigated', frame => {
     if (frame === p.mainFrame()) console.log('Cold fixture: professional frame navigation', new URL(frame.url()).pathname.startsWith('/consulta/') ? 'consultation' : 'other')
   })
   p.on('console', message => {
     if (/full reload/i.test(message.text())) console.log('Cold fixture: professional browser reported full reload')
     else if (/fast refresh/i.test(message.text())) console.log('Cold fixture: professional browser reported fast refresh')
   })
   p.on('pageerror', () => console.log('Cold fixture: professional page error'))
 }
 await p.goto('http://localhost:3420/login')
 await p.getByLabel('Correo').fill('valeria@alquimia.test'); await p.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
 await p.getByRole('button',{name:'Ingresar'}).click(); await p.waitForURL(u=>!u.pathname.startsWith('/login'))
 if (withTwoPatients) {
   const fixtures=[]
   for(let i=0;i<2;i++) {
     const patientId=randomUUID(),appointmentId=randomUUID()
     sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patientId}','${clinic}','Paciente aislado ficticio','${dentist}','new');
       insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
       select '${appointmentId}','${clinic}','${patientId}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
       from generate_series(((now() at time zone 'America/La_Paz')::date+time '18:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '23:50') at time zone 'America/La_Paz',interval '2 minutes') t
       where not exists(select 1 from public.appointments a where a.clinic_id='${clinic}' and a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1`)
     const response=await p.request.post('http://localhost:3420/api/intake/manage',{headers:{origin:'http://localhost:3420'},data:{action:'prepare',appointmentId,formVersionId:form,requestId:null,idempotencyKey:randomUUID(),expectedRevision:0,expectedRequestRevision:null,reason:null}})
     assert.equal(response.status(),200);fixtures.push({patientId,appointmentId,...await response.json()})
   }
   const contexts=await Promise.all([browser.newContext({viewport:{width:375,height:812},isMobile:true}),browser.newContext({viewport:{width:390,height:844},isMobile:true})])
   const pages=await Promise.all(contexts.map(context=>context.newPage()))
   for(let i=0;i<2;i++) {
     const page=pages[i], fixture=fixtures[i]
     await page.goto(`http://localhost:3420/formulario-paciente#token=${fixture.credential}`)
     await page.getByLabel('Nombres *').fill(`Ficticio ${i+1}`);await page.getByLabel('Apellidos *').fill('Prueba')
     await page.getByLabel('Fecha de nacimiento *').fill('1990-01-01')
     await page.getByRole('button',{name:'Siguiente'}).click();await page.getByRole('radio',{name:i===0?'No sé':'No',exact:true}).check()
     await page.getByRole('button',{name:'Siguiente'}).click();await page.getByRole('checkbox',{name:/Acepto el texto/}).check()
     assert.equal(new URL(page.url()).hash,'')
   }
   let lostBody=''
   await pages[0].route('**/api/public/intake/submit',async route=>{lostBody=route.request().postData()??'';const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed')},{times:1})
   await Promise.all(pages.map(page=>page.getByRole('button',{name:'Enviar formulario'}).click()))
   await pages[0].getByText(/No se pudo confirmar el envío/).waitFor()
   await pages[1].getByText(/formulario de prueba fue recibido/).waitFor()
   const retry=pages[0].waitForRequest(r=>r.url().endsWith('/api/public/intake/submit') && r.method()==='POST')
   await pages[0].getByRole('button',{name:'Reintentar el mismo envío'}).click()
   assert.equal((await retry).postData(),lostBody)
   await pages[0].getByText(/formulario de prueba fue recibido/).waitFor()
   for (let i=0;i<fixtures.length;i++) {
     const fixture=fixtures[i]
     assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id='${fixture.requestId}' and patient_id='${fixture.patientId}' and given_names='Ficticio ${i+1}'`),'1')
   }
   const submission=sql(`select id from public.patient_intake_submissions where request_id='${fixtures[0].requestId}'`)
   const requested={appointmentId:fixtures[0].appointmentId,submissionId:submission}
   const read=await p.request.post('http://localhost:3420/api/intake/review-context',{headers:{origin:'http://localhost:3420'},data:requested});assert.equal(read.status(),200)
   const own=await read.json();assert.equal(own.submissionId,submission)
   for(const email of ['paola@alquimia.test','sergio@alquimia.test']) {
     const outsider=await browser.newContext(), page=await outsider.newPage();await page.goto('http://localhost:3420/login')
     await page.getByLabel('Correo').fill(email);await page.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
     await page.getByRole('button',{name:'Ingresar'}).click();await page.waitForURL(u=>!u.pathname.startsWith('/login'))
     const denied=await page.request.post('http://localhost:3420/api/intake/review-context',{headers:{origin:'http://localhost:3420'},data:requested});assert.equal(denied.status(),403)
     if(email.startsWith('paola')) {
       const indicator=await page.request.post('http://localhost:3420/api/intake/wait',{headers:{origin:'http://localhost:3420'},data:{appointmentId:fixtures[0].appointmentId}})
       assert.equal(indicator.status(),200);assert.deepEqual(Object.keys(await indicator.json()),['formStatus'])
     }
     await outsider.close()
   }
   await Promise.all(contexts.map(context=>context.close()))
 }
 await p.goto(`http://localhost:3420/consulta/${appointment}`)
 await p.getByLabel('Formulario de prueba').selectOption({label:version})
 const response = p.waitForResponse(r=>r.url().endsWith('/api/intake/manage') && r.request().method()==='POST')
 await p.getByRole('button',{name:'Preparar evaluación'}).click()
 const created = await (await response).json()
 assert.equal(created.created,true)
 const svg = p.locator('svg:has(title:text("Código QR para el formulario de prueba"))')
 await svg.waitFor()
 const png=await svg.screenshot(), pixels=await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject:true})
 const qr=jsQR(new Uint8ClampedArray(pixels.data),pixels.info.width,pixels.info.height)
 assert.equal(qr?.data === `http://localhost:3420/formulario-paciente#token=${created.credential}`, true, 'El QR no corresponde a la solicitud ficticia')
 assert.equal(await p.evaluate(token=>document.body.innerText.includes(token),created.credential),false)
 assert.equal(sql(`select count(*) from public.encounters where appointment_id='${appointment}'`),'0')
 const pc = await browser.newContext({viewport:{width:375,height:812},isMobile:true}); let patientPage=await pc.newPage()
 if (process.env.ALQUIMIA_TEST_COLD === '1') {
   const cdp = await pc.newCDPSession(patientPage)
   await cdp.send('Network.enable')
   let lastSyncHash
   const hmrEvents = []
   const recordHmr = label => { hmrEvents.push(label); if (hmrEvents.length > 10) hmrEvents.shift() }
   cdp.on('Network.webSocketFrameReceived', event => {
     if (event.response.opcode !== 1) return
     try {
       const message = JSON.parse(event.response.payloadData)
       if (!['sync', 'built', 'reloadPage', 'serverComponentChanges', 'turbopack-connected'].includes(message.type)) return
       if (message.type === 'sync' && typeof message.hash === 'string') {
         recordHmr(lastSyncHash === undefined ? 'sync:first' : lastSyncHash === message.hash ? 'sync:same' : 'sync:changed')
         lastSyncHash = message.hash
       } else recordHmr(message.type)
     } catch { /* Ignore non-JSON HMR frames. */ }
   })
   cdp.on('Network.webSocketClosed', () => recordHmr('socket:closed'))
   cdp.on('Network.requestWillBeSent', event => {
     if (event.type === 'Document') console.log('Cold fixture: patient document initiator', event.initiator.type, event.initiator.stack?.callFrames?.slice(0, 3).map(frame => `${frame.functionName || '(anonymous)'}:${frame.url ? new URL(frame.url).pathname : '(unknown)'}:${frame.lineNumber + 1}`).join(',') || '(no stack)', 'recent HMR:', hmrEvents.join(','))
   })
 }
 patientPage.on('console', message => {
   if (process.env.ALQUIMIA_TEST_COLD === '1' && /full reload/i.test(message.text())) console.log('Cold fixture: patient browser reported full reload')
 })
 patientPage.on('request', r=>{ if(r.isNavigationRequest()) console.log('Fixture document request:',new URL(r.url()).pathname) })
 patientPage.on('response', r=>{ if(r.url().endsWith('/api/public/intake/context')) console.log('Context fixture status:',r.status()) })
 await patientPage.goto(qr.data)
 try { await patientPage.getByText('Identificación',{exact:true}).waitFor({timeout:15000}) } catch(error) {
   console.log('Patient screen state:', await patientPage.locator('[role=alert], [role=status]').allTextContents()); throw error
 }
 await patientPage.waitForFunction(() => location.hash === '', null, { timeout: 8000 })
 if (process.env.ALQUIMIA_RESCAN_FIXTURE === '1') {
   patientPage.once('dialog', dialog => void dialog.accept())
   await patientPage.reload()
   await patientPage.getByRole('alert').filter({hasText:/Vuelve a escanear/}).waitFor()
   await patientPage.goto(qr.data)
   await patientPage.getByText('Identificaci\u00f3n', { exact: true }).waitFor()
   assert.equal(await patientPage.getByLabel('Nombres *').inputValue(), '')
   await patientPage.getByLabel('Nombres *').fill('Borrador ficticio')
   await patientPage.evaluate(() => { location.hash = `token=${'B'.repeat(43)}` })
   await patientPage.getByRole('alert').filter({hasText:/nuevo c\u00f3digo no se abri\u00f3/}).waitFor()
   assert.equal(await patientPage.getByLabel('Nombres *').inputValue(), 'Borrador ficticio')
   assert.equal(await patientPage.evaluate(() => location.hash), '')
   await patientPage.getByLabel('Nombres *').fill('')
   console.log('PASS same-tab rescan after reload and protection of active draft from a different QR.')
 }
 assert.equal(await patientPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile form must fit without horizontal scrolling')
 await patientPage.getByLabel('Nombres *').focus()
 await patientPage.keyboard.press('Tab')
 assert.equal(await patientPage.getByLabel('Apellidos *').evaluate(element => element === document.activeElement), true, 'Keyboard moves between identification fields')
 await patientPage.getByLabel('Nombres *').fill(declaredGiven); await patientPage.getByLabel('Apellidos *').fill(declaredFamily)
 await patientPage.getByLabel('Fecha de nacimiento *').fill(declaredBirth)
 await patientPage.getByRole('button',{name:'Siguiente'}).click()
 if (fullIntake) {
   const fields = Object.entries(fullIntake.clinicalFields).filter(([,field]) => field.type === 'answer')
   assert.equal(fields.length,22)
   for (const [key,field] of fields) {
     const choice = key === 'bruxism' ? (withHistory ? 'No' : 'No sé') : ['hivTest','possiblePregnancy','smoking'].includes(key) || (withClarifications && key === 'anesthesiaReaction') ? 'Sí' : 'No'
     const group = patientPage.getByRole('group',{name:field.label,exact:true})
     assert.equal(await group.getByRole('radio',{checked:true}).count(),0)
     await group.getByRole('radio',{name:choice,exact:true}).check()
     if (withClarifications && ['drugAllergy','anesthesiaReaction'].includes(key)) await group.getByLabel('Detalles (opcional)').fill('Detalle ficticio')
   }
   if (process.env.ALQUIMIA_UNANSWERED_CONDITIONAL_FIXTURE !== '1') {
     await patientPage.getByLabel(fullIntake.clinicalFields.hivTestResult.label).selectOption('unknown')
     await patientPage.getByLabel(fullIntake.clinicalFields.gestationWeeks.label).fill('12')
   }
   await patientPage.getByLabel(fullIntake.clinicalFields.cigaretteCount.label).fill('2')
   assert.equal(await patientPage.getByLabel(fullIntake.clinicalFields.cigarettePeriod.label).locator('option[value="day"]').textContent(),'Día')
   await patientPage.getByLabel(fullIntake.clinicalFields.cigarettePeriod.label).selectOption('day')
 } else await patientPage.getByRole('radio').nth(2).check()
 await patientPage.getByRole('button',{name:'Siguiente'}).click(); await patientPage.getByRole('checkbox',{name:/Acepto el texto/}).check()
 let invalidPairRejected = false
 if (fullIntake) await patientPage.route('**/api/public/intake/submit',async route=>{
   const invalid = route.request().postDataJSON()
   delete invalid.clinicalAnswers.cigarettePeriod
   const result = await route.fetch({postData:JSON.stringify(invalid)})
   invalidPairRejected = result.status() === 422
   await route.fulfill({response:result})
 },{times:1})
 let submitResponse = patientPage.waitForResponse(r=>r.url().endsWith('/api/public/intake/submit') && r.request().method()==='POST')
 await patientPage.getByRole('button',{name:'Enviar formulario'}).click()
 let submitted = await submitResponse
 if (fullIntake) {
   assert.equal(submitted.status(),422)
   await patientPage.getByRole('group',{name:fullIntake.clinicalFields.cigarettePeriod.label,exact:true}).getByText('Revisa esta respuesta.').waitFor()
   await patientPage.getByLabel(fullIntake.clinicalFields.cigarettePeriod.label).selectOption('week')
   await patientPage.getByRole('button',{name:'Siguiente'}).click()
   await patientPage.getByRole('checkbox',{name:/Acepto el texto/}).check()
   submitResponse = patientPage.waitForResponse(r=>r.url().endsWith('/api/public/intake/submit') && r.request().method()==='POST')
   await patientPage.getByRole('button',{name:'Enviar formulario'}).click()
   submitted = await submitResponse
 }
 if (!submitted.ok()) console.log('Fixture submission status:', submitted.status(), JSON.stringify(await submitted.json()))
 await patientPage.getByText(/formulario de prueba fue recibido/).waitFor()
 if (fullIntake) assert.equal(invalidPairRejected,true,'HTTP debe rechazar cantidad sin período')
 await p.getByText(/Ficha recibida; falta revisión profesional/).waitFor({timeout:20000})
 assert.equal(sql(`select count(*) from public.encounters where appointment_id='${appointment}'`),'0')
 assert.equal(sql(`select count(*) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}'`),'1')
 let chart
 if (withAnamnesis) {
   chart=await p.context().newPage();await chart.goto(`http://localhost:3420/pacientes/${patient}`)
   await chart.getByText('Recibida; pendiente de revisión profesional.').waitFor()
   assert.equal(await chart.getByRole('button',{name:'Marcar como revisada'}).count(),0)
   assert.equal(await chart.getByText(/campos antiguos vacíos no indican ausencia/).count(),1)
 }
 if (unicodeLimit) assert.equal(sql(`select char_length(given_names)||':'||char_length(family_names)||':'||char_length(given_names||' '||family_names) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}'`),'80:39:120')
 if (withCorrection) {
   const originalId=sql(`select s.id from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}'`)
   await p.getByLabel('Motivo de nueva declaración').fill('Corrección ficticia')
   p.once('dialog',dialog=>void dialog.accept())
   let lostCorrection=false
   await p.route('**/api/intake/manage',async route=>{const result=await route.fetch();assert.equal(result.status(),200);lostCorrection=true;await route.abort('failed')},{times:1})
   await p.getByRole('button',{name:'Solicitar nueva declaración'}).click()
   await p.getByText(/No se pudo confirmar la operación/).waitFor();assert.equal(lostCorrection,true)
   await p.getByRole('button',{name:'Reintentar la misma operación'}).click()
   await p.getByText(/el código ya no está disponible/).waitFor()
   await p.getByLabel('Motivo de regeneración o revocación').fill('Regeneración ficticia')
   const regenerated=p.waitForResponse(r=>r.url().endsWith('/api/intake/manage') && r.request().method()==='POST')
   await p.getByRole('button',{name:'Regenerar código'}).click()
   const newRequest=await (await regenerated).json();assert.notEqual(newRequest.credential,created.credential)
   const oldStatus=await patientPage.evaluate(async token=>(await fetch('/api/public/intake/context',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:'{}'})).status,created.credential)
   assert.equal(oldStatus,410)
   const corrected=await pc.newPage();await corrected.goto(`http://localhost:3420/formulario-paciente#token=${newRequest.credential}`)
   await corrected.getByLabel('Nombres *').fill(declaredGiven);await corrected.getByLabel('Apellidos *').fill(declaredFamily)
   await corrected.getByLabel('Fecha de nacimiento *').fill('1990-01-01')
   await corrected.getByRole('button',{name:'Siguiente'}).click();await corrected.getByRole('radio',{name:'No sé'}).check()
   await corrected.getByLabel('Detalles (opcional)').fill('Corrección ficticia')
   await corrected.getByRole('button',{name:'Siguiente'}).click();await corrected.getByRole('checkbox',{name:/Acepto el texto/}).check()
   await corrected.getByRole('button',{name:'Enviar formulario'}).click();await corrected.getByText(/formulario de prueba fue recibido/).waitFor()
   await p.getByText(/Ficha recibida; falta revisión profesional/).waitFor({timeout:20000})
   assert.equal(sql(`select count(*) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}'`),'2')
   assert.equal(sql(`select count(*) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}' and r.supersedes_submission_id='${originalId}'`),'1')
   assert.equal(sql(`select count(*) from public.patient_intake_requests where appointment_id='${appointment}' and supersedes_submission_id='${originalId}'`),'2')
   assert.equal(sql(`select count(*) from public.patient_intake_requests where appointment_id='${appointment}' and supersedes_submission_id='${originalId}' and status='revoked'`),'1')
   assert.equal(sql(`select original_payload->'clinicalAnswers'->'fixtureQuestion'->>'value' from public.patient_intake_submissions where id='${originalId}'`),'unknown')
 }
 await p.getByRole('button',{name:'Abrir ficha inicial recibida'}).click()
 await p.getByText(declaredGiven,{exact:true}).first().waitFor()
 if (withAgeAlert) {
   await p.getByText(/No se declaró documento de identidad/).waitFor()
   await p.getByText(/edad calculada al recibir la declaración/).waitFor()
   await p.getByLabel('Motivo de aclaración o intervención administrativa').fill('Aclaración ficticia')
 }
 if (withHistory) {
   await p.getByText(/Hay respuestas distintas de la versión anterior/).waitFor()
   await p.getByText('Antecedente anterior · versión 1').click()
   await p.getByText(/Antecedente ficticio/).waitFor()
   assert.equal(await p.getByRole('checkbox',{name:fullIntake.clinicalFields.bruxism.label,exact:true}).count(),1)
 }
 if (fullIntake && process.env.ALQUIMIA_UNANSWERED_CONDITIONAL_FIXTURE === '1') {
   for (const key of ['hivTestResult','gestationWeeks']) {
     const label=fullIntake.clinicalFields[key].label
     assert.equal(await p.getByRole('checkbox',{name:label,exact:true}).count(),1)
     assert.equal(await p.locator('dt').filter({hasText:label}).locator('..').getByText('Sin respuesta',{exact:true}).count(),1)
   }
 }
 if (fullIntake) assert.equal(await p.getByText('Semana',{exact:true}).count(),1)
 if (withClarifications) await p.getByText(/requieren aclaración de contexto/).waitFor()
 await p.getByRole('group',{name:'Nombre completo'}).getByRole('radio',{name:'Aplicar declarado'}).check()
 await p.getByRole('group',{name:'Fecha de nacimiento'}).getByRole('radio',{name:'Aplicar declarado'}).check()
 const acknowledgments = fullIntake ? ['bruxism','hivTest','possiblePregnancy','smoking','hivTestResult','gestationWeeks','cigaretteCount','cigarettePeriod'] : ['fixtureQuestion']
 if (withClarifications) acknowledgments.push('drugAllergy','previousDentalAnesthesia','anesthesiaReaction')
 for (const key of acknowledgments) await p.getByRole('checkbox',{name:fullIntake?.clinicalFields[key].label ?? 'Pregunta ficticia',exact:true}).check()
 await p.getByRole('checkbox',{name:/Comprobé la identidad/}).check()
 await p.getByRole('checkbox',{name:/Revisé las respuestas/}).check()
 if (process.env.ALQUIMIA_UNICODE_FIXTURE === '1') {
   let droppedReview=false
   await p.route('**/api/intake/review-resolve',async route=>{const response=await route.fetch();assert.equal(response.status(),200);droppedReview=true;await route.abort('failed')},{times:1})
   await p.getByRole('button',{name:'Guardar revisión'}).click()
   await p.getByText(/No se pudo confirmar la revisión/).waitFor();assert.equal(droppedReview,true)
   await p.getByRole('button',{name:'Reintentar la misma revisión'}).click()
 } else await p.getByRole('button',{name:'Guardar revisión'}).click()
 await p.getByText(/Revisión guardada/).waitFor()
 if (withAgeAlert) {
   assert.equal(sql(`select birth_date::text from public.patient_intake_submissions where patient_id='${patient}'`),declaredBirth)
   assert.equal(sql(`select count(*) from public.patient_intake_reviews where patient_id='${patient}' and resolutions->>'reason'='Aclaración ficticia'`),'1')
 }
 if (chart) {
   await chart.reload()
   await chart.getByText('Revisión registrada; su vigencia se comprueba al iniciar la atención.').waitFor()
   assert.equal(await chart.getByRole('button',{name:'Marcar como revisada'}).count(),0)
   await chart.close()
 }
 assert.equal(sql(`select count(*) from public.patient_intake_reviews where patient_id='${patient}'`),'1')
 const expectedName=`${declaredGiven} ${declaredFamily}`.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/g,' ').trim()
 assert.equal(sql(`select encode(convert_to(normalized_name,'UTF8'),'hex') from public.patients where id='${patient}'`),Buffer.from(expectedName).toString('hex'))
 if (process.env.ALQUIMIA_UNICODE_FIXTURE === '1') {
   const directory=await p.context().newPage()
   await directory.goto(`http://localhost:3420/pacientes?q=${encodeURIComponent(expectedName)}`)
   await directory.locator(`a[href="/pacientes/${patient}"]`).waitFor()
   await directory.close()
 }

 await p.getByRole('button',{name:'INICIAR ATENCIÓN'}).click()
 await p.getByRole('button',{name:'Registrar editor clínico'}).waitFor()
 const sessionId=sql(`select id from public.clinical_sessions where patient_id='${patient}' and status='open'`)
 assert.match(sessionId,/^[0-9a-f-]{36}$/, 'La sesión debe estar abierta antes de consultar sus guardias')
 const objectsBefore=sql(`select count(*) from storage.objects where bucket_id='clinical' and name like '%/${patient}/%'`)
 const blockedUpload=await p.request.post(`http://localhost:3420/api/patients/${patient}/journal/files`,{
   headers:{origin:'http://localhost:3420'},multipart:{sessionId,category:'document',file:{name:'ficticio.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-fixture')}}})
 assert.equal(blockedUpload.status(),409)
 assert.equal(sql(`select count(*) from storage.objects where bucket_id='clinical' and name like '%/${patient}/%'`),objectsBefore)
 await p.getByRole('button',{name:'Registrar editor clínico'}).click()
 await p.getByText(/Editor registrado/).waitFor()
 let attachmentReplay
 if (withStorage) {
 const guardId=sql(`select id from public.clinical_edit_guards where session_id='${sessionId}' and state='editing'`)
 const attachmentKey=randomUUID(),attachment={sessionId,guardId,generation:'1',key:attachmentKey,category:'document',patientVisible:'true',file:{name:'ficticio.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-fixture')}}
 const attachmentUrl=`http://localhost:3420/api/patients/${patient}/clinical-attachments`
 const other=await browser.newContext(), otherPage=await other.newPage()
 await otherPage.goto('http://localhost:3420/login')
 await otherPage.getByLabel('Correo').fill('sergio@alquimia.test');await otherPage.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
 await otherPage.getByRole('button',{name:'Ingresar'}).click();await otherPage.waitForURL(u=>!u.pathname.startsWith('/login'))
 const otherDenied=await otherPage.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:attachment})
 assert.ok([403,404,409].includes(otherDenied.status()));await other.close()
 const denied=await p.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:{...attachment,key:randomUUID(),guardId:randomUUID()}})
 assert.equal(denied.status(),409)
 let intercepted=false
 await p.route(attachmentUrl,async route=>{const response=await route.fetch();assert.equal(response.status(),200);intercepted=true;await route.abort('failed')},{times:1})
 const lost=await p.evaluate(async ({url,sessionId,guardId,key})=>{
   const data=new FormData();data.set('sessionId',sessionId);data.set('guardId',guardId);data.set('generation','1');data.set('key',key)
   data.set('category','document');data.set('patientVisible','true');data.set('file',new File(['%PDF-fixture'],'ficticio.pdf',{type:'application/pdf'}))
   try {await fetch(url,{method:'POST',body:data});return false} catch {return true}
 },{url:attachmentUrl,sessionId,guardId,key:attachmentKey})
 assert.equal(lost,true);assert.equal(intercepted,true)
 const repeatedAttachment=await p.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:attachment})
 assert.equal(repeatedAttachment.status(),200);const attachmentReceipt=await repeatedAttachment.json()
 attachmentReplay=async()=>{const response=await p.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:attachment});return {status:response.status(),data:await response.json()}}
 const changed=await p.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:{...attachment,file:{name:'ficticio.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-fixturE')}}})
 assert.equal(changed.status(),409)
 assert.equal(sql(`select count(*) from public.patient_files where session_id='${sessionId}' and id='${attachmentReceipt.fileId}'`),'1')
 const tab=await p.context().newPage();await tab.goto('http://localhost:3420/api/health')
 const secondKey=randomUUID(), uploadInTab=async page=>page.evaluate(async ({url,sessionId,guardId,key})=>{
   const data=new FormData();data.set('sessionId',sessionId);data.set('guardId',guardId);data.set('generation','1');data.set('key',key)
   data.set('category','document');data.set('patientVisible','true');data.set('file',new File(['%PDF-second'],'segundo.pdf',{type:'application/pdf'}))
   try {return (await fetch(url,{method:'POST',body:data})).status} catch {return 0}
 },{url:attachmentUrl,sessionId,guardId,key:secondKey})
 const simultaneous=await Promise.all([uploadInTab(p),uploadInTab(tab)])
 assert.ok(simultaneous.every(status=>[200,503].includes(status)),`Unexpected concurrent statuses: ${simultaneous}`)
 const retrySecond=await p.request.post(attachmentUrl,{headers:{origin:'http://localhost:3420'},multipart:{...attachment,key:secondKey,file:{name:'segundo.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-second')}}})
 assert.equal(retrySecond.status(),200);const secondReceipt=await retrySecond.json()
 assert.equal(sql(`select count(*) from public.patient_files where protected_upload_id='${secondReceipt.uploadId}'`),'1')
 await tab.close()
 const uiKeyBefore=Number(sql(`select count(*) from public.patient_files where session_id='${sessionId}'`))
 try { await p.getByLabel('Archivo para adjuntar').setInputFiles({name:'ui.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-ui-fixture')}) }
 catch (error) { console.log('Attachment screen diagnostics:',new URL(p.url()).pathname,await p.locator('[role=alert], [role=status]').allTextContents()); throw error }
 assert.equal(await p.getByRole('button',{name:'Guardar nota y cambios dentales'}).isDisabled(),true)
 let uiIntercepted=false
 await p.route(attachmentUrl,async route=>{const response=await route.fetch();assert.equal(response.status(),200);uiIntercepted=true;await route.abort('failed')},{times:1})
 await p.getByRole('button',{name:'Guardar adjunto'}).click()
 await p.getByText(/No se pudo confirmar el adjunto/).waitFor();assert.equal(uiIntercepted,true)
 assert.equal(await p.getByRole('button',{name:'Guardar nota y cambios dentales'}).isDisabled(),true)
 await p.getByRole('button',{name:'Reintentar la misma operacion'}).click()
 await p.getByText('Adjunto guardado y confirmado.').waitFor()
 assert.equal(sql(`select count(*) from public.patient_files where session_id='${sessionId}'`),String(uiKeyBefore+1))
 assert.equal(sql(`select count(*) from storage.objects where bucket_id='clinical' and name like '%/${patient}/%'`),String(Number(objectsBefore)+3))
 const recoveryKey=randomUUID(), recoveryHash=createHash('sha256').update('%PDF-recovery').digest('hex')
 sql(`begin;set local role authenticated;select set_config('request.jwt.claims','{"sub":"${dentist}","role":"authenticated","aal":"aal2"}',true);
   select public.clinical_attachment_reserve('${sessionId}','${patient}','${guardId}',1,'${recoveryKey}','recovery.pdf','application/pdf',13,'${recoveryHash}','document',true,null);commit;`)
 p.once('dialog',dialog=>void dialog.accept());await p.reload()
 await p.getByText(/Carga pendiente/).waitFor()
 await p.getByLabel('Motivo de resoluci\u00f3n').fill('Recuperacion ficticia')
 await p.getByRole('checkbox',{name:/Entiendo que abandonar/}).check()
 assert.equal(await p.getByRole('button',{name:'Abandonar editor'}).isDisabled(),true)
 assert.equal(await p.getByRole('button',{name:'FINALIZAR Y COBRAR'}).isDisabled(),true)
 await p.getByLabel('Seleccionar el mismo archivo para reintentar').setInputFiles({name:'recovery.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-recovery')})
 await p.getByText('Adjunto guardado y confirmado.').waitFor()
 await p.getByRole('button',{name:'Actualizar editores pendientes'}).click()
 await p.getByLabel('Motivo de resoluci\u00f3n').fill('Recuperacion ficticia')
 await p.getByRole('checkbox',{name:/Entiendo que abandonar/}).check()
 await p.getByRole('button',{name:'Abandonar editor'}).click()
 await p.getByText('Editores pendientes:',{exact:false}).waitFor({state:'detached'})
 await p.getByRole('button',{name:'Registrar editor cl\u00ednico'}).click()
 await p.getByText(/Editor registrado/).waitFor()
 assert.equal(sql(`select count(*) from public.patient_files where session_id='${sessionId}'`),String(uiKeyBefore+2))

 }
 await p.getByLabel('Evolución / notas clínicas').fill('Evolución ficticia del recorrido completo')
 await p.getByRole('group',{name:'Cómo quieres ver los dientes'}).getByRole('button',{name:'Mapa dental'}).click()
 await p.getByRole('button',{name:/pieza 16:/}).click()
 await p.getByRole('dialog',{name:'Estado del diente'}).getByRole('button',{name:'Caries'}).click()
 await p.getByRole('button',{name:'Listo · volver al modelo'}).click()
 await p.getByRole('button',{name:'Guardar nota y cambios dentales'}).click()
 await p.getByText(/Guardado confirmado/).waitFor()
 await p.getByRole('button',{name:'Actualizar editores pendientes'}).click()
 await p.getByLabel('Motivo de resolución').fill('Confirmación ficticia')
 await p.getByRole('button',{name:'Confirmar guardado y resolver'}).click()
 await p.getByRole('button',{name:'Registrar editor clínico'}).waitFor()
 assert.equal(sql(`select count(*) from public.clinical_observation_saves where patient_id='${patient}' and change_count=1`),'1')
 assert.equal(sql(`select count(*) from public.clinical_messages where patient_id='${patient}' and body='Evolución ficticia del recorrido completo'`),'1')
 assert.equal(sql(`select state->>'condition' from public.clinical_tooth_heads where patient_id='${patient}' and tooth_fdi=16`),'caries')
 assert.equal(sql(`select count(*) from public.clinical_observation_saves s join public.clinical_messages m on m.id=s.message_id
   join public.clinical_tooth_events t on t.save_id=s.id where s.patient_id='${patient}' and m.body='Evolución ficticia del recorrido completo' and t.tooth_fdi=16`),'1')
 await p.getByRole('button',{name:'FINALIZAR Y COBRAR'}).click()
 await p.getByRole('button',{name:'Finalizar sin cobrar'}).click()
 await p.getByText('Atención finalizada',{exact:true}).waitFor()
 assert.equal(sql(`select status from public.encounters where patient_id='${patient}'`),'finished')
 assert.equal(sql(`select count(*) from public.appointments where patient_id='${patient}'`),withHistory?'2':'1')
 assert.equal(sql(`select count(*) from public.payments where patient_id='${patient}'`),'0')
 assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
 const done=p.getByRole('button',{name:'Listo',exact:true})
 if (await done.isVisible()) await done.click()
 await p.getByText('Atención finalizada',{exact:true}).waitFor()
 await p.getByLabel('Recomendación').fill('Seguimiento opcional ficticio después del cierre')
 await p.getByRole('button',{name:'Guardar propuesta'}).click()
 await p.getByText('Seguimiento opcional ficticio después del cierre',{exact:true}).waitFor()
 assert.equal(sql(`select count(*) from clinical_private.followup_proposals where patient_id='${patient}'`),'1')
 assert.equal(sql(`select count(*) from public.appointments where patient_id='${patient}'`),withHistory?'2':'1')
 assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
 if (withCancellation) {
   const slot=sql(`select to_char(local_start,'YYYY-MM-DD"T"HH24:MI') from (select (now() at time zone 'America/La_Paz')::date+n+time '10:00' local_start
     from generate_series(35,120) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5) slots
     where not exists(select 1 from public.appointments a where a.status not in ('cancelled','no_show') and (a.dentist_id='${dentist}' or a.cabinet_id='00000000-0000-4000-8000-0000000000b1')
       and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(local_start at time zone 'America/La_Paz',(local_start at time zone 'America/La_Paz')+interval '4 hours','[)')) limit 1`)
   assert.ok(slot,'No free fictional slot')
   await p.getByLabel('Fecha y hora en La Paz').fill(slot)
   p.once('dialog',dialog=>void dialog.accept())
   await p.getByRole('button',{name:'Confirmar cita'}).click()
   await p.getByText(/Cita registrada:/).waitFor()
   const future=sql(`select appointment_id from clinical_private.followup_proposals where patient_id='${patient}'`)
   assert.match(future,/^[0-9a-f-]{36}$/)
   const admin=await browser.newContext(), agenda=await admin.newPage()
   await agenda.goto('http://localhost:3420/login')
   await agenda.getByLabel('Correo').fill('doc@alquimia.test');await agenda.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
   await agenda.getByRole('button',{name:'Ingresar'}).click();await agenda.waitForURL(u=>!u.pathname.startsWith('/login'))
   await agenda.goto(`http://localhost:3420/agenda?date=${slot.slice(0,10)}&view=day&cita=${future}`)
   await agenda.getByRole('button',{name:'Cancelar cita'}).click()
   await agenda.getByLabel('Motivo de la cancelación').fill('Cancelacion ficticia')
   await agenda.getByRole('button',{name:'Confirmar',exact:true}).click()
   await agenda.getByLabel('Motivo de la cancelación').waitFor({state:'detached'})
   assert.equal(sql(`select status from public.appointments where id='${future}'`),'cancelled')
   assert.equal(sql(`select count(*) from public.appointment_events where appointment_id='${future}' and to_status='cancelled' and actor_id='00000000-0000-4000-8000-0000000000a1' and reason='Cancelacion ficticia'`),'1')
   await admin.close()
   await p.reload()
   await p.getByText(/Cita registrada:.*Cancelada/).waitFor()
   assert.equal(await p.getByRole('button',{name:'Confirmar cita'}).count(),0)
   assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
 }
 if (attachmentReplay) {
   const afterClose=await attachmentReplay();assert.equal(afterClose.status,200);assert.equal(afterClose.data.status,'committed')
   sql('update clinical_private.runtime set enabled=false')
   const disabled=await attachmentReplay();assert.equal(disabled.status,409)
 }
 if (withIntakeGate) {
   sql('update clinical_private.runtime set enabled=false')
   const wait=await p.request.post('http://localhost:3420/api/intake/wait',{headers:{origin:'http://localhost:3420'},data:{appointmentId:appointment}})
   assert.equal(wait.status(),503)
   const context=await patientPage.evaluate(async token=>(await fetch('/api/public/intake/context',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:'{}'})).status,created.credential)
   assert.equal(context,503)
   const otherPatient=randomUUID(),otherAppointment=randomUUID()
   sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${otherPatient}','${clinic}','Paciente compuerta ficticio','${dentist}','new');
     insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
     select '${otherAppointment}','${clinic}','${otherPatient}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
     from generate_series(((now() at time zone 'America/La_Paz')::date+time '18:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '23:50') at time zone 'America/La_Paz',interval '2 minutes') t
     where not exists(select 1 from public.appointments a where a.clinic_id='${clinic}' and a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1`)
   await p.goto(`http://localhost:3420/consulta/${otherAppointment}`)
   await p.getByRole('button',{name:'INICIAR ATENCIÓN'}).waitFor()
   assert.equal(await p.getByLabel('Formulario de prueba').count(),0)
   assert.equal(await p.getByRole('button',{name:'INICIAR ATENCIÓN'}).isDisabled(),false)
   await p.getByRole('button',{name:'INICIAR ATENCIÓN'}).click()
   await p.getByRole('button',{name:'FINALIZAR Y COBRAR'}).waitFor()
   assert.equal(sql(`select count(*) from public.encounters where appointment_id='${otherAppointment}' and status='in_progress'`),'1')
   assert.equal(sql(`select count(*) from public.patient_intake_submissions where patient_id='${otherPatient}'`),'0')
 }
 console.log('PASS complete local flow: QR, mobile intake, review, combined note/tooth save, close, and optional follow-up without debt.')
} finally { if (serverDiagnostics) console.log('Development server diagnostics:',serverDiagnostics); await browser?.close(); server.kill(); sql('update clinical_private.runtime set enabled=false'); assert.equal(sql('select enabled from clinical_private.runtime'),'f') }
