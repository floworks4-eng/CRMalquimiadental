// Task 5: real PostgreSQL connections, fictional data and JWT SQL shim (no HTTP Auth).
// Fixed scratch database in the labelled disposable container; no remote URL accepted.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

if (process.argv.length !== 2) throw new Error('No additional targets or arguments accepted.')
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const container='alquimia_integracion_tmp_20261219', database='alquimia_observations_test'
const clinic='00000000-0000-4000-8000-0000000000c1', dentist='00000000-0000-4000-8000-0000000000a2'
const admin='00000000-0000-4000-8000-0000000000a1'
const migration='20261203220032_clinical_observation_batches.sql'
function docker(args,input) {
  const r=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:8*1024*1024})
  if(r.error) throw r.error
  if(r.status!==0) throw new Error(r.stderr||r.stdout)
  return r.stdout.trim()
}
const inspected=JSON.parse(docker(['inspect',container]))[0]
assert.equal(inspected.Config.Labels?.['alquimia.formulario.local-only'],'true')
assert.equal(inspected.State.Running,true)
const args=['exec','-i',container,'psql','-h','/tmp','-U','postgres','-d',database,'-X','-Atq','-v','ON_ERROR_STOP=1']
const sql=q=>docker(args,q)
const read=p=>readFileSync(join(root,'supabase',p),'utf8')
const quote=v=>v===null?'null':"'"+String(v).replaceAll("'","''")+"'"
const json=v=>quote(JSON.stringify(v))+'::jsonb'
function connection(q) {
  return new Promise((resolve,reject)=>{
    const p=spawn('docker',args,{stdio:['pipe','pipe','pipe']});let output='',error=''
    p.stdout.on('data',d=>{output+=d});p.stderr.on('data',d=>{error+=d})
    p.on('error',reject);p.on('close',code=>resolve({code,output,error}));p.stdin.end(q)
  })
}
const auth=(q,uid=dentist,hold=false)=>`begin; set local role authenticated;
  select set_config('request.jwt.claims',${json({sub:uid,role:'authenticated',aal:'aal2'})}::text,true);
  ${q}; ${hold?"set local application_name='obs-race'; select pg_sleep(1);":''} commit;`
