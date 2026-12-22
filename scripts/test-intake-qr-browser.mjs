import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import sharp from 'sharp'
import jsQR from 'jsqr'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const container = 'supabase_db_alquimia_autonomo_261219'
const raw = spawnSync('docker', ['inspect', container], { encoding: 'utf8' })
const inspect = JSON.parse(raw.stdout)[0]
assert.equal(inspect.Config.Labels['com.supabase.cli.project'], 'alquimia_autonomo_261219')
function sql(input) {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-Atq', '-v', 'ON_ERROR_STOP=1'], { input, encoding: 'utf8' })
  if (result.status !== 0) throw new Error('Fixture SQL error: ' + result.stderr)
  return result.stdout.trim()
}
assert.equal(sql("select count(*) from auth.users where email not like '%@alquimia.test'"), '0')
assert.equal(sql('select enabled from clinical_private.runtime'), 'f')
const workdir = resolve('../CRMalquimiadental-integracion/.local-dev/autonomo-intake-http')
const s = spawnSync(process.execPath, ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json', '--workdir', workdir], { encoding: 'utf8' })
assert.equal(s.status, 0)
const status = JSON.parse(s.stdout.slice(s.stdout.indexOf('{'), s.stdout.lastIndexOf('}') + 1))
assert.equal(status.API_URL, 'http://127.0.0.1:57421')
const clinic = '00000000-0000-4000-8000-0000000000c1', dentist = '00000000-0000-4000-8000-0000000000a2'
const patient = randomUUID(), appointment = randomUUID(), form = randomUUID(), version = 'fixture-qr-' + randomUUID().slice(0, 8)
sql(`begin;
 insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patient}','${clinic}','Ficha ficticia QR','${dentist}','new');
 insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
 select '${appointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
 from generate_series(((now() at time zone 'America/La_Paz')::date+time '18:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '23:50') at time zone 'America/La_Paz',interval '2 minutes') t
 where not exists(select 1 from public.appointments a where a.clinic_id='${clinic}' and a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1;
 insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
 values('${form}','${clinic}','${version}','{"fixtureOnly":true,"clinicalFields":{"fixtureQuestion":{"type":"answer","label":"Pregunta ficticia"}}}','fixture','Texto ficticio sin validez',sha256(convert_to('Texto ficticio sin validez','UTF8')),'00000000-0000-4000-8000-0000000000a1'); commit;`)
const production = process.env.ALQUIMIA_TEST_PRODUCTION === '1'
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next',...(production ? ['start'] : ['dev','--webpack']),'--hostname','127.0.0.1','--port','3415'], { env: { ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: status.API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: 'http://localhost:3415', INTAKE_LOCAL_ENABLED: '1', INTAKE_IP_HASH_SECRET: 'local-fixture-secret-not-for-production', NEXT_TELEMETRY_DISABLED: '1' }, stdio:['ignore','pipe','pipe'] })
let serverDiagnostics = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { serverDiagnostics += String(data).split('\n').filter(line => /fast refresh|full reload|error/i.test(line)).map(line=>line.replace(/[A-Za-z0-9_-]{43}/g,'[redacted]')).join('\n') })
let browser
try {
 for (let n=0;n<120;n++) { try { if ((await fetch('http://127.0.0.1:3415/api/health')).ok) break } catch {} if(n===119) throw Error('Server unavailable'); await new Promise(r=>setTimeout(r,500)) }
 // Compile both routes before browser contexts connect to the dev server.
 if (!production && process.env.ALQUIMIA_TEST_COLD !== '1') {
   await fetch('http://localhost:3415/formulario-paciente')
   await fetch('http://localhost:3415/api/public/intake/context',{method:'POST',headers:{origin:'http://localhost:3415','content-type':'application/json'},body:'{}'})
 }
 browser = await chromium.launch({channel:'chrome',headless:true})
 const professional = await browser.newContext(), p = await professional.newPage()
 await p.goto('http://localhost:3415/login')
 await p.getByLabel('Correo').fill('valeria@alquimia.test'); await p.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
 await p.getByRole('button',{name:'Ingresar'}).click(); await p.waitForURL(u=>!u.pathname.startsWith('/login'))
 await p.goto(`http://localhost:3415/consulta/${appointment}`)
 await p.getByLabel('Formulario de prueba').selectOption({label:version})
 const response = p.waitForResponse(r=>r.url().endsWith('/api/intake/manage') && r.request().method()==='POST')
 await p.getByRole('button',{name:'Preparar evaluación'}).click()
 const created = await (await response).json()
 assert.equal(created.created,true)
 const svg = p.locator('svg:has(title:text("Código QR para el formulario de prueba"))')
 await svg.waitFor()
 const png=await svg.screenshot(), pixels=await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject:true})
 const qr=jsQR(new Uint8ClampedArray(pixels.data),pixels.info.width,pixels.info.height)
 assert.equal(qr?.data === `http://localhost:3415/formulario-paciente#token=${created.credential}`, true, 'El QR no corresponde a la solicitud ficticia')
 assert.equal(await p.evaluate(token=>document.body.innerText.includes(token),created.credential),false)
 assert.equal(sql(`select count(*) from public.encounters where appointment_id='${appointment}'`),'0')
 const pc = await browser.newContext({viewport:{width:375,height:812},isMobile:true}), patientPage=await pc.newPage()
 patientPage.on('request', r=>{ if(r.isNavigationRequest()) console.log('Fixture document request:',new URL(r.url()).pathname) })
 patientPage.on('console', message=>{ if(/fast refresh|full reload|reloading/i.test(message.text())) console.log('Fixture browser diagnostic:',message.text().replace(/[A-Za-z0-9_-]{43}/g,'[redacted]')) })
 patientPage.on('response', r=>{ if(r.url().endsWith('/api/public/intake/context')) console.log('Context fixture status:',r.status()) })
 await patientPage.goto(qr.data)
 try { await patientPage.getByText('Identificación',{exact:true}).waitFor({timeout:15000}) } catch(error) {
   console.log('Patient screen state:', await patientPage.locator('[role=alert], [role=status]').allTextContents()); throw error
 }
 await patientPage.waitForFunction(() => location.hash === '', null, { timeout: 8000 })
 await patientPage.getByLabel('Nombres *').fill('Paciente'); await patientPage.getByLabel('Apellidos *').fill('Ficticio')
 await patientPage.getByLabel('Fecha de nacimiento *').fill('1990-01-01')
 await patientPage.getByRole('button',{name:'Siguiente'}).click(); await patientPage.getByRole('radio').nth(2).check()
 await patientPage.getByRole('button',{name:'Siguiente'}).click(); await patientPage.getByRole('checkbox',{name:/Acepto el texto/}).check()
 const submitResponse = patientPage.waitForResponse(r=>r.url().endsWith('/api/public/intake/submit') && r.request().method()==='POST')
 await patientPage.getByRole('button',{name:'Enviar formulario'}).click()
 const submitted = await submitResponse
 if (!submitted.ok()) console.log('Fixture submission status:', submitted.status(), JSON.stringify(await submitted.json()))
 await patientPage.getByText(/formulario de prueba fue recibido/).waitFor()
 await p.getByText(/Ficha recibida; falta revisión profesional/).waitFor({timeout:20000})
 assert.equal(sql(`select count(*) from public.encounters where appointment_id='${appointment}'`),'0')
 assert.equal(sql(`select count(*) from public.patient_intake_submissions s join public.patient_intake_requests r on r.id=s.request_id where r.appointment_id='${appointment}'`),'1')
 console.log('PASS real QR decode, professional preparation, independent mobile patient, committed reception and no session start.')
} finally { if (serverDiagnostics) console.log('Development server diagnostics:',serverDiagnostics); await browser?.close(); server.kill() }
