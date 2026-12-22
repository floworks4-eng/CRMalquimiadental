// Isolated PostgreSQL tests. Auth claims are simulated; no network target is accepted.
import {spawn,spawnSync} from 'node:child_process'
import {readFileSync,readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
if(process.argv.length!==2) throw Error('No arguments allowed')
const root=dirname(dirname(fileURLToPath(import.meta.url))),container='alquimia_integracion_tmp_20261219',database='alquimia_finish_test'
function docker(args,input){const r=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:8*1024*1024});if(r.status!==0)throw Error(r.stderr||r.stdout);return r.stdout.trim()}
const inspect=JSON.parse(docker(['inspect',container]))[0]
assert.equal(inspect.Config.Labels?.['alquimia.formulario.local-only'],'true');assert.equal(inspect.State.Running,true)
if(docker(['exec',container,'psql','-h','/tmp','-U','postgres','-d','postgres','-At','-c',`select 1 from pg_database where datname='${database}'`])==='1')throw Error('Scratch database already exists')
docker(['exec',container,'createdb','-h','/tmp','-U','postgres',database])
const args=['exec','-i',container,'psql','-h','/tmp','-U','postgres','-d',database,'-X','-Atq','-v','ON_ERROR_STOP=1']
const sql=q=>docker(args,q),read=p=>readFileSync(join(root,'supabase',p),'utf8')
function concurrent(q){return new Promise((resolve,reject)=>{const p=spawn('docker',args);let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>resolve({code,out,err}));p.stdin.end(q)})}
const dentist='00000000-0000-4000-8000-0000000000a2',admin='00000000-0000-4000-8000-0000000000a1'
const auth=(q,uid=dentist,hold=false)=>`begin;set local role authenticated;select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated","aal":"aal2"}',true);${q};${hold?"set local application_name='finish-race';select pg_sleep(1);":''}commit;`
const rpc=(q,uid=dentist)=>sql(auth(q,uid)).split('\n').at(-1)
async function held(q){const promise=concurrent(auth(q,dentist,true));const until=Date.now()+12000;while(sql("select exists(select 1 from pg_stat_activity where application_name='finish-race' and wait_event='PgSleep')")!=='t'){if(Date.now()>until)throw Error('Race barrier timeout');await new Promise(r=>setTimeout(r,30))}return {promise}}
try {
  sql(read('tests/supabase-shim.sql').replace(/^create role .*;\r?$/gm,''))
  for(const f of readdirSync(join(root,'supabase','migrations')).filter(f=>f.endsWith('.sql')).sort())sql(`set search_path=public,extensions;begin;${read('migrations/'+f)}commit;`)
  sql(read('seed.dev.sql'));assert.equal(sql('select enabled from clinical_private.runtime'),'f');sql('update clinical_private.runtime set enabled=true')
  const appointments=['00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000202']
  sql(`update public.appointments set treatment_id=(select id from public.treatments where code='limpieza') where id='${appointments[0]}'`)
  sql(`update public.appointments set patient_id=(select patient_id from public.appointments where id='${appointments[0]}') where id='${appointments[1]}'`)
  rpc("select public.receive_stock((select id from public.supply_items where name='Guantes de nitrilo'),10,null,'2099-01-01'::date)",admin)
  const start=a=>rpc(`select public.start_care('${a}')->>'encounterId'`)
  // Reproduce preexisting sessions from the old circuit before enabling the new one.
  sql('update clinical_private.runtime set enabled=false')
  const e=start(appointments[0]),e2=start(appointments[1])
  sql('update clinical_private.runtime set enabled=true')
  const call=(id,key)=>`select public.finish_care_financial('${id}','${key}','cash',5000,0,null,null)`
  const {promise:first}=await held(call(e,'fixture-key-1')); const legacy=await concurrent(auth(`select public.finish_encounter('${e}','legacy-key')`));assert.match(legacy.err,/UNIFIED_FINISH_REQUIRED/)
  const same=concurrent(auth(call(e,'fixture-key-1'))),different=concurrent(auth(call(e,'fixture-key-2')))
  const outcomes=await Promise.all([first,same,different]);assert.equal(outcomes.filter(x=>x.code===0).length,2);assert.match(outcomes.find(x=>x.code!==0).err,/FINISH_KEY_CONFLICT/)
  assert.equal(sql(`select (select count(*) from public.invoices where encounter_id='${e}')||':'||(select count(*) from public.payments where invoice_id=(select id from public.invoices where encounter_id='${e}'))`),'1:1')
  assert.equal(Number(sql(`select coalesce(sum(-delta),0) from public.stock_movements where ref_id='${e}' and supply_item_id=(select id from public.supply_items where name='Guantes de nitrilo')`)),2)
  const receipt=JSON.parse(rpc(call(e,'fixture-key-1')));assert.equal(receipt.paidCents,5000);assert.equal(receipt.balanceCents,receipt.totalCents-5000)
  assert.equal(sql(`select count(*) from public.treatment_plan_items where encounter_id='${e2}' and status='in_progress'`),'1')
  assert.match((await concurrent(auth(`select public.finish_care('${e2}','fixture-key')`))).err,/UNIFIED_FINISH_REQUIRED/)
  console.log('PASS real PostgreSQL: identical and different keys, mixed legacy routes, one invoice/payment, receipt and other encounter intact.')
  const wrong=await concurrent(auth(call(e2,'wrong-actor'),'00000000-0000-4000-8000-0000000000a3'));assert.notEqual(wrong.code,0)
  const invalid=await concurrent(auth(`select public.finish_care_financial('${e2}','invalid-key','cash',999999999,0,null,null)`,admin));assert.match(invalid.err,/INVALID_PAYLOAD/)
  assert.equal(sql(`select count(*) from public.invoices where encounter_id='${e2}'`),'0')
  console.log('PASS invalid payment and unauthorized professional leave no invoice.')
  sql("create function public.fixture_payment_failure() returns trigger language plpgsql as $$ begin raise exception 'fixture failure'; end $$; create trigger fixture_payment_failure before insert on public.payments for each row execute function public.fixture_payment_failure()")
  const before=sql(`select jsonb_build_array((select count(*) from public.invoices),(select count(*) from public.payments),(select count(*) from public.transactions),(select count(*) from public.stock_movements),(select count(*) from public.stock_consumption_deficits),(select status from public.encounters where id='${e2}'),(select status from public.appointments where id='${appointments[1]}'),(select status from public.clinical_sessions where encounter_id='${e2}'))::text`)
  const failure=await concurrent(auth(`select public.finish_care_financial('${e2}','rollback-fixture','cash',5000,0,null,null)`));assert.notEqual(failure.code,0);assert.match(failure.err,/fixture failure/)
  const after=sql(`select jsonb_build_array((select count(*) from public.invoices),(select count(*) from public.payments),(select count(*) from public.transactions),(select count(*) from public.stock_movements),(select count(*) from public.stock_consumption_deficits),(select status from public.encounters where id='${e2}'),(select status from public.appointments where id='${appointments[1]}'),(select status from public.clinical_sessions where encounter_id='${e2}'))::text`)
  assert.equal(after,before);sql('drop trigger fixture_payment_failure on public.payments;drop function public.fixture_payment_failure()')
  console.log('PASS real PostgreSQL: injected payment failure rolls back invoice, payment, stock, deficits and visit state.')
  const session=sql(`select id from public.clinical_sessions where encounter_id='${e2}'`),patient=sql(`select patient_id from public.encounters where id='${e2}'`)
  const context=JSON.parse(rpc(`select public.clinical_observation_context('${session}','${patient}')`))
  const guard=JSON.parse(rpc(`select public.clinical_editor_open('${session}','${patient}',gen_random_uuid(),gen_random_uuid(),${context.sessionRevision},${context.legacyRevision})`))
  const saveKey='00000000-0000-4000-8000-000000009501'
  const save=`select public.clinical_observations_save('${session}','${patient}','${guard.guardId}',${guard.generation},${context.sessionRevision},${context.legacyRevision},'${saveKey}','Fictional note','[]'::jsonb)`
  const {promise:saving}=await held(save),closing=concurrent(auth(`select public.finish_care_financial('${e2}','guard-race',null,0,0,null,null)`))
  const [saved,closed]=await Promise.all([saving,closing]);assert.equal(saved.code,0);assert.match(closed.err,/EDITOR_UNRESOLVED/)
  assert.equal(sql(`select count(*) from public.invoices where encounter_id='${e2}'`),'0')
  const resolve=`select public.clinical_editor_resolve('${session}','${patient}','${guard.guardId}',${guard.generation},'confirm_saved','${saveKey}',gen_random_uuid(),'Fictional confirmation',false)`
  const {promise:resolving}=await held(resolve),finishAfter=concurrent(auth(`select public.finish_care_financial('${e2}','after-resolve',null,0,0,null,null)`))
  const [resolved,finished]=await Promise.all([resolving,finishAfter]);assert.equal(resolved.code,0);assert.equal(finished.code,0,finished.err)
  console.log('PASS real PostgreSQL: concurrent observation save blocks closure; resolved editor permits closure.')
  {
    const clinic='00000000-0000-4000-8000-0000000000c1',supply='00000000-0000-4000-8000-000000009601',treatment='00000000-0000-4000-8000-000000009602'
    const patients=['00000000-0000-4000-8000-000000009611','00000000-0000-4000-8000-000000009612'], visits=['00000000-0000-4000-8000-000000009621','00000000-0000-4000-8000-000000009622']
    sql(`insert into public.supply_items(id,clinic_id,name,unit) values('${supply}','${clinic}','Fictional shared stock','unit');
      insert into public.treatments(id,clinic_id,code,name,duration_min,price_cents,requires_tooth) values('${treatment}','${clinic}','fixture-shared','Fictional treatment',30,1000,false);
      insert into public.treatment_supplies(clinic_id,treatment_id,supply_item_id,qty) values('${clinic}','${treatment}','${supply}',2);
      insert into public.patients(id,clinic_id,full_name,status,primary_dentist_id) values('${patients[0]}','${clinic}','Fixture A','active','${dentist}'),('${patients[1]}','${clinic}','Fixture B','active','${dentist}');
      insert into public.appointments(id,clinic_id,patient_id,dentist_id,cabinet_id,treatment_id,starts_at,ends_at) values
      ('${visits[0]}','${clinic}','${patients[0]}','${dentist}','00000000-0000-4000-8000-0000000000b1','${treatment}','2099-01-02 14:00+00','2099-01-02 14:30+00'),
      ('${visits[1]}','${clinic}','${patients[1]}','${dentist}','00000000-0000-4000-8000-0000000000b1','${treatment}','2099-01-02 14:30+00','2099-01-02 15:00+00');`)
    rpc(`select public.receive_stock('${supply}',3,null,'2099-12-31'::date)`,admin)
    sql('update clinical_private.runtime set enabled=false')
    const firstEncounter=start(visits[0]),secondEncounter=start(visits[1])
    sql('update clinical_private.runtime set enabled=true')
    const finish=id=>`select public.finish_care_financial('${id}','fixture-shared-close',null,0,0,null,null)`
    const heldFirst=await held(finish(firstEncounter)), second=concurrent(auth(finish(secondEncounter)))
    const [one,two]=await Promise.all([heldFirst.promise,second]);assert.equal(one.code,0,one.err);assert.equal(two.code,0,two.err)
    assert.equal(Number(sql(`select coalesce(sum(qty_on_hand),0) from public.supply_lots where supply_item_id='${supply}'`)),0)
    assert.equal(Number(sql(`select coalesce(sum(-delta),0) from public.stock_movements where supply_item_id='${supply}' and ref_id in ('${firstEncounter}','${secondEncounter}')`)),3)
    assert.equal(Number(sql(`select coalesce(sum(qty_missing),0) from public.stock_consumption_deficits where supply_item_id='${supply}' and encounter_id in ('${firstEncounter}','${secondEncounter}')`)),1)
    assert.equal(sql(`select count(*) from public.invoices where encounter_id in ('${firstEncounter}','${secondEncounter}')`),'2')
    console.log('PASS two patients close concurrently against shared stock: three consumed, one deficit, no negative balance.')
  }
} finally {docker(['exec',container,'dropdb','-h','/tmp','-U','postgres','--force',database])}