const result=r=>JSON.parse(r.trim().split('\n').filter(l=>l.startsWith('{')).at(-1))
const rpc=(q,uid=dentist)=>result(sql(auth(q,uid)))
async function held(q) {
  const pending=connection(auth(q,dentist,true))
  const deadline=Date.now()+10000
  while(sql("select exists(select 1 from pg_stat_activity where application_name='obs-race' and wait_event='PgSleep')")!=='t') {
    if(Date.now()>deadline) throw new Error('Race barrier did not open')
    await new Promise(r=>setTimeout(r,20))
  }
  return {pending}
}
let slot=0
function fixture(patient=randomUUID()) {
  const a=randomUUID(),e=randomUUID(),session=randomUUID();slot++
  sql(`insert into public.patients(id,clinic_id,full_name,primary_dentist_id) values('${patient}','${clinic}','Fictional PG observation','${dentist}') on conflict(id) do nothing;
    insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,starts_at,ends_at,status)
    values('${a}','${clinic}','${patient}','${dentist}','00000000-0000-4000-8000-0000000000b1',
      date '2027-01-01'+interval '${slot*2} minutes',date '2027-01-01'+interval '${slot*2+1} minutes','in_progress');
    insert into public.encounters(id,clinic_id,patient_id,appointment_id,dentist_id) values('${e}','${clinic}','${patient}','${a}','${dentist}');
    insert into public.clinical_sessions(id,clinic_id,patient_id,encounter_id,title,created_by) values('${session}','${clinic}','${patient}','${e}','Fictional PG','${dentist}');`)
  return {patient,session,appointment:a,encounter:e}
}
const ctx=v=>rpc(`select public.clinical_observation_context('${v.session}','${v.patient}')`)
const open=(v,c)=>rpc(`select public.clinical_editor_open('${v.session}','${v.patient}','${randomUUID()}','${randomUUID()}',${c.sessionRevision},${c.legacyRevision})`)
const change=(c,condition='caries')=>({tooth:16,expectedRevision:c.teeth.find(t=>t.tooth===16).state.revision,action:'set',condition,surfaces:[]})
const save=(v,c,g,key,changes=[change(c)],note='FICTIONAL_PG_NOTE')=>`select public.clinical_observations_save('${v.session}','${v.patient}','${g.guardId}',${g.generation},${c.sessionRevision},${c.legacyRevision},'${key}',${quote(note)},${json(changes)})`
const resolve=(v,g,key,action='confirm_saved')=>`select public.clinical_editor_resolve('${v.session}','${v.patient}','${g.guardId}',${g.generation},'${action}',${quote(key)},'${randomUUID()}','Fictional explicit resolution',true)`
const close=v=>`update public.clinical_sessions set status='closed' where id='${v.session}'`
const count=v=>sql(`select (select count(*) from public.clinical_observation_saves where patient_id='${v.patient}')||':'||(select count(*) from public.clinical_tooth_events where patient_id='${v.patient}')||':'||(select count(*) from public.clinical_messages where patient_id='${v.patient}')`)
const exists=docker(['exec',container,'psql','-h','/tmp','-U','postgres','-d','postgres','-X','-At','-c',`select 1 from pg_database where datname='${database}'`])
if(exists==='1') throw new Error('Scratch database already exists; inspect interrupted run before removing it.')
docker(['exec',container,'createdb','-h','/tmp','-U','postgres',database])
try {
  sql(read('tests/supabase-shim.sql').replace(/^create role .*;\r?$/gm,''))
  const files=readdirSync(join(root,'supabase','migrations')).filter(f=>f.endsWith('.sql')).sort()
  for(const f of files.filter(f=>f<migration)) sql(`set search_path=public,extensions; begin; ${read('migrations/'+f)} commit;`)
  sql(read('seed.dev.sql'))
  const legacy=fixture()
  sql(`insert into public.clinical_messages(clinic_id,patient_id,session_id,body,created_by) values('${clinic}','${legacy.patient}','${legacy.session}','Fictional previous note','${dentist}');
    insert into public.patient_tooth_states(clinic_id,patient_id,tooth_fdi,condition,updated_by) values('${clinic}','${legacy.patient}',16,'caries','${dentist}');`)
  const snapshot=()=>sql(`select md5(jsonb_build_object('patients',(select jsonb_agg(to_jsonb(x) order by id) from public.patients x),'notes',(select jsonb_agg(to_jsonb(x)-'observation_save_id' order by id) from public.clinical_messages x),'teeth',(select jsonb_agg(to_jsonb(x) order by id) from public.patient_tooth_states x),'acl',(select relacl::text from pg_class where oid='public.patient_tooth_states'::regclass))::text)`)
  const before=snapshot();sql(`begin; ${read('migrations/'+migration)} commit;`);assert.equal(snapshot(),before)
  // Exercise races against the complete local development schema, not only task 5.
  for(const f of files.filter(f=>f>migration)) sql(`set search_path=public,extensions; begin; ${read('migrations/'+f)} commit;`)
  assert.equal(sql('select enabled from clinical_private.runtime'),'f')
  sql('update clinical_private.runtime set enabled=true') // Scratch database only.
  console.log('PASS upgrade preserves old records/grants; new circuit defaults disabled.')

  {
    const v=fixture(),c=ctx(v),g=open(v,c),key=randomUUID(),q=save(v,c,g,key)
    const {pending}=await held(q), second=connection(auth(q))
    const outcomes=await Promise.all([pending,second]);assert.ok(outcomes.every(r=>r.code===0),JSON.stringify(outcomes))
    assert.equal(result(outcomes[0].output).receipt,result(outcomes[1].output).receipt);assert.equal(count(v),'1:1:1')
    // Ignore both responses, recover through receipt, then retry the identical command.
    assert.equal(rpc(`select public.clinical_observation_receipt('${v.session}','${v.patient}','${g.guardId}','${key}')`).state,'committed')
    assert.equal(rpc(q).receipt,result(outcomes[0].output).receipt)
    assert.match((await connection(auth(save(v,c,g,key,[change(c)],'different')))).error,/OBS_KEY_CONFLICT/)
    rpc(resolve(v,g,key));sql(`${close(v)}; update public.encounters set status='finished' where id='${v.encounter}'; update public.appointments set status='completed' where id='${v.appointment}';`)
    const v2=fixture(v.patient),c2=ctx(v2),g2=open(v2,c2);rpc(save(v2,c2,g2,randomUUID(),[change(c2,'obturacion')]))
    assert.equal(sql(`select string_agg(after_state->>'condition',',' order by revision) from public.clinical_tooth_events where patient_id='${v.patient}'`),'caries,obturacion')
    console.log('PASS concurrent duplicate, changed-key content, lost reply recovery and successive sessions preserve history.')
  }
  {
    const v=fixture(),c=ctx(v),g=open(v,c),g2=open(v,c)
    const {pending}=await held(save(v,c,g,randomUUID()))
    const outcomes=await Promise.all([pending,connection(auth(save(v,c,g2,randomUUID())))])
    assert.equal(outcomes.filter(r=>r.code===0).length,1);assert.match(outcomes[1].error,/OBS_REVISION_CONFLICT/);assert.equal(count(v),'1:1:1')
    console.log('PASS competing editors serialize; stale revision fails without partial write.')
  }
  for(const saveFirst of [true,false]) {
    const v=fixture(),c=ctx(v),g=open(v,c),key=randomUUID(),s=save(v,c,g,key),a=resolve(v,g,null,'abandon')
    const {pending}=await held(saveFirst?s:a)
    const outcomes=await Promise.all([pending,connection(auth(saveFirst?a:s))])
    assert.equal(outcomes[0].code,0);assert.notEqual(outcomes[1].code,0)
    assert.match(outcomes[1].error,saveFirst?/OBS_ALREADY_COMMITTED/:/OBS_EDITOR_INVALIDATED/)
    assert.equal(count(v),saveFirst?'1:1:1':'0:0:0')
    if(saveFirst) rpc(resolve(v,g,key),admin)
    assert.equal(sql(`select count(*) from public.clinical_edit_guards where id='${g.guardId}' and state='resolved'`),'1')
  }
  console.log('PASS both save/abandon orderings fence late writes and forbid abandoning committed evidence.')
  {
    const v=fixture(),c=ctx(v),g=open(v,c),key=randomUUID()
    const {pending}=await held(save(v,c,g,key))
    const outcomes=await Promise.all([pending,connection(close(v))])
    assert.equal(outcomes[0].code,0);assert.match(outcomes[1].error,/EDITOR_UNRESOLVED/)
    rpc(resolve(v,g,key));sql(close(v))
    assert.match((await connection(auth(save(v,ctx(v),g,randomUUID())))).error,/OBS_SESSION_CLOSED/)
    console.log('PASS concurrent close waits and fails while saved operation is unresolved; closed session rejects new writes.')
  }
  {
    const v=fixture(),c=ctx(v),g=open(v,c),key=randomUUID()
    sql(`create function public.fixture_fail_save() returns trigger language plpgsql as $$ begin raise exception 'FICTIONAL_PG_NOTE'; end $$;
      create trigger fixture_fail_save after insert on public.clinical_observation_saves for each row execute function public.fixture_fail_save();`)
    const failure=await connection(auth(save(v,c,g,key)));assert.match(failure.error,/OBS_STORAGE_FAILURE/);assert.doesNotMatch(failure.error,/FICTIONAL_PG_NOTE/)
    assert.equal(count(v),'0:0:0');assert.equal(sql(`select state from public.clinical_edit_guards where id='${g.guardId}'`),'editing')
    sql('drop trigger fixture_fail_save on public.clinical_observation_saves; drop function public.fixture_fail_save()')
    rpc(save(v,c,g,key));rpc(resolve(v,g,key))
    let c2=ctx(v),g2=open(v,c2),k2=randomUUID();rpc(save(v,c2,g2,k2,[{tooth:16,action:'clear',expectedRevision:1}]));rpc(resolve(v,g2,k2))
    assert.equal(ctx(v).teeth.find(t=>t.tooth===16).state.kind,'unrecorded')
    c2=ctx(v);g2=open(v,c2);rpc(save(v,c2,g2,randomUUID(),[change(c2,'sano')]))
    assert.equal(sql(`select string_agg(after_state->>'kind',',' order by revision) from public.clinical_tooth_events where patient_id='${v.patient}'`),'marked,unrecorded,healthy')
    assert.equal(sql(`select count(*) from public.audit_log where entity_type in ('clinical_observation_saves','clinical_tooth_events') and "after"::text like '%FICTIONAL_PG_NOTE%'`),'0')
    console.log('PASS injected storage rollback, sanitized error/audit and clear versus healthy with retained evidence.')
  }
  assert.equal(sql(`select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where (n.nspname='clinical_private' or c.relname in ('clinical_observation_saves','clinical_tooth_heads','clinical_tooth_events')) and c.relkind='r' and (not c.relrowsecurity or has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'))`),'0')
  console.log('PASS no direct anonymous access and RLS on all new tables. Real PostgreSQL tests completed; Auth claims were simulated in SQL.')
} finally {
  docker(['exec',container,'dropdb','-h','/tmp','-U','postgres','--force',database])
}
