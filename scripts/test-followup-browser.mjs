// Isolated fictitious stack only; no reset or remote connection.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const container = 'supabase_db_alquimia_review_fixture_261219'
const inspected = JSON.parse(spawnSync('docker',['inspect',container],{encoding:'utf8'}).stdout)[0]
assert.equal(inspected.Config.Labels['com.supabase.cli.project'],'alquimia_review_fixture_261219')
function sql(input) {
  const result=spawnSync('docker',['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-Atq','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8'})
  if(result.status!==0) throw Error('Fictional local SQL failed; output suppressed.')
  return result.stdout.trim()
}
assert.equal(sql('select enabled from clinical_private.runtime'),'f')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261220010552'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221012522'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221013049'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221023842'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221024442'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221204406'"),'1')
assert.equal(sql("select count(*) from supabase_migrations.schema_migrations where version='20261221205817'"),'1')
const raw=spawnSync(process.execPath,['node_modules/supabase/dist/supabase.js','status','-o','json','--workdir','.local-dev/review-fixture-http'],{encoding:'utf8'}).stdout
const status=JSON.parse(raw.slice(raw.indexOf('{'),raw.lastIndexOf('}')+1))
assert.equal(status.API_URL,'http://127.0.0.1:57621')
const patient=randomUUID(), appointment=randomUUID(), clinic='00000000-0000-4000-8000-0000000000c1', dentist='00000000-0000-4000-8000-0000000000a2'
const treatment=sql(`select id from public.treatments where clinic_id='${clinic}' and active order by id limit 1`)
sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id,status) values('${patient}','${clinic}','Paciente seguimiento ficticio','${dentist}','active');
insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
select '${appointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',t,t+interval '1 minute','checked_in'::public.appointment_status
from generate_series(((now() at time zone 'America/La_Paz')::date+time '18:00') at time zone 'America/La_Paz',((now() at time zone 'America/La_Paz')::date+time '23:50') at time zone 'America/La_Paz',interval '2 minutes') t
where not exists(select 1 from public.appointments a where a.dentist_id='${dentist}' and a.status not in ('cancelled','no_show') and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(t,t+interval '1 minute','[)')) limit 1`)
const slot=sql(`select to_char(local_start,'YYYY-MM-DD"T"HH24:MI') from (select (now() at time zone 'America/La_Paz')::date+n+time '10:00' local_start
  from generate_series(35,120) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5) slots
  where not exists(select 1 from public.appointments a where a.status not in ('cancelled','no_show') and (a.dentist_id='${dentist}' or a.cabinet_id='00000000-0000-4000-8000-0000000000b1')
    and tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(local_start at time zone 'America/La_Paz',(local_start at time zone 'America/La_Paz')+interval '4 hours','[)')) limit 1`)
assert.ok(slot,'No free fictitious slot found')
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port','3417'],{env:{...process.env,
  NEXT_PUBLIC_SUPABASE_URL:status.API_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY:status.ANON_KEY,SUPABASE_SERVICE_ROLE_KEY:status.SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL:'http://localhost:3417',NEXT_TELEMETRY_DISABLED:'1'},stdio:'ignore'})
let browser
try {
  sql('update clinical_private.runtime set enabled=true')
  for(let n=0;n<120;n++){try{if((await fetch('http://127.0.0.1:3417/api/health')).ok)break}catch{} if(n===119)throw Error('Local application unavailable');await new Promise(r=>setTimeout(r,500))}
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({viewport:{width:390,height:844}})
  await page.goto('http://localhost:3417/login')
  await page.getByLabel('Correo').fill('valeria@alquimia.test');await page.getByLabel('Contraseña').fill('DevOnly-Alquimia-2026!')
  await page.getByRole('button',{name:'Ingresar'}).click();await page.waitForURL(u=>!u.pathname.startsWith('/login'))
  await page.goto(`http://localhost:3417/consulta/${appointment}`)
  await page.getByRole('button',{name:'INICIAR ATENCIÓN'}).click()
  await page.getByText('Seguimiento opcional').waitFor()
  await page.getByLabel('Recomendación').fill('Seguimiento ficticio verificable')
  assert.equal(await page.getByRole('button',{name:'FINALIZAR Y COBRAR'}).isDisabled(),true)
  await page.getByLabel('Tratamiento para cotizar (opcional)').selectOption(treatment)
  await page.getByRole('button',{name:'Guardar propuesta'}).click()
  await page.getByText('Seguimiento ficticio verificable',{exact:true}).waitFor()
  assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
  assert.equal(sql(`select count(*) from public.appointments where patient_id='${patient}'`),'1')
  const originalPrice=sql(`select quoted_price_cents from clinical_private.followup_proposals where patient_id='${patient}'`)
  sql(`update public.treatments set price_cents=price_cents+101 where id='${treatment}'`)
  await page.reload();await page.getByText('Seguimiento ficticio verificable',{exact:true}).waitFor()
  assert.equal(sql(`select quoted_price_cents from clinical_private.followup_proposals where patient_id='${patient}'`),originalPrice)
  await page.getByRole('button',{name:'Crear nueva versión'}).click()
  await page.getByRole('button',{name:'Guardar nueva versión'}).click()
  await page.getByText(/Cotización versión 2/).waitFor()
  assert.equal(sql(`select count(*) from clinical_private.followup_proposals where patient_id='${patient}' and quote_version=2 and quoted_price_cents=${Number(originalPrice)+101} and previous_proposal_id is not null`),'1')
  assert.equal(sql(`select count(*) from clinical_private.followup_proposals where patient_id='${patient}' and quote_version=1 and quoted_price_cents=${Number(originalPrice)}`),'1')
  await page.getByLabel('Fecha y hora en La Paz').fill(slot)
  page.once('dialog',dialog=>dialog.accept())
  await page.getByRole('button',{name:'Confirmar cita'}).click()
  await page.getByText(/Cita registrada:/).waitFor()
  assert.equal(sql(`select count(*) from public.appointments where patient_id='${patient}'`),'2')
  assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
  const futureAppointment=sql(`select appointment_id from clinical_private.followup_proposals where patient_id='${patient}' and quote_version=2`)
  // Finish the first visit without treatment, then change the catalog again.
  await page.getByRole('button',{name:'Registrar editor clínico'}).click()
  await page.getByText(/Editor registrado/).waitFor()
  await page.getByLabel('Evolución / notas clínicas').fill('Nota ficticia antes del seguimiento')
  await page.getByRole('button',{name:'Guardar nota y cambios dentales'}).click()
  await page.getByText(/Guardado confirmado/).waitFor()
  await page.getByRole('button',{name:'Actualizar editores pendientes'}).click()
  await page.getByLabel('Motivo de resolución').fill('Confirmación ficticia')
  await page.getByRole('button',{name:'Confirmar guardado y resolver'}).click()
  await page.getByRole('button',{name:'Registrar editor clínico'}).waitFor()
  await page.getByRole('button',{name:'FINALIZAR Y COBRAR'}).click()
  await page.getByRole('button',{name:'Finalizar sin cobrar'}).click()
  await page.getByText('Atención finalizada',{exact:true}).waitFor()
  assert.equal(sql(`select count(*) from public.invoices where patient_id='${patient}'`),'0')
  sql(`update public.treatments set price_cents=price_cents+202 where id='${treatment}'`)
  await page.goto(`http://localhost:3417/consulta/${futureAppointment}`)
  await page.getByText(/Cotización registrada versión 2/).waitFor()
  await page.getByText(/Al iniciar, el importe confirmado pasará/).waitFor()
  await page.getByRole('button',{name:'INICIAR ATENCIÓN'}).click()
  await page.getByText(/importe confirmado está aplicado/).waitFor()
  const futureEncounter=sql(`select id from public.encounters where appointment_id='${futureAppointment}'`)
  assert.equal(sql(`select price_cents from public.treatment_plan_items where encounter_id='${futureEncounter}' and treatment_id='${treatment}'`),String(Number(originalPrice)+101))
  // Simulate an out-of-band stale amount in this fictional database; only an
  // explicit audited reconciliation may restore the confirmed quote.
  const planId=sql(`select id from public.treatment_plan_items where encounter_id='${futureEncounter}' and treatment_id='${treatment}'`)
  sql(`update public.treatment_plan_items set price_cents=price_cents+1 where id='${planId}'`)
  await page.reload()
  await page.getByText(/cotización necesita conciliación antes de finalizar/).waitFor()
  assert.equal(await page.getByRole('button',{name:'FINALIZAR Y COBRAR'}).isDisabled(),true)
  await page.getByLabel('Tratamiento del plan').selectOption(planId)
  await page.getByLabel('Motivo de conciliación').fill('Conciliación ficticia de prueba')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByRole('button',{name:'Aplicar cotización confirmada'}).click()
  await page.getByText(/importe confirmado está aplicado/).waitFor()
  assert.equal(sql(`select count(*) from clinical_private.followup_quote_reconciliations where encounter_id='${futureEncounter}'`),'1')
  assert.equal(sql(`select price_cents from public.treatment_plan_items where id='${planId}'`),String(Number(originalPrice)+101))
  sql(`update public.treatment_plan_items set status='planned' where id='${planId}'`)
  const replacement=sql(`insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
    values('${clinic}','${patient}','${futureEncounter}','${treatment}','in_progress',0,'${dentist}') returning id`)
  await page.reload()
  await page.getByText(/Retíralo antes de asignar/).waitFor()
  assert.equal(await page.getByRole('button',{name:'FINALIZAR Y COBRAR'}).isDisabled(),true)
  await page.getByText('Próximas sesiones',{exact:true}).locator('..').getByRole('button',{name:/Quitar/}).click()
  await page.getByText(/Retíralo antes de asignar/).waitFor({state:'detached'})
  await page.getByLabel('Tratamiento del plan').selectOption(replacement)
  await page.getByLabel('Motivo de conciliación').fill('Sustitución ficticia de prueba')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByRole('button',{name:'Aplicar cotización confirmada'}).click()
  await page.getByText(/importe confirmado está aplicado/).waitFor()
  assert.equal(sql(`select count(*) from clinical_private.followup_quote_reconciliations where encounter_id='${futureEncounter}'`),'2')
  assert.equal(sql(`select price_cents from public.treatment_plan_items where id='${replacement}'`),String(Number(originalPrice)+101))
  await page.getByRole('button',{name:'FINALIZAR Y COBRAR'}).click()
  await page.getByRole('button',{name:'Finalizar sin cobrar'}).click()
  await page.getByText('Atención finalizada',{exact:true}).waitFor()
  assert.equal(sql(`select total_cents from public.invoices where encounter_id='${futureEncounter}'`),String(Number(originalPrice)+101))
  assert.equal(sql(`select count(*) from public.payments where patient_id='${patient}'`),'0')
  console.log('PASS local browser/Auth: confirmed quote, explicit reconciliation and invoice retain price despite tariff changes.')
} finally {
  await browser?.close(); server.kill()
  sql('update clinical_private.runtime set enabled=false')
  assert.equal(sql('select enabled from clinical_private.runtime'),'f')
}
