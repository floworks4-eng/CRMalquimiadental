// Isolated real-Postgres upgrade and multi-connection tests. No arbitrary URLs/remote target.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

if (process.argv.length !== 2) throw new Error('No se admiten argumentos ni destinos adicionales.')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const container = 'alquimia_formulario_sql_dev'
const database = 'alquimia_intake_upgrade_test'
const label = 'alquimia.formulario.local-only'
const migration = '20261125003653_patient_initial_intake_schema.sql'
function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  return result.stdout.trim()
}
const inspected = JSON.parse(docker(['inspect', container]))[0]
if (inspected.Config.Labels?.[label] !== 'true' || !inspected.State.Running) throw new Error('Contenedor local no autorizado o detenido.')
const args = ['exec', '-i', container, 'psql', '-h', '/tmp', '-U', 'postgres', '-d', database, '-X', '-At', '-v', 'ON_ERROR_STOP=1']
const sql = query => docker(args, query)
const read = file => readFileSync(join(root, 'supabase', file), 'utf8')
function concurrent(query) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let output = '', error = ''
    child.stdout.on('data', data => { output += data })
    child.stderr.on('data', data => { error += data })
    child.on('error', reject)
    child.on('close', code => resolve({ code, output, error }))
    child.stdin.end(query)
  })
}
// Fixed scratch DB in the verified disposable container, never the application development DB.
if (sqlDatabaseExists()) throw new Error(`Ya existe ${database}; revisar su propietario antes de retirar una ejecución interrumpida.`)
function sqlDatabaseExists() {
  return docker(['exec', container, 'psql', '-h', '/tmp', '-U', 'postgres', '-d', 'postgres', '-X', '-At', '-c',
    `select 1 from pg_database where datname='${database}'`]) === '1'
}
docker(['exec', container, 'createdb', '-h', '/tmp', '-U', 'postgres', database])
try {
  // Roles are cluster-wide and already exist in the dedicated dev container.
  sql(read('tests/supabase-shim.sql').replace(/^create role .*;\r?$/gm, ''))
  const files = readdirSync(join(root, 'supabase', 'migrations')).filter(f => f.endsWith('.sql')).sort()
  for (const file of files.filter(f => f < migration)) sql(`set search_path=public,extensions; begin; ${read(`migrations/${file}`)} commit;`)
  sql(read('seed.dev.sql'))
  sql(`insert into public.anamnesis_versions(clinic_id,patient_id,notes)
    values('00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101','Historia ficticia previa');
    insert into public.clinical_sessions(clinic_id,patient_id,title,created_by)
    select '00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101','Manual histórica ficticia','00000000-0000-4000-8000-0000000000a2' from generate_series(1,2);`)
  const snapshot = `select md5(jsonb_build_object(
    'patients',(select jsonb_agg(to_jsonb(p)-array['intake_revision','given_names','family_names','identity_document','marital_status','occupation','landline_phone'] order by id) from public.patients p),
    'anamnesis',(select jsonb_agg(to_jsonb(a)-array['intake_submission_id','declared_answers'] order by id) from public.anamnesis_versions a),
    'sessions',(select jsonb_agg(to_jsonb(s) order by id) from public.clinical_sessions s),
    'contactIndex',(select indexdef from pg_indexes where indexname='patients_phone_unique'),
    'patientAcl',(select relacl::text from pg_class where oid='public.patients'::regclass))::text);`
  const before = sql(snapshot)
  sql(`begin; ${read(`migrations/${migration}`)} commit;`)
  assert.equal(sql(snapshot), before, 'El upgrade modificó datos históricos o restricciones de contacto')
  console.log('PASS: actualización con pacientes, anamnesis y dos sesiones manuales abiertas anteriores, sin alterar datos ni contacto.')
  const insertAnamnesis = `begin; insert into public.anamnesis_versions(clinic_id,patient_id,notes)
    values('00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101','Concurrencia ficticia'); select pg_sleep(0.2); commit;`
  const previousCount = Number(sql(`select count(*) from public.anamnesis_versions where patient_id='00000000-0000-4000-8000-000000000101'`))
  const outcomes = await Promise.all(Array.from({ length: 4 }, () => concurrent(insertAnamnesis)))
  assert.ok(outcomes.every(r => r.code === 0), JSON.stringify(outcomes))
  assert.equal(sql(`select count(distinct version)=count(*) and count(*)=${previousCount + 4} and max(version)-min(version)+1=count(*)
    from public.anamnesis_versions where patient_id='00000000-0000-4000-8000-000000000101'`), 't')
  console.log('PASS: cuatro conexiones simultáneas crean versiones consecutivas sin colisión.')

  sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
    values('00000000-0000-4000-8000-000000009001','00000000-0000-4000-8000-0000000000c1','fixture-only',
      '{"clinicalFields":{"fixtureQuestion":{"type":"answer"}}}','fixture-only','FICTICIO sin validez jurídica',sha256(convert_to('FICTICIO sin validez jurídica','UTF8')),'00000000-0000-4000-8000-0000000000a1');
    insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at)
    values('00000000-0000-4000-8000-000000009002','00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101',
      '00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000b1',
      ((now() at time zone 'America/La_Paz')::date+time '00:20') at time zone 'America/La_Paz',
      ((now() at time zone 'America/La_Paz')::date+time '00:21') at time zone 'America/La_Paz');
    insert into public.patient_intake_requests(id,clinic_id,patient_id,appointment_id,dentist_id,form_version_id,token_hash,appointment_snapshot,patient_updated_at,created_by)
    values('00000000-0000-4000-8000-000000009003','00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101',
      '00000000-0000-4000-8000-000000009002','00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-000000009001',
      sha256(convert_to('token ficticio','UTF8')),'{}',now(),'00000000-0000-4000-8000-0000000000a2');`)
  const submit = `begin; do $$ declare s uuid:=gen_random_uuid(); av uuid:=gen_random_uuid(); ac uuid:=gen_random_uuid(); begin
    insert into public.patient_intake_submissions(id,clinic_id,patient_id,request_id,form_version_id,anamnesis_id,acceptance_id,submission_key,payload_hash,original_payload,
      given_names,family_names,birth_date,identification,age_years,age_reference_date)
    values(s,'00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101',
      '00000000-0000-4000-8000-000000009003','00000000-0000-4000-8000-000000009001',av,ac,gen_random_uuid(),sha256(convert_to('{}','UTF8')),'{}',
      'Nombre ficticio','Apellido','1990-04-12','{}',extract(year from age((now() at time zone 'America/La_Paz')::date,date '1990-04-12')),(now() at time zone 'America/La_Paz')::date);
    insert into public.anamnesis_versions(id,clinic_id,patient_id,source,intake_submission_id,declared_answers)
    values(av,'00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000000101','patient_intake',s,'{"fixtureQuestion":{"value":"unknown","detail":null}}');
    insert into public.patient_intake_acceptances(id,submission_id,patient_id,clinic_id,form_version_id,acceptance_version,accepted,accepted_text,accepted_text_hash,
      mechanism,signer_role,signer,accepted_payload_hash,accepted_at)
    values(ac,s,'00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-000000009001',
      'fixture-only',true,'FICTICIO sin validez jurídica',sha256(convert_to('FICTICIO sin validez jurídica','UTF8')),'explicit_button_v1','patient',
      '{"givenNames":"Nombre ficticio","familyNames":"Apellido"}',sha256(convert_to('{}','UTF8')),now());
    update public.patient_intake_requests set status='consumed',consumed_at=now() where id='00000000-0000-4000-8000-000000009003';
    perform pg_sleep(0.2); end $$; commit;`
  const submissions = await Promise.all([concurrent(submit), concurrent(submit)])
  assert.equal(submissions.filter(r => r.code === 0).length, 1, JSON.stringify(submissions))
  assert.match(submissions.find(r => r.code !== 0).error, /FORM_UNAVAILABLE/)
  assert.equal(sql(`select count(*) from public.patient_intake_submissions`), '1')
  console.log('PASS: doble envío con conexiones reales confirma una sola declaración completa.')
  const reviewing = `begin; insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,
    answers_reviewed,patient_updated_at,appointment_snapshot,reviewed_by,previous_version)
    select s.clinic_id,s.patient_id,s.id,'reviewed',true,true,p.updated_at,'{}','00000000-0000-4000-8000-0000000000a2',0
    from public.patient_intake_submissions s join public.patients p on p.id=s.patient_id; select pg_sleep(0.2); commit;`
  const reviews = await Promise.all([concurrent(reviewing), concurrent(reviewing)])
  assert.equal(reviews.filter(r => r.code === 0).length, 1, JSON.stringify(reviews))
  assert.match(reviews.find(r => r.code !== 0).error, /REVIEW_REVISION_CONFLICT/)
  console.log('PASS: dos revisiones con la misma versión base no se sobrescriben; una recibe conflicto.')
  const requests = ['00000000-0000-4000-8000-000000009005', '00000000-0000-4000-8000-000000009006']
  for (const [i, request] of requests.entries()) {
    sql(`do $$ declare appointment uuid:=gen_random_uuid(); begin
      insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at)
      select appointment,clinic_id,patient_id,dentist_id,cabinet_id,starts_at+interval '${i + 1} minutes',ends_at+interval '${i + 1} minutes'
      from public.appointments where id='00000000-0000-4000-8000-000000009002';
      insert into public.patient_intake_requests(id,clinic_id,patient_id,appointment_id,dentist_id,form_version_id,token_hash,appointment_snapshot,patient_updated_at,created_by)
      select '${request}',clinic_id,patient_id,appointment,dentist_id,form_version_id,sha256(convert_to('${request}','UTF8')),
        '{}',patient_updated_at,created_by from public.patient_intake_requests where id='00000000-0000-4000-8000-000000009003';
    end $$;`)
  }
  const differentAppointments = await Promise.all(requests.map(request => concurrent(submit.replaceAll('00000000-0000-4000-8000-000000009003', request))))
  assert.ok(differentAppointments.every(r => r.code === 0), JSON.stringify(differentAppointments))
  assert.equal(sql(`select count(*) from public.patient_intake_submissions`), '3')
  console.log('PASS: dos citas distintas del mismo paciente reciben versiones simultáneas sin deadlock ni mezcla.')
  sql(`insert into public.clinical_edit_guards(id,clinic_id,patient_id,session_id,editor_id,actor_id,base_revision)
    select '00000000-0000-4000-8000-000000009004',clinic_id,patient_id,id,gen_random_uuid(),created_by,1
    from public.clinical_sessions order by id limit 1;`)
  const closing = await concurrent(`update public.clinical_sessions set status='closed' where id=(select session_id from public.clinical_edit_guards);`)
  assert.notEqual(closing.code, 0)
  assert.match(closing.error, /EDITOR_UNRESOLVED/)
  sql(`update public.clinical_edit_guards set state='resolved',resolved_at=now(),resolved_by='00000000-0000-4000-8000-0000000000a1',
    resolution='abandoned',abandonment_acknowledged=true,resolution_reason='Advertencia y revisión ficticias confirmadas';`)
  const late = await concurrent(`update public.clinical_edit_guards set state='saving',generation=1,operation_key=gen_random_uuid();`)
  assert.notEqual(late.code, 0)
  assert.match(late.error, /INVALID_EDITOR_TRANSITION/)
  sql(`update public.clinical_sessions set status='closed' where id=(select session_id from public.clinical_edit_guards);`)
  console.log('PASS: editor pendiente bloquea cierre; resolución con motivo cerca generación y rechaza reactivación tardía.')
  const anonCount = sql(`select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'))`)
  assert.equal(anonCount, '0')
  console.log('PASS: RLS y grants sin acceso anónimo de tablas en PostgreSQL real.')
} finally {
  docker(['exec', container, 'dropdb', '-h', '/tmp', '-U', 'postgres', database])
}
