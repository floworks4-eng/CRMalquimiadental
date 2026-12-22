// Dedicated disposable PostgreSQL database; all claims and data are fictional.
import {spawn,spawnSync} from 'node:child_process'
import {readFileSync,readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
if(process.argv.length!==2) throw Error('No arguments accepted')
const root=dirname(dirname(fileURLToPath(import.meta.url))),container='alquimia_formulario_sql_dev',database='alquimia_start_test'
function docker(args,input){const r=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:8*1024*1024});if(r.status!==0)throw Error(r.stderr||r.stdout);return r.stdout.trim()}
const config=JSON.parse(docker(['inspect',container]))[0];assert.equal(config.Config.Labels?.['alquimia.formulario.local-only'],'true');assert.equal(config.State.Running,true)
if(docker(['exec',container,'psql','-h','/tmp','-U','postgres','-d','postgres','-At','-c',`select 1 from pg_database where datname='${database}'`])==='1')throw Error('Scratch database already exists')
docker(['exec',container,'createdb','-h','/tmp','-U','postgres',database])
const args=['exec','-i',container,'psql','-h','/tmp','-U','postgres','-d',database,'-X','-Atq','-v','ON_ERROR_STOP=1'],sql=q=>docker(args,q),read=p=>readFileSync(join(root,'supabase',p),'utf8')
function run(q){return new Promise((resolve,reject)=>{const p=spawn('docker',args);let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>resolve({code,out,err}));p.stdin.end(q)})}
const auth=q=>`begin;set local role authenticated;select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated","aal":"aal2"}',true);${q};commit;`
const execute=q=>sql(auth(q)).split('\n').filter(v=>v.startsWith('{')).map(v=>JSON.parse(v)).at(-1)
const digest=t=>createHash('sha256').update(t).digest('hex')
const service=q=>`begin;set local role service_role;${q};commit;`
async function hold(q){const promise=run(q.replace('commit;',"set local application_name='start-race-fixture'; select pg_sleep(1);commit;"));const until=Date.now()+12000;while(sql("select exists(select 1 from pg_stat_activity where application_name='start-race-fixture' and wait_event='PgSleep')")!=='t'){if(Date.now()>until)throw Error('Start race barrier timeout');await new Promise(r=>setTimeout(r,30))}return {promise}}
try{
  sql(read('tests/supabase-shim.sql').replace(/^create role .*;\r?$/gm,''))
  for(const f of readdirSync(join(root,'supabase','migrations')).filter(f=>f.endsWith('.sql')).sort())sql(`set search_path=public,extensions;begin;${read('migrations/'+f)}commit;`)
  sql(read('seed.dev.sql'));assert.equal(sql('select enabled from clinical_private.runtime'),'f');sql('update clinical_private.runtime set enabled=true')
  const a='00000000-0000-4000-8000-000000000201',b='00000000-0000-4000-8000-000000000202'
  sql(`update public.appointments set patient_id=(select patient_id from public.appointments where id='${a}') where id='${b}'`)
  const same=await Promise.all([run(auth(`select public.start_care('${a}')`)),run(auth(`select public.start_care('${a}')`))])
  assert.ok(same.every(r=>r.code===0),JSON.stringify(same));assert.equal(same[0].out.split('\n').at(-2),same[1].out.split('\n').at(-2))
  assert.equal(sql(`select count(*) from public.clinical_sessions where patient_id=(select patient_id from public.appointments where id='${a}') and status='open'`),'1')
  const other=await run(auth(`select public.start_encounter('${b}')`));assert.match(other.err,/MULTIPLE_OPEN_SESSIONS/)
  console.log('PASS real PostgreSQL: simultaneous starts recover one encounter/session; another appointment is blocked.')
  const clinic='00000000-0000-4000-8000-0000000000c1',dentist='00000000-0000-4000-8000-0000000000a2',form=randomUUID()
  sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
    values('${form}','${clinic}','fictional-race','{"fixtureOnly":true,"clinicalFields":{"fixtureQuestion":{"type":"answer"}}}','fixture','FICTICIO',sha256(convert_to('FICTICIO','UTF8')),'00000000-0000-4000-8000-0000000000a1')`)
  let slot=0
  function setup(){
    slot++;const patient=randomUUID(),appointment=randomUUID()
    sql(`insert into public.patients(id,clinic_id,full_name,status,primary_dentist_id) values('${patient}','${clinic}','Fictional race','new','${dentist}');
      insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at) values('${appointment}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',
      ((now() at time zone 'America/La_Paz')::date+time '01:00') at time zone 'America/La_Paz'+interval '${slot*4} minutes',
      ((now() at time zone 'America/La_Paz')::date+time '01:01') at time zone 'America/La_Paz'+interval '${slot*4} minutes')`)
    return {patient,appointment}
  }
  function prepare(v,previous=null){
    const supersede=previous?`'${previous}'`:'null', reason=previous?"'Fictional correction'":'null'
    return execute(`select public.intake_manage('prepare','${v.appointment}','${form}',null,'${randomUUID()}',0,null,${reason},${supersede})`)
  }
  function receive(prepared){
    const payload={submissionKey:randomUUID(),formVersion:'fictional-race',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:{fixtureQuestion:{value:'unknown',detail:null}},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
    return `select public.intake_receive(decode('${digest(prepared.credential)}','hex'),'${JSON.stringify(payload)}'::jsonb,true)`
  }
  function baseline(v){
    const initial=prepare(v);sql(service(receive(initial)))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${initial.requestId}'`)
    sql(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,answers_reviewed,patient_updated_at,patient_revision,appointment_snapshot,reviewed_by,previous_version)
      select '${clinic}','${v.patient}','${submission}','reviewed',true,true,updated_at,intake_revision,'{}','${dentist}',0 from public.patients where id='${v.patient}'`)
    return {submission,review:sql(`select id from public.patient_intake_reviews where submission_id='${submission}'`)}
  }
  {
    const v=setup(),old=baseline(v),correction=prepare(v,old.submission),{promise}=await hold(service(receive(correction)))
    const starting=run(auth(`select public.start_care('${v.appointment}')`));const [received,started]=await Promise.all([promise,starting])
    assert.equal(received.code,0,received.err);assert.match(started.err,/INTAKE_REVIEW_REQUIRED/)
    assert.equal(sql(`select count(*) from public.clinical_sessions where patient_id='${v.patient}'`),'0')
    console.log('PASS correction commits first: start waits then requires review of the new declaration.')
  }
  {
    const v=setup(),old=baseline(v),correction=prepare(v,old.submission),{promise}=await hold(auth(`select public.start_care('${v.appointment}')`))
    const receiving=run(service(receive(correction)));const [started,received]=await Promise.all([promise,receiving])
    assert.equal(started.code,0,started.err);assert.match(received.err,/INTAKE_UNAVAILABLE/)
    assert.equal(sql(`select count(*) from public.clinical_sessions where patient_id='${v.patient}'`),'1')
    assert.equal(sql(`select submission_id||':'||review_id from clinical_private.session_initial_review where session_id=(select id from public.clinical_sessions where patient_id='${v.patient}')`),`${old.submission}:${old.review}`)
    console.log('PASS start commits first: original reviewed declaration remains linked; stale correction is refused.')
  }
  {
    const patient=sql(`select patient_id from public.appointments where id='${a}'`)
    sql('update clinical_private.runtime set enabled=false')
    const oldWrite=auth(`select public.save_patient_tooth_state('${clinic}','${patient}',16,'caries','{}','${dentist}')`)
    const {promise}=await hold(oldWrite),activate=run('begin;update clinical_private.runtime set enabled=true;commit;')
    const [written,enabled]=await Promise.all([promise,activate]);assert.equal(written.code,0,written.err);assert.equal(enabled.code,0,enabled.err)
    const late=await run(auth(`select public.save_patient_tooth_state('${clinic}','${patient}',16,'sano','{}','${dentist}')`))
    assert.match(late.err,/CLINICAL_EDITOR_REQUIRED/)
    assert.equal(sql(`select condition::text from public.patient_tooth_states where patient_id='${patient}' and tooth_fdi=16`),'caries')
    console.log('PASS gate activation waits for old write; later legacy write is rejected.')
    const session=sql(`select id from public.clinical_sessions where patient_id='${patient}' and status='open'`)
    const context=execute(`select public.clinical_observation_context('${session}','${patient}')`)
    const editor=execute(`select public.clinical_editor_open('${session}','${patient}','${randomUUID()}','${randomUUID()}',${context.sessionRevision},${context.legacyRevision})`)
    const revision=context.teeth.find(t=>t.tooth===16).state.revision
    execute(`select public.clinical_observations_save('${session}','${patient}','${editor.guardId}',${editor.generation},${context.sessionRevision},${context.legacyRevision},'${randomUUID()}',null,'[{"tooth":16,"action":"clear","expectedRevision":${revision}}]'::jsonb)`)
    const projection=JSON.parse(sql(auth(`select public.clinical_dental_projection('${patient}')`)).split('\n').find(line=>line.startsWith('[')))
    assert.equal(projection.find(t=>t.tooth===16).state.kind,'unrecorded')
    assert.equal(sql(`select condition::text from public.patient_tooth_states where patient_id='${patient}' and tooth_fdi=16`),'caries')
    const forbidden=await run(auth(`select public.clinical_dental_projection('${randomUUID()}')`));assert.match(forbidden.err,/FORBIDDEN/)
    console.log('PASS projection preserves unrecorded over old caries and rejects unauthorized patient.')
  }
}finally{docker(['exec',container,'dropdb','-h','/tmp','-U','postgres','--force',database])}
