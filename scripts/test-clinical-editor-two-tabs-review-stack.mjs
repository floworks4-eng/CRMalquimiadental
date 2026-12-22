import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chromium, firefox } from 'playwright'
import assert from 'node:assert/strict'

const storageFixture = process.env.ALQUIMIA_STORAGE_FIXTURE === '1'
const project = storageFixture ? 'alquimia_storage_fixture_261221' : 'alquimia_review_fixture_261219'
const name = `supabase_db_${project}`
const inspect = JSON.parse(spawnSync('docker', ['inspect', name], { encoding: 'utf8' }).stdout)[0]
assert.equal(inspect.Config.Labels['com.supabase.cli.project'], project)
const sql = q => {
  const r = spawnSync('docker', ['exec', '-i', name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-Atq', '-v', 'ON_ERROR_STOP=1'], { input: q, encoding: 'utf8' })
  if (r.status !== 0) throw new Error('Fictional fixture SQL failed: ' + r.stderr)
  return r.stdout.trim()
}
assert.equal(sql('select enabled from clinical_private.runtime'), 'f')
assert.equal(sql("select count(*) from public.clinics where slug='alquimia-dev'"), '1')
assert.equal(sql("select count(*) from public.clinics where slug<>'alquimia-dev' and slug not like 'fixture-%'"), '0')
assert.equal(sql("select count(*) from auth.users where email not like '%@alquimia.test'"), '0')
const statusRun = spawnSync(process.execPath, ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'json', '--workdir', storageFixture ? '.local-dev/storage-fixture-http' : '.local-dev/review-fixture-http'], { encoding: 'utf8' })
if (statusRun.status !== 0) throw new Error('Cannot read local test stack status')
const status = JSON.parse(statusRun.stdout.slice(statusRun.stdout.indexOf('{'), statusRun.stdout.lastIndexOf('}') + 1))
assert.equal(status.API_URL, storageFixture ? 'http://127.0.0.1:57721' : 'http://127.0.0.1:57621')
const patient = randomUUID(), appointment = randomUUID(), encounter = randomUUID(), session = randomUUID()
const clinic = '00000000-0000-4000-8000-0000000000c1', dentist = '00000000-0000-4000-8000-0000000000a2'
let server, browser
try {
  sql(`begin;
    insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patient}','${clinic}','Paciente ficticio dos pestañas','${dentist}','active');
    insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
      select '${appointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',coalesce(max(ends_at),now())+interval '3 days',coalesce(max(ends_at),now())+interval '3 days 30 minutes','in_progress' from public.appointments;
    insert into public.encounters(id,clinic_id,patient_id,appointment_id,dentist_id) values('${encounter}','${clinic}','${patient}','${appointment}','${dentist}');
    insert into public.clinical_sessions(id,clinic_id,patient_id,encounter_id,title,created_by) values('${session}','${clinic}','${patient}','${encounter}','Sesión ficticia','${dentist}');
    insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
      select '${clinic}','${patient}','${encounter}',id,'in_progress',0,'${dentist}' from public.treatments where requires_tooth=false limit 1;
    update clinical_private.runtime set enabled=true; commit;`)
  server = spawn(process.execPath, ['node_modules/next/dist/bin/next', ...(process.env.ALQUIMIA_TEST_PRODUCTION === '1' ? ['start'] : ['dev', '--webpack']), '--hostname', '127.0.0.1', '--port', '3418'], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: status.API_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY, NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3418', NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'ignore',
  })
  for (let n = 0; n < 120; n++) {
    try { if ((await fetch('http://127.0.0.1:3418/api/health')).ok) break } catch {}
    if (n === 119) throw new Error('Next test server did not start')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  browser = process.env.ALQUIMIA_TEST_FIREFOX === '1' ? await firefox.launch({ headless: true }) : await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext()
  const a = await ctx.newPage()
  await a.goto('http://127.0.0.1:3418/login')
  await a.getByLabel('Correo').fill('valeria@alquimia.test')
  await a.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
  await a.getByRole('button', { name: 'Ingresar' }).click()
  await a.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 30000 })
  const b = await ctx.newPage()
  await Promise.all([a.goto(`http://127.0.0.1:3418/consulta/${appointment}`), b.goto(`http://127.0.0.1:3418/consulta/${appointment}`)])
  for (const page of [a, b]) {
    await page.getByRole('button', { name: 'Registrar editor clínico' }).click()
    await page.getByText(/Editor registrado/).waitFor()
  }
  await a.getByLabel('Evolución / notas clínicas').fill('Primera nota ficticia')
  await b.getByLabel('Evolución / notas clínicas').fill('Nota tardía ficticia')
  a.once('dialog', dialog => dialog.dismiss())
  await a.getByRole('link', { name: '← Consulta' }).click()
  assert.equal(new URL(a.url()).pathname, `/consulta/${appointment}`)
  let historyWarning = false
  a.once('dialog', dialog => { historyWarning = true; void dialog.dismiss() })
  await a.goBack({ timeout: 5000 }).catch(() => null)
  assert.equal(historyWarning, true, 'Back navigation should warn about the local draft')
  assert.equal(new URL(a.url()).pathname, `/consulta/${appointment}`)
  if (process.env.ALQUIMIA_TEST_SPA_BACK === '1') {
    await a.evaluate(() => { window.__fixtureNavigation = []; window.navigation?.addEventListener('navigate', event => window.__fixtureNavigation.push({type: event.navigationType, cancelable: event.cancelable})); history.pushState(null, '', location.pathname + '?fixture=1') })
    if (process.env.ALQUIMIA_TEST_IMMEDIATE_BACK !== '1') await a.getByText(/Editor registrado/).waitFor()
    const dialogPromise = a.waitForEvent('dialog', { timeout: 5000 })
    const back = a.goBack({ timeout: 5000 }).catch(() => null)
    const dialog = await dialogPromise
    await dialog.dismiss()
    await back
    assert.equal(new URL(a.url()).search, '?fixture=1')
  }
  await ctx.setOffline(true)
  await a.getByRole('button', { name: 'Guardar nota y cambios dentales' }).click()
  await a.getByText(/No se pudo confirmar el guardado/).waitFor()
  await ctx.setOffline(false)
  let responseDropped
  const dropped = new Promise(resolve => { responseDropped = resolve })
  await a.route(`**/consulta/${appointment}**`, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    assert.equal(response.status(), 200)
    await route.abort('failed')
    responseDropped()
  }, { times: 1 })
  await a.getByRole('button', { name: 'Reintentar la misma operación' }).click()
  await Promise.race([dropped, new Promise((_, reject) => setTimeout(() => reject(new Error('No se interceptó la respuesta de prueba')), 30000).unref())])
  await a.getByText(/El resultado sigue sin confirmarse/).waitFor()
  await a.getByRole('button', { name: 'Consultar recibo' }).click()
  await a.getByText(/Guardado confirmado/).waitFor()
  await b.getByRole('button', { name: 'Guardar nota y cambios dentales' }).click()
  await b.getByText(/No se pudo confirmar el guardado/).waitFor()
  await b.getByRole('button', { name: 'Consultar recibo' }).click()
  await b.getByText(/Todavía no hay recibo confirmado/).waitFor()
  await b.getByRole('button', { name: 'Actualizar editores pendientes' }).click()
  await b.getByLabel('Motivo de resolución').fill('Prueba ficticia de abandono')
  await b.getByRole('checkbox', { name: /Entiendo que abandonar/ }).check()
  await b.getByRole('button', { name: 'Abandonar editor' }).click()
  await b.getByRole('button', { name: 'Abandonar editor' }).waitFor({ state: 'detached' })
  const abandonedGuard = sql(`select id from public.clinical_edit_guards where session_id='${session}' and resolution='abandoned'`)
  const late = spawnSync('docker', ['exec', '-i', name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-Atq', '-v', 'ON_ERROR_STOP=1'], {
    encoding: 'utf8', input: `begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"${dentist}","role":"authenticated","aal":"aal2"}',true); select public.clinical_observations_save('${session}','${patient}','${abandonedGuard}',1,1,0,'${randomUUID()}','Nota tardía ficticia','[]'::jsonb,null); commit;`,
  })
  assert.notEqual(late.status, 0)
  assert.match(late.stderr, /OBS_EDITOR_INVALIDATED/)
  await a.getByRole('button', { name: 'Actualizar editores pendientes' }).click()
  await a.getByLabel('Motivo de resolución').fill('Confirmación ficticia')
  await a.getByRole('button', { name: 'Confirmar guardado y resolver' }).click()
  await a.getByRole('button', { name: 'Registrar editor clínico' }).waitFor()
  await a.getByText('Editores pendientes:', { exact: false }).waitFor({ state: 'detached' })
  await a.getByRole('button', { name: 'FINALIZAR Y COBRAR' }).waitFor({ state: 'visible' })
  await a.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent.includes('FINALIZAR Y COBRAR'))?.disabled)
  await a.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)))
  await a.reload()
  await a.getByText('Primera nota ficticia', { exact: true }).waitFor()
  assert.equal(await a.getByLabel('Evolución / notas clínicas').inputValue(), '')
  if (process.env.ALQUIMIA_TEST_HISTORY_DIRECTIONS === '1') {
    await a.getByRole('button', { name: /Registrar editor/ }).click()
    await a.getByText(/Editor registrado/).waitFor()
    await a.getByLabel(/Evoluci/).fill('Fictional draft for history test')
    const previousSearch = new URL(a.url()).search
    await a.evaluate(() => history.pushState(null, '', location.pathname + '?history-fixture=1'))
    const backDialog = a.waitForEvent('dialog', { timeout: 5000 })
    const back = a.goBack({ timeout: 5000 }).catch(() => null)
    await (await backDialog).accept(); await back
    await a.waitForFunction(search => location.search === search, previousSearch, { timeout: 5000 })
    assert.equal(await a.getByLabel(/Evoluci/).inputValue(), 'Fictional draft for history test')
    const forwardDialog = a.waitForEvent('dialog', { timeout: 5000 })
    const forward = a.goForward({ timeout: 5000 }).catch(() => null)
    await (await forwardDialog).dismiss(); await forward
    assert.equal(new URL(a.url()).search, previousSearch)
    assert.equal(await a.getByLabel(/Evoluci/).inputValue(), 'Fictional draft for history test')
    await a.getByRole('button', { name: 'Actualizar editores pendientes' }).click()
    await a.getByLabel(/Motivo de resoluci/).fill('Fictional history test cleanup')
    await a.getByRole('checkbox', { name: /Entiendo que abandonar/ }).check()
    await a.getByRole('button', { name: 'Abandonar editor' }).click()
    await a.getByText('Editores pendientes:', { exact: false }).waitFor({state:'detached'})
    console.log('PASS history: accepted back and cancelled forward preserve the same-document draft.')
  }
  if (process.env.ALQUIMIA_TEST_EXIT_RECOVERY === '1') {
    await a.getByRole('button', { name: /Registrar editor/ }).click()
    await a.getByText(/Editor registrado/).waitFor()
    await a.getByLabel(/Evoluci/).fill('Fictional interrupted draft')
    const leaveDialog = a.waitForEvent('dialog', { timeout: 5000 })
    const leave = a.getByRole('link', { name: /Consulta/ }).first().click()
    await (await leaveDialog).accept(); await leave
    await a.waitForURL(url => url.pathname === '/consulta', { timeout: 10000 })
    await a.goto(`http://127.0.0.1:3418/consulta/${appointment}`)
    await a.getByText('Editores pendientes:', { exact: false }).waitFor()
    await a.getByLabel(/Motivo de resoluci/).fill('Fictional recovery after exit')
    await a.getByRole('checkbox', { name: /Entiendo que abandonar/ }).check()
    await a.getByRole('button', { name: 'Abandonar editor' }).click()
    await a.getByText('Editores pendientes:', { exact: false }).waitFor({state:'detached'})
    console.log('PASS navigation: accepted exit, interrupted editor recovered and explicitly abandoned.')
  }
  assert.equal(sql(`select count(*) from public.clinical_observation_saves where session_id='${session}'`), '1')
  assert.equal(sql(`select count(*) from public.clinical_edit_guards where session_id='${session}' and state<>'resolved'`), '0')
  console.log('PASS two real browser tabs: navigation cancelled, offline retry, discarded committed response and recovered receipt, stale second save and late write rejected, abandon and confirmation; one committed batch.')
} finally {
  await browser?.close()
  server?.kill()
  sql('update clinical_private.runtime set enabled=false')
  assert.equal(sql('select enabled from clinical_private.runtime'), 'f')
}
