// Dedicated disposable PostgreSQL database; all claims and data are fictional.
import {spawn,spawnSync} from 'node:child_process'
import {readFileSync,readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {randomUUID,createHash} from 'node:crypto'
if(process.argv.length!==2) throw Error('No arguments accepted')
const root=dirname(dirname(fileURLToPath(import.meta.url))),container='alquimia_integracion_tmp_20261219',database='alquimia_start_test'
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
async function hold(q,seconds=1){const promise=run(q.replace('commit;',`set local application_name='start-race-fixture'; select pg_sleep(${seconds});commit;`));const until=Date.now()+12000;while(sql("select exists(select 1 from pg_stat_activity where application_name='start-race-fixture' and wait_event='PgSleep')")!=='t'){if(Date.now()>until)throw Error('Start race barrier timeout');await new Promise(r=>setTimeout(r,30))}return {promise}}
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
  {
    // Reproduce the two observed row-lock orders plus a concurrent member change.
    const patient=sql(`select patient_id from public.appointments where id='${a}'`)
    const waitFor=async name=>{const until=Date.now()+10000;while(sql(`select exists(select 1 from pg_stat_activity where application_name='${name}' and wait_event='PgSleep')`)!=='t'){if(Date.now()>until)throw Error('Lock audit barrier timeout');await new Promise(r=>setTimeout(r,50))}}
    const first=run(`begin;set local deadlock_timeout='100ms';set local application_name='lock-order-editor';select 1 from public.clinic_members where clinic_id='${clinic}' and user_id='${dentist}' for share;select pg_sleep(7);select 1 from public.patients where id='${patient}' for update;commit;`)
    await waitFor('lock-order-editor')
    const second=run(`begin;set local deadlock_timeout='100ms';set local application_name='lock-order-review';select 1 from public.patients where id='${patient}' for update;select pg_sleep(9);select 1 from public.clinic_members where clinic_id='${clinic}' and user_id='${dentist}' for share;commit;`)
    await waitFor('lock-order-review')
    const change=run(`begin;set local deadlock_timeout='100ms';set local application_name='lock-order-membership';update public.clinic_members set active=active where clinic_id='${clinic}' and user_id='${dentist}';commit;`)
    const deadline=Date.now()+5000;while(sql("select exists(select 1 from pg_stat_activity where application_name='lock-order-membership' and wait_event_type='Lock')")!=='t'){if(Date.now()>deadline)throw Error('Membership lock was not observed');await new Promise(r=>setTimeout(r,50))}
    const outcomes=await Promise.all([first,second,change]);assert.ok(outcomes.every(result=>result.code===0),JSON.stringify(outcomes))
    console.log('PASS membership change with editor/review lock ordering completed without deadlock.')
  }
  {
    const patient=sql(`select patient_id from public.appointments where id='${a}'`)
    const session=sql(`select id from public.clinical_sessions where patient_id='${patient}' and status='open'`)
    const c=execute(`select public.clinical_observation_context('${session}','${patient}')`)
    const editor=auth(`select public.clinical_editor_open('${session}','${patient}','${randomUUID()}','${randomUUID()}',${c.sessionRevision},${c.legacyRevision})`)
    const {promise}=await hold(editor,8)
    const revoke=run(`begin;set local application_name='member-revocation-fixture';update public.clinic_members set active=false where clinic_id='${clinic}' and user_id='${dentist}';commit;`)
    const until=Date.now()+6000
    while(sql("select exists(select 1 from pg_stat_activity where application_name='member-revocation-fixture' and wait_event_type='Lock')")!=='t'){
      if(Date.now()>until)throw Error('Membership revocation did not wait for the active operation')
      await new Promise(r=>setTimeout(r,50))
    }
    const [opened,revoked]=await Promise.all([promise,revoke]);assert.equal(opened.code,0,opened.err);assert.equal(revoked.code,0,revoked.err)
    const denied=await run(auth(`select public.clinical_observation_context('${session}','${patient}')`));assert.match(denied.err,/OBS_FORBIDDEN/)
    sql(`update public.clinic_members set active=true where clinic_id='${clinic}' and user_id='${dentist}'`)
    console.log('PASS permission revocation waits for active editor operation and blocks subsequent access.')
  }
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
  function receive(prepared,givenNames='Paciente'){
    const payload={submissionKey:randomUUID(),formVersion:'fictional-race',identification:{givenNames,familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:{fixtureQuestion:{value:'unknown',detail:null}},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames,familyNames:'Ficticio'}}}
    return `select public.intake_receive(decode('${digest(prepared.credential)}','hex'),'${JSON.stringify(payload)}'::jsonb,true)`
  }
  {
    const v=setup(), key=randomUUID()
    const prepareCommand=`select public.intake_manage('prepare','${v.appointment}','${form}',null,'${key}',0,null,null,null)`
    sql('update clinical_private.runtime set enabled=false')
    for(const command of [auth(prepareCommand),auth(`select public.intake_wait('${v.appointment}')`),
      auth(`select public.intake_review_context('${v.appointment}','${randomUUID()}')`),
      service("select public.intake_contract(decode(repeat('00',32),'hex'),null,true)"),
      service("select public.intake_rate(decode(repeat('00',32),'hex'),decode(repeat('01',32),'hex'),10,10,'context')")]) {
      const result=await run(command);assert.match(result.err,/INTAKE_DISABLED/)
    }
    const refusedReceive=await run(service("select public.intake_receive(decode(repeat('00',32),'hex'),'{}'::jsonb,true)"))
    assert.match(refusedReceive.err,/INTAKE_STORAGE_FAILURE/)
    assert.equal(sql(`select count(*) from public.patient_intake_requests where appointment_id='${v.appointment}'`),'0')
    sql('delete from clinical_private.runtime')
    assert.match((await run(auth(`select public.intake_wait('${v.appointment}')`))).err,/INTAKE_DISABLED/)
    sql('insert into clinical_private.runtime(singleton,enabled) values(true,true)')
    const active=await hold(auth(prepareCommand),8)
    const disable=run("begin;set local application_name='intake-gate-disable-fixture';update clinical_private.runtime set enabled=false;commit;")
    const deadline=Date.now()+6000
    while(sql("select exists(select 1 from pg_stat_activity where application_name='intake-gate-disable-fixture' and wait_event_type='Lock')")!=='t') {
      if(Date.now()>deadline)throw Error('Gate disable did not wait for active intake')
      await new Promise(r=>setTimeout(r,50))
    }
    const [prepared,disabled]=await Promise.all([active.promise,disable]);assert.equal(prepared.code,0,prepared.err);assert.equal(disabled.code,0,disabled.err)
    assert.match((await run(auth(`select public.intake_wait('${v.appointment}')`))).err,/INTAKE_DISABLED/)
    sql('update clinical_private.runtime set enabled=true')
    console.log('PASS real PostgreSQL: disabled intake fails closed; gate disabling waits for an active intake transaction.')
  }
  {
    for(const years of [120,121]) {
      const v=setup(),request=prepare(v)
      const birth=sql(`select to_char(date_trunc('year',now() at time zone 'America/La_Paz')-make_interval(years=>${years}),'YYYY-MM-DD')`)
      const payload={submissionKey:randomUUID(),formVersion:'fictional-race',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:birth},clinicalAnswers:{fixtureQuestion:{value:'unknown'}},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
      sql(service(`select public.intake_receive(decode('${digest(request.credential)}','hex'),'${JSON.stringify(payload)}'::jsonb,true)`))
      const submission=sql(`select id from public.patient_intake_submissions where request_id='${request.requestId}'`)
      const c=execute(`select public.intake_review_context('${v.appointment}','${submission}')`)
      assert.equal(c.ageAtSubmissionYears,years);assert.equal(c.identityDocumentMissing,true);assert.equal(c.ageTimezone,'America/La_Paz')
      const review=reason=>{
        const args=`'${v.appointment}','${submission}','${randomUUID()}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},${c.reviewVersion},'reviewed',true,true,'{"name":"keep","birthDate":"keep"}','["fixtureQuestion"]',${reason}`
        return years>120?service(`select public.intake_review_resolve_server(${args},null,'${dentist}')`):auth(`select public.intake_review_resolve(${args})`)
      }
      if(years>120) { const missing=await run(review('null'));assert.match(missing.err,/INTAKE_REASON_REQUIRED/) }
      const saved=await run(review(years>120?"'Aclaracion ficticia'":'null'));assert.equal(saved.code,0,saved.err)
      assert.equal(sql(`select birth_date::text from public.patient_intake_submissions where id='${submission}'`),birth)
    }
    console.log('PASS real PostgreSQL: age 120 remains valid; age 121 requires an internal explanation without changing birth date.')
  }
  {
    const v=setup(),first=prepare(v)
    const payload={submissionKey:randomUUID(),formVersion:'fictional-race',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:{fixtureQuestion:{value:'yes',detail:'Antecedente ficticio'}},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
    const send=(request,body)=>service(`select public.intake_receive(decode('${digest(request.credential)}','hex'),'${JSON.stringify(body)}'::jsonb,true)`)
    sql(send(first,payload))
    const initial=sql(`select id from public.patient_intake_submissions where request_id='${first.requestId}'`)
    const second=prepare(v,initial),updated={...payload,submissionKey:randomUUID(),clinicalAnswers:{fixtureQuestion:{value:'no'}}}
    sql(send(second,updated))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${second.requestId}'`)
    const c=execute(`select public.intake_review_context('${v.appointment}','${submission}')`)
    assert.deepEqual(c.changes,['fixtureQuestion']);assert.equal(c.previous.answers.fixtureQuestion.value,'yes');assert.equal(c.answers.fixtureQuestion.value,'no')
    const review=ack=>auth(`select public.intake_review_resolve('${v.appointment}','${submission}','${randomUUID()}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},${c.reviewVersion},'reviewed',true,true,'{"name":"keep","birthDate":"keep"}','${JSON.stringify(ack)}',null)`)
    const missing=await run(review([]));assert.match(missing.err,/INTAKE_ACK_REQUIRED/)
    const accepted=await run(review(['fixtureQuestion']));assert.equal(accepted.code,0,accepted.err)
    const differentForm=randomUUID(),differentDefinition={fixtureOnly:true,clinicalFields:{fixtureQuestion:{type:'answer',label:'Otra etiqueta ficticia'}}}
    sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
      values('${differentForm}','${clinic}','fixture-different','${JSON.stringify(differentDefinition)}','fixture','FICTICIO',sha256(convert_to('FICTICIO','UTF8')),'00000000-0000-4000-8000-0000000000a1')`)
    const third=execute(`select public.intake_manage('prepare','${v.appointment}','${differentForm}',null,'${randomUUID()}',0,null,'Correccion ficticia','${submission}')`)
    sql(send(third,{...payload,submissionKey:randomUUID(),formVersion:'fixture-different'}))
    const thirdId=sql(`select id from public.patient_intake_submissions where request_id='${third.requestId}'`)
    const different=execute(`select public.intake_review_context('${v.appointment}','${thirdId}')`)
    assert.deepEqual(different.changes,[]);assert.equal(different.previous.answers.fixtureQuestion.value,'no')
    const receptionist=await run(auth(`select public.intake_review_context('${v.appointment}','${submission}')`).replaceAll(dentist,'00000000-0000-4000-8000-0000000000a4'))
    assert.match(receptionist.err,/INTAKE_FORBIDDEN/)
    const legacy=setup()
    sql(`insert into public.anamnesis_versions(clinic_id,patient_id,allergies,conditions,source,submitted_by) values('${clinic}','${legacy.patient}','{}','{}','staff','${dentist}')`)
    const request=prepare(legacy);sql(service(receive(request)))
    const legacySubmission=sql(`select id from public.patient_intake_submissions where request_id='${request.requestId}'`)
    const legacyContext=execute(`select public.intake_review_context('${legacy.appointment}','${legacySubmission}')`)
    assert.deepEqual(legacyContext.previous.legacy.allergies,[]);assert.deepEqual(legacyContext.changes,[])
    console.log('PASS real PostgreSQL: prior declaration differences require review; legacy empty arrays remain uninterpreted and reception is denied.')
  }
  {
    // Exercise the persistence boundary directly, bypassing the HTTP validator.
    const smokingForm=randomUUID(),v=setup()
    const definition={fixtureOnly:true,clinicalFields:{smoking:{type:'answer'},cigaretteCount:{type:'integer',min:0,max:1000,when:{field:'smoking',values:['yes']}},cigarettePeriod:{type:'enum',choices:['day','week'],when:{field:'smoking',values:['yes']}}}}
    sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
      values('${smokingForm}','${clinic}','fixture-smoking','${JSON.stringify(definition)}','fixture','FICTICIO',sha256(convert_to('FICTICIO','UTF8')),'00000000-0000-4000-8000-0000000000a1')`)
    const prepared=execute(`select public.intake_manage('prepare','${v.appointment}','${smokingForm}',null,'${randomUUID()}',0,null,null,null)`)
    const payload={submissionKey:randomUUID(),formVersion:'fixture-smoking',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:{smoking:{value:'yes'},cigaretteCount:2,cigarettePeriod:'day'},acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
    const command=answers=>`select public.intake_receive(decode('${digest(prepared.credential)}','hex'),'${JSON.stringify({...payload,clinicalAnswers:answers})}'::jsonb,true)`
    for(const invalid of [
      {smoking:{value:'yes'},cigaretteCount:2},
      {smoking:{value:'yes'},cigarettePeriod:'day'},
      {smoking:{value:'yes'},cigaretteCount:0,cigarettePeriod:'day'},
      {smoking:{value:'no'},cigaretteCount:2,cigarettePeriod:'day'},
    ]) {
      const result=await run(service(command(invalid)))
      assert.notEqual(result.code,0);assert.match(result.err,/INTAKE_INVALID/)
      assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id='${prepared.requestId}'`),'0')
      assert.equal(sql(`select status from public.patient_intake_requests where id='${prepared.requestId}'`),'pending')
    }
    const saved=await run(service(command(payload.clinicalAnswers)));assert.equal(saved.code,0,saved.err)
    assert.equal(sql(`select count(*) from public.patient_intake_submissions where request_id='${prepared.requestId}'`),'1')
    async function reviewConditional(visit,request,normalized) {
      const submission=sql(`select id from public.patient_intake_submissions where request_id='${request.requestId}'`)
      const c=execute(`select public.intake_review_context('${visit.appointment}','${submission}')`)
      const call=ack=>{
        const args=`'${visit.appointment}','${submission}','${randomUUID()}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},${c.reviewVersion},'reviewed',true,true,'{"name":"keep","birthDate":"keep"}','${JSON.stringify(ack)}',null`
        return normalized ? service(`select public.intake_review_resolve_server(${args},null,'${dentist}')`) : auth(`select public.intake_review_resolve(${args})`)
      }
      const missing=await run(call(['smoking']));assert.match(missing.err,/INTAKE_ACK_REQUIRED/)
      assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id='${submission}'`),'0')
      const accepted=await run(call(['smoking','cigaretteCount','cigarettePeriod']));assert.equal(accepted.code,0,accepted.err)
      assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id='${submission}'`),'1')
    }
    await reviewConditional(v,prepared,false)
    for(const value of ['yes','no','unknown']) {
      const other=setup(), request=execute(`select public.intake_manage('prepare','${other.appointment}','${smokingForm}',null,'${randomUUID()}',0,null,null,null)`)
      const withoutQuantity={...payload,submissionKey:randomUUID(),clinicalAnswers:{smoking:{value}}}
      const result=await run(service(`select public.intake_receive(decode('${digest(request.credential)}','hex'),'${JSON.stringify(withoutQuantity)}'::jsonb,true)`))
      assert.equal(result.code,0,result.err)
      if(value==='yes') await reviewConditional(other,request,true)
    }
    console.log('PASS real PostgreSQL: smoking quantity and period are atomic, valid only together, and invalid attempts roll back.')
    console.log('PASS real PostgreSQL: both review paths require acknowledgment of answered and unanswered active conditional fields.')
  }
  {
    const reviewForm=randomUUID(),v=setup()
    const definition={fixtureOnly:true,clinicalFields:{drugAllergy:{type:'answer'},previousDentalAnesthesia:{type:'answer'},anesthesiaReaction:{type:'answer'}}}
    sql(`insert into public.patient_intake_form_versions(id,clinic_id,version,definition,acceptance_version,acceptance_text,acceptance_hash,created_by)
      values('${reviewForm}','${clinic}','fixture-clarification','${JSON.stringify(definition)}','fixture','FICTICIO',sha256(convert_to('FICTICIO','UTF8')),'00000000-0000-4000-8000-0000000000a1')`)
    const request=execute(`select public.intake_manage('prepare','${v.appointment}','${reviewForm}',null,'${randomUUID()}',0,null,null,null)`)
    const answers={drugAllergy:{value:'no',detail:'Aclaración ficticia'},previousDentalAnesthesia:{value:'no'},anesthesiaReaction:{value:'yes',detail:'Contexto ficticio'}}
    const payload={submissionKey:randomUUID(),formVersion:'fixture-clarification',identification:{givenNames:'Paciente',familyNames:'Ficticio',birthDate:'1990-04-12'},clinicalAnswers:answers,acceptance:{accepted:true,acceptanceVersion:'fixture',mechanism:'explicit_button_v1',signerRole:'patient',signer:{givenNames:'Paciente',familyNames:'Ficticio'}}}
    sql(service(`select public.intake_receive(decode('${digest(request.credential)}','hex'),'${JSON.stringify(payload)}'::jsonb,true)`))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${request.requestId}'`)
    const c=execute(`select public.intake_review_context('${v.appointment}','${submission}')`)
    const review=ack=>auth(`select public.intake_review_resolve('${v.appointment}','${submission}','${randomUUID()}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},${c.reviewVersion},'reviewed',true,true,'{"name":"keep","birthDate":"keep"}','${JSON.stringify(ack)}',null)`)
    for(const ack of [[],['drugAllergy'],['drugAllergy','previousDentalAnesthesia']]) {
      const result=await run(review(ack));assert.match(result.err,/INTAKE_ACK_REQUIRED/)
      assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id='${submission}'`),'0')
    }
    const accepted=await run(review(['drugAllergy','previousDentalAnesthesia','anesthesiaReaction']));assert.equal(accepted.code,0,accepted.err)
    assert.equal(sql(`select original_payload->'clinicalAnswers' = '${JSON.stringify(answers)}'::jsonb from public.patient_intake_submissions where id='${submission}'`),'t')
    console.log('PASS real PostgreSQL: negative details and the anesthesia combination require acknowledgment without rewriting answers.')
  }
  {
    const v=setup(), prepared=prepare(v), given='Cafe\u1ab0'
    sql(service(receive(prepared,given)))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${prepared.requestId}'`)
    const c=execute(`select public.intake_review_context('${v.appointment}','${submission}')`),key=randomUUID()
    const args=`'${v.appointment}','${submission}','${key}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},${c.reviewVersion},'reviewed',true,true,'{"name":"apply","birthDate":"keep"}','["fixtureQuestion"]',null`
    const direct=await run(auth(`select public.intake_review_resolve(${args})`));assert.match(direct.err,/INTAKE_NORMALIZATION_SERVER_REQUIRED/)
    const verified=`select public.intake_review_resolve_server(${args},'cafe ficticio','${dentist}')`
    const forbidden=await run(auth(verified));assert.match(forbidden.err,/permission denied/)
    const first=await hold(service(verified)),replayed=run(service(verified));const [saved,retry]=await Promise.all([first.promise,replayed]);assert.equal(saved.code,0,saved.err);assert.equal(retry.code,0,retry.err)
    assert.equal(saved.out.split('\n').filter(line=>line.startsWith('{')).at(-1),retry.out.split('\n').filter(line=>line.startsWith('{')).at(-1))
    assert.equal(sql(`select normalized_name from public.patients where id='${v.patient}'`),'cafe ficticio')
    assert.equal(execute(`select public.intake_review_context('${v.appointment}','${submission}')`).reviewCurrent,true)
    console.log('PASS Unicode name projection uses trusted normalization and replays atomically.')
  }
  {
    const v=setup(), prepared=prepare(v)
    sql(service(receive(prepared)))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${prepared.requestId}'`)
    const ctx=execute(`select public.intake_review_context('${v.appointment}','${submission}')`), key=randomUUID()
    const command=`select public.intake_review_resolve('${v.appointment}','${submission}','${key}',${ctx.patientRevision},${ctx.appointmentRevision},${ctx.anamnesisVersion},${ctx.reviewVersion},'reviewed',true,true,'{"name":"apply","birthDate":"apply"}','["fixtureQuestion"]',null)`
    const {promise}=await hold(auth(command)), replay=run(auth(command))
    const [first,second]=await Promise.all([promise,replay])
    assert.equal(first.code,0,first.err);assert.equal(second.code,0,second.err)
    assert.equal(first.out.split('\n').filter(v=>v.startsWith('{')).at(-1),second.out.split('\n').filter(v=>v.startsWith('{')).at(-1))
    assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id='${submission}'`),'1')
    assert.equal(execute(`select public.intake_review_context('${v.appointment}','${submission}')`).reviewCurrent,true)
    sql(`update public.patients set address=address where id='${v.patient}'`)
    assert.equal(execute(`select public.intake_review_context('${v.appointment}','${submission}')`).reviewCurrent,false)
    sql(`update public.appointments set starts_at=starts_at+interval '7 days',ends_at=ends_at+interval '7 days' where id='${v.appointment}'`)
    const changed=execute(`select public.intake_review_context('${v.appointment}','${submission}')`)
    assert.equal(changed.requiresReconfirmation,true)
    const reconfirm=execute(`select public.intake_review_resolve('${v.appointment}','${submission}','${randomUUID()}',${changed.patientRevision},${changed.appointmentRevision},${changed.anamnesisVersion},${changed.reviewVersion},'reconfirmed',true,true,'{"name":"keep","birthDate":"keep"}','["fixtureQuestion"]',null)`)
    assert.equal(reconfirm.outcome,'reconfirmed')
    assert.equal(execute(`select public.intake_review_context('${v.appointment}','${submission}')`).reviewCurrent,true)
    const started=execute(`select public.start_care('${v.appointment}')`)
    assert.ok(started.sessionId)
    const treatment=sql(`select id from public.treatments where clinic_id='${clinic}' and active limit 1`)
    const proposal=()=>execute(`select public.followup_propose('${started.encounterId}','${randomUUID()}','Seguimiento ficticio','${treatment}')`)
    const one=proposal(), two=proposal(), bookingKey=randomUUID()
    const when=sql("select (((now() at time zone 'America/La_Paz')::date+n+time '10:00') at time zone 'America/La_Paz')::text from generate_series(14,27) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5 limit 1")
    const booking=(p,k)=>`select public.followup_confirm_appointment('${p}','${k}','${dentist}','00000000-0000-4000-8000-0000000000b1','${when}'::timestamptz)`
    const otherBookingKey=randomUUID()
    const [booked,occupied]=await Promise.all([run(auth(booking(one.proposalId,bookingKey))),run(auth(booking(two.proposalId,otherBookingKey)))])
    assert.equal([booked,occupied].filter(r=>r.code===0).length,1)
    assert.match([booked,occupied].find(r=>r.code!==0).err,/SLOT_TAKEN/)
    const bookingResult=JSON.parse([booked,occupied].find(r=>r.code===0).out.split('\n').filter(x=>x.startsWith('{')).at(-1))
    const quoteContext=execute(`select public.followup_appointment_quote_context('${bookingResult.appointmentId}')`)
    assert.equal(quoteContext.quotedPriceCents,bookingResult.quotedPriceCents);assert.equal(quoteContext.quoteVersion,1)
    const reception=await run(auth(`select public.followup_appointment_quote_context('${bookingResult.appointmentId}')`).replaceAll('00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000a4'))
    assert.match(reception.err,/FOLLOWUP_FORBIDDEN/)
    assert.equal(sql(`select count(*) from public.appointments where patient_id='${v.patient}'`),'2')
    assert.equal(sql(`select count(*) from public.invoices where patient_id='${v.patient}'`),'0')
    const winner=booked.code===0?one:two, winnerKey=booked.code===0?bookingKey:otherBookingKey
    const loser=booked.code===0?two:one, loserKey=booked.code===0?otherBookingKey:bookingKey
    const dentistCancel=await run(auth(`select public.change_appointment_status('${bookingResult.appointmentId}','cancelled','Cancelacion ficticia',null)`))
    assert.match(dentistCancel.err,/FORBIDDEN/)
    const adminCancel=await run(auth(`select public.change_appointment_status('${bookingResult.appointmentId}','cancelled','Cancelacion ficticia',null)`).replaceAll(dentist,'00000000-0000-4000-8000-0000000000a1'))
    assert.equal(adminCancel.code,0,adminCancel.err)
    const replayAfterCancel=execute(booking(winner.proposalId,winnerKey));assert.equal(replayAfterCancel.appointmentId,bookingResult.appointmentId)
    const listed=JSON.parse(sql(auth(`select public.followup_list('${started.encounterId}')`)).split('\n').find(line=>line.startsWith('[')))
    assert.equal(listed.find(p=>p.proposalId===winner.proposalId).appointmentStatus,'cancelled')
    const replacement=execute(booking(loser.proposalId,loserKey));assert.notEqual(replacement.appointmentId,bookingResult.appointmentId)
    assert.equal(sql(`select count(*) from public.appointments where patient_id='${v.patient}' and id in ('${bookingResult.appointmentId}','${replacement.appointmentId}') and status<>'cancelled'`),'1')
    assert.equal(sql(`select count(*) from public.invoices where patient_id='${v.patient}'`),'0')
    console.log('PASS real PostgreSQL: authorized cancellation, replay without duplication and another proposal reuses the released slot.')
    console.log('PASS real PostgreSQL: concurrent follow-up bookings reserve one slot and create no invoice.')
    const revisionCandidate=proposal(), reviseKey=randomUUID()
    const revise=`select public.followup_revise('${revisionCandidate.proposalId}','${reviseKey}','Cotización revisada ficticia','${treatment}')`
    const {promise: firstRevision}=await hold(auth(revise))
    const competingBooking=run(auth(booking(revisionCandidate.proposalId,randomUUID())))
    const [rev,book]=await Promise.all([firstRevision,competingBooking])
    assert.equal(rev.code,0,rev.err);assert.match(book.err,/FOLLOWUP_SUPERSEDED/)
    const revisionReplay=await run(auth(revise));assert.equal(revisionReplay.code,0,revisionReplay.err)
    assert.equal(rev.out.split('\n').filter(x=>x.startsWith('{')).at(-1),revisionReplay.out.split('\n').filter(x=>x.startsWith('{')).at(-1))
    const bookingCandidate=proposal(), nextTime=sql(`select ('${when}'::timestamptz+interval '7 days')::text`)
    const heldBooking=booking(bookingCandidate.proposalId,randomUUID()).replace(`'${when}'::timestamptz`,`'${nextTime}'::timestamptz`)
    const {promise: firstBooking}=await hold(auth(heldBooking))
    const competingRevision=run(auth(`select public.followup_revise('${bookingCandidate.proposalId}','${randomUUID()}','Otra versión ficticia','${treatment}')`))
    const [bookFirst,revSecond]=await Promise.all([firstBooking,competingRevision])
    assert.equal(bookFirst.code,0,bookFirst.err);assert.match(revSecond.err,/FOLLOWUP_INVALID/)
    console.log('PASS real PostgreSQL: quote revision and booking serialize in both orders; identical revision replays once.')
    console.log('PASS real PostgreSQL: concurrent review replay commits once; subsequent patient change invalidates review.')
    console.log('PASS real PostgreSQL: reviewed declaration reconfirmed after rescheduling permits guarded start.')
  }
  function baseline(v){
    const initial=prepare(v);sql(service(receive(initial)))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${initial.requestId}'`)
    sql(`insert into public.patient_intake_reviews(clinic_id,patient_id,submission_id,outcome,identity_confirmed,answers_reviewed,patient_updated_at,patient_revision,appointment_snapshot,reviewed_by,previous_version)
      select '${clinic}','${v.patient}','${submission}','reviewed',true,true,updated_at,intake_revision,'{}','${dentist}',0 from public.patients where id='${v.patient}'`)
    return {submission,review:sql(`select id from public.patient_intake_reviews where submission_id='${submission}'`)}
  }
  {
    const v=setup()
    sql(`update public.patients set status='active' where id='${v.patient}'`)
    const started=execute(`select public.start_care('${v.appointment}')`)
    const treatment=sql(`select id from public.treatments where clinic_id='${clinic}' and active and not requires_tooth limit 1`)
    sql(`insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
      values('${clinic}','${v.patient}','${started.encounterId}','${treatment}','in_progress',0,'${dentist}')`)
    execute(`select public.finish_care_financial('${started.encounterId}','fixture-finish-after-123',null,0,0,null,null)`)
    const count=sql(`select count(*) from public.invoices where encounter_id='${started.encounterId}'`)
    const proposed=execute(`select public.followup_propose('${started.encounterId}','${randomUUID()}','Seguimiento después del cierre ficticio','${treatment}')`)
    assert.ok(proposed.proposalId)
    assert.equal(sql(`select count(*) from public.invoices where encounter_id='${started.encounterId}'`),count)
    assert.equal(sql(`select count(*) from public.payments where patient_id='${v.patient}'`),'0')
    sql(`update public.treatments set price_cents=price_cents+4500 where id='${treatment}'`)
    const when=sql("select (((now() at time zone 'America/La_Paz')::date+n+time '14:00') at time zone 'America/La_Paz')::text from generate_series(35,55) n where extract(dow from (now() at time zone 'America/La_Paz')::date+n) between 1 and 5 limit 1")
    const booked=execute(`select public.followup_confirm_appointment('${proposed.proposalId}','${randomUUID()}','${dentist}','00000000-0000-4000-8000-0000000000b1','${when}'::timestamptz)`)
    const starts=await Promise.all([run(auth(`select public.start_care('${booked.appointmentId}')`)),run(auth(`select public.start_care('${booked.appointmentId}')`))])
    assert.ok(starts.every(result=>result.code===0),JSON.stringify(starts))
    const saved=starts.map(result=>result.out.split('\n').filter(x=>x.startsWith('{')).at(-1))
    assert.equal(saved[0],saved[1])
    const followupEncounter=JSON.parse(saved[0]).encounterId
    assert.equal(sql(`select price_cents from public.treatment_plan_items where encounter_id='${followupEncounter}' and treatment_id='${treatment}'`),String(proposed.quotedPriceCents))
    const planId=sql(`select id from public.treatment_plan_items where encounter_id='${followupEncounter}' and treatment_id='${treatment}'`)
    sql(`update public.treatment_plan_items set status='planned' where id='${planId}'`)
    const duplicate=sql(`insert into public.treatment_plan_items(clinic_id,patient_id,encounter_id,treatment_id,status,price_cents,created_by)
      values('${clinic}','${v.patient}','${followupEncounter}','${treatment}','in_progress',0,'${dentist}') returning id`)
    const replaced=await run(auth(`select public.finish_care_financial('${followupEncounter}','fixture-finish-replaced-456',null,0,0,null,null)`))
    assert.match(replaced.err,/FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED/)
    sql(`delete from public.treatment_plan_items where id='${duplicate}';update public.treatment_plan_items set status='in_progress' where id='${planId}'`)
    sql(`update public.treatment_plan_items set price_cents=price_cents+1 where encounter_id='${followupEncounter}' and treatment_id='${treatment}'`)
    const mismatched=await run(auth(`select public.finish_care_financial('${followupEncounter}','fixture-finish-mismatch-456',null,0,0,null,null)`))
    assert.match(mismatched.err,/FOLLOWUP_QUOTE_RECONCILIATION_REQUIRED/)
    assert.equal(sql(`select count(*) from public.invoices where encounter_id='${followupEncounter}'`),'0')
    const reconcileKey=randomUUID()
    const reconcile=`select public.followup_reconcile_quote('${followupEncounter}','${planId}','${reconcileKey}',${proposed.quotedPriceCents+1},1,'Conciliación ficticia')`
    const {promise: heldReconciliation}=await hold(auth(reconcile))
    const closing=run(auth(`select public.finish_care_financial('${followupEncounter}','fixture-finish-quoted-456',null,0,0,null,null)`))
    const [reconciled,closed]=await Promise.all([heldReconciliation,closing])
    assert.equal(reconciled.code,0,reconciled.err);assert.equal(closed.code,0,closed.err)
    const receipt=reconciled.out.split('\n').filter(x=>x.startsWith('{')).at(-1)
    const replay=await run(auth(reconcile));assert.equal(replay.code,0,replay.err)
    assert.equal(replay.out.split('\n').filter(x=>x.startsWith('{')).at(-1),receipt)
    const invoice=JSON.parse(closed.out.split('\n').filter(x=>x.startsWith('{')).at(-1))
    assert.equal(invoice.totalCents,proposed.quotedPriceCents)
    assert.equal(sql(`select count(*) from public.payments where patient_id='${v.patient}'`),'0')
    console.log('PASS real PostgreSQL: mismatch blocks closing; concurrent reconciliation then close serializes; receipt replays and invoice retains quote.')
    console.log('PASS real PostgreSQL: optional follow-up after closing leaves the financial receipt unchanged.')
  }
  {
    const v=setup(), prepared=prepare(v)
    sql(service(receive(prepared)))
    const submission=sql(`select id from public.patient_intake_submissions where request_id='${prepared.requestId}'`)
    sql(`update public.appointments set starts_at=starts_at+interval '9 days',ends_at=ends_at+interval '9 days' where id='${v.appointment}'`)
    const c=execute(`select public.intake_review_context('${v.appointment}','${submission}')`)
    assert.equal(c.reviewVersion,0);assert.equal(c.requiresReconfirmation,true)
    const result=execute(`select public.intake_review_resolve('${v.appointment}','${submission}','${randomUUID()}',${c.patientRevision},${c.appointmentRevision},${c.anamnesisVersion},0,'reconfirmed',true,true,'{"name":"keep","birthDate":"keep"}','["fixtureQuestion"]',null)`)
    assert.equal(result.outcome,'reconfirmed')
    assert.equal(sql(`select count(*) from public.patient_intake_reviews where submission_id='${submission}'`),'1')
    assert.ok(execute(`select public.start_care('${v.appointment}')`).sessionId)
    console.log('PASS real PostgreSQL: first review can explicitly reconfirm a declaration received before rescheduling.')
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
    const {promise}=await hold(oldWrite,8),activate=run("begin;set local application_name='gate-activation-fixture';update clinical_private.runtime set enabled=true;commit;")
    const deadline=Date.now()+6000;
    while(sql("select exists(select 1 from pg_stat_activity where application_name='gate-activation-fixture' and wait_event_type='Lock')")!=='t'){
      if(Date.now()>deadline)throw Error('Activation did not wait for legacy write lock');
      await new Promise(r=>setTimeout(r,50));
    }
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
  {
    const patient=sql(`select patient_id from public.appointments where id='${a}'`)
    const session=sql(`select id from public.clinical_sessions where patient_id='${patient}' and status='open'`)
    const open=()=>{const c=execute(`select public.clinical_observation_context('${session}','${patient}')`);return execute(`select public.clinical_editor_open('${session}','${patient}','${randomUUID()}','${randomUUID()}',${c.sessionRevision},${c.legacyRevision})`)}
    const reserve=(g,key,hash='a'.repeat(64))=>auth(`select public.clinical_attachment_reserve('${session}','${patient}','${g.guardId}',${g.generation},'${key}','fixture.pdf','application/pdf',12,'${hash}','document',true,null)`)
    const resolve=g=>auth(`select public.clinical_editor_resolve('${session}','${patient}','${g.guardId}',${g.generation},'abandon',null,'${randomUUID()}','Fictional abandonment',true)`)
    const first=open(),key=randomUUID(),{promise}=await hold(reserve(first,key)),closing=run(resolve(first))
    const [reserved,blocked]=await Promise.all([promise,closing]);assert.equal(reserved.code,0,reserved.err);assert.match(blocked.err,/ATTACHMENT_PENDING/)
    const upload=JSON.parse(reserved.out.split('\n').filter(line=>line.startsWith('{')).at(-1))
    execute(`select public.clinical_attachment_abandon('${session}','${patient}','${upload.uploadId}','Fictional cancellation',true)`)
    assert.equal((await run(resolve(first))).code,0)
    const second=open(),held=await hold(resolve(second)),late=run(reserve(second,randomUUID()))
    const [finished,rejected]=await Promise.all([held.promise,late]);assert.equal(finished.code,0,finished.err);assert.match(rejected.err,/ATTACHMENT_EDITOR_INVALIDATED/)
    console.log('PASS attachment reservation serializes with editor resolution in both orders.')
    const third=open(),thirdKey=randomUUID()
    const thirdUpload=execute(`select public.clinical_attachment_reserve('${session}','${patient}','${third.guardId}',${third.generation},'${thirdKey}','fixture.pdf','application/pdf',12,'${'b'.repeat(64)}','document',true,null)`)
    sql(`insert into storage.objects(bucket_id,name) values('clinical','${thirdUpload.path}')`)
    const finish=service(`select public.clinical_attachment_finalize_verified('${session}','${patient}','${thirdUpload.uploadId}','${dentist}',null)`)
    const cancel=auth(`select public.clinical_attachment_abandon('${session}','${patient}','${thirdUpload.uploadId}','Fictional cancellation',true)`)
    const finishing=await hold(finish),cancelLate=run(cancel)
    const [committed,refused]=await Promise.all([finishing.promise,cancelLate]);assert.equal(committed.code,0,committed.err);assert.match(refused.err,/ATTACHMENT_EDITOR_INVALIDATED/)
    const replay=await run(finish);assert.equal(replay.code,0,replay.err)
    assert.equal(committed.out.split('\n').filter(line=>line.startsWith('{')).at(-1),replay.out.split('\n').filter(line=>line.startsWith('{')).at(-1))
    assert.equal(sql(`select count(*) from public.patient_files where protected_upload_id='${thirdUpload.uploadId}'`),'1')
    const fourth=open(),fourthUpload=execute(`select public.clinical_attachment_reserve('${session}','${patient}','${fourth.guardId}',${fourth.generation},'${randomUUID()}','fixture.pdf','application/pdf',12,'${'c'.repeat(64)}','document',true,null)`)
    sql(`insert into storage.objects(bucket_id,name) values('clinical','${fourthUpload.path}')`)
    const cancelFirst=auth(`select public.clinical_attachment_abandon('${session}','${patient}','${fourthUpload.uploadId}','Fictional cancellation',true)`)
    const finishLate=service(`select public.clinical_attachment_finalize_verified('${session}','${patient}','${fourthUpload.uploadId}','${dentist}',null)`)
    const cancelled=await hold(cancelFirst),attempt=run(finishLate)
    const [abandoned,lateFinish]=await Promise.all([cancelled.promise,attempt]);assert.equal(abandoned.code,0,abandoned.err);assert.match(lateFinish.err,/ATTACHMENT_EDITOR_INVALIDATED/)
    assert.equal(sql(`select count(*) from public.patient_files where protected_upload_id='${fourthUpload.uploadId}'`),'0')
    console.log('PASS attachment finalization and abandonment serialize in both orders; receipt replays once.')
    const admin='00000000-0000-4000-8000-0000000000a1',adminAuth=q=>auth(q).replace(dentist,admin)
    const adminCtx=execute(`select public.clinical_observation_context('${session}','${patient}')`)
    const adminOpen=JSON.parse(sql(adminAuth(`select public.clinical_editor_open('${session}','${patient}','${randomUUID()}','${randomUUID()}',${adminCtx.sessionRevision},${adminCtx.legacyRevision},'Fictional admin')`)).split('\n').filter(line=>line.startsWith('{')).at(-1))
    const adminUpload=JSON.parse(sql(adminAuth(`select public.clinical_attachment_reserve('${session}','${patient}','${adminOpen.guardId}',${adminOpen.generation},'${randomUUID()}','fixture.pdf','application/pdf',12,'${'d'.repeat(64)}','document',true,'Fictional admin')`)).split('\n').filter(line=>line.startsWith('{')).at(-1))
    const listed=JSON.parse(sql(auth(`select public.clinical_attachment_status('${session}','${patient}')`)).split('\n').find(line=>line.startsWith('[')))
    assert.equal(listed.find(item=>item.uploadId===adminUpload.uploadId).canRetry,false)
    execute(`select public.clinical_attachment_abandon('${session}','${patient}','${adminUpload.uploadId}','Fictional dentist recovery',true)`)
    console.log('PASS assigned dentist recovers an interrupted administrative upload with reason.')
    assert.equal((await run(resolve(third))).code,0)
    const pending=JSON.parse(sql(auth(`select public.clinical_editor_status('${session}','${patient}')`)).split('\n').find(line=>line.startsWith('[')))
    for(const g of pending.filter(item=>item.state!=='resolved')) {
      const action=g.receipt?'confirm_saved':'abandon', saveKey=g.saveKey?`'${g.saveKey}'`:'null'
      execute(`select public.clinical_editor_resolve('${session}','${patient}','${g.guardId}',${g.generation},'${action}',${saveKey},'${randomUUID()}','Fictional cleanup',true)`)
    }
    sql(`update public.clinical_sessions set status='closed' where id='${session}'`)
    const afterClose=await run(reserve(third,thirdKey,'b'.repeat(64)))
    assert.equal(afterClose.code,0,afterClose.err)
    const replayAfter=JSON.parse(afterClose.out.split('\n').filter(line=>line.startsWith('{')).at(-1))
    assert.equal(replayAfter.status,'committed');assert.equal(replayAfter.uploadId,thirdUpload.uploadId)
    const newAfterClose=await run(reserve(third,randomUUID()));assert.match(newAfterClose.err,/OBS_SESSION_CLOSED/)
    console.log('PASS committed attachment reservation replays after closure; new reservation is denied.')


  }
  for (const operation of ['start','finish']) {
    sql('update clinical_private.runtime set enabled=false')
    const v=setup()
    let legacy
    if(operation==='start') legacy=auth(`select public.start_encounter('${v.appointment}')`)
    else {
      const started=execute(`select public.start_care('${v.appointment}')`)
      sql(`update public.encounters set notes='Fictional evaluation' where id='${started.encounterId}'`)
      legacy=auth(`select public.finish_care('${started.encounterId}','fixture-finish-gate')`)
    }
    const {promise}=await hold(legacy,8)
    const activate=run("begin;set local application_name='gate-activation-fixture';update clinical_private.runtime set enabled=true;commit;")
    const deadline=Date.now()+6000
    while(sql("select exists(select 1 from pg_stat_activity where application_name='gate-activation-fixture' and wait_event_type='Lock')")!=='t'){
      if(Date.now()>deadline)throw Error(`Activation did not wait for legacy ${operation}`)
      await new Promise(r=>setTimeout(r,50))
    }
    const [old,enabled]=await Promise.all([promise,activate]);assert.equal(old.code,0,old.err);assert.equal(enabled.code,0,enabled.err)
    console.log(`PASS gate activation waits for in-flight legacy ${operation}.`)
  }
  {
    const v=setup()
    sql('delete from clinical_private.runtime')
    const missing=await run(auth(`select public.start_care('${v.appointment}')`))
    assert.match(missing.err,/CLINICAL_RUNTIME_UNAVAILABLE/)
    assert.equal(sql(`select count(*) from public.encounters where appointment_id='${v.appointment}'`),'0')
    console.log('PASS missing runtime fails closed without starting an encounter.')
  }
}finally{docker(['exec',container,'dropdb','-h','/tmp','-U','postgres','--force',database])}
