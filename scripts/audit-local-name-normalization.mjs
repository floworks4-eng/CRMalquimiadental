// Read-only comparison using synthetic names in the fixed fictional fixture.
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
if(process.argv.length!==2) throw Error('No alternate destinations accepted')
const container='supabase_db_alquimia_storage_fixture_261221'
const run=(args,input)=>{const r=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:1024*1024});if(r.status!==0)throw Error('Cannot inspect fictional fixture');return r.stdout.trim()}
const inspect=JSON.parse(run(['inspect',container]))[0]
assert.equal(inspect.Config.Labels?.['com.supabase.cli.project'],'alquimia_storage_fixture_261221');assert.equal(inspect.State.Running,true)
const samples=[['latin','Jose\u0301 Pe\u0301rez'],['extended_combining','Cafe\u1ab0'],['greek','\u039f\u03a3'],['nonbreaking_space','Name\u00a0Example'],['devanagari_mark','\u0915\u093f']]
const normalize=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/g,' ').trim()
const values=samples.map(([,s],i)=>`(${i},convert_from(decode('${Buffer.from(s).toString('base64')}','base64'),'UTF8') collate "default")`).join(',')
const query=`begin read only;do $$ begin if exists(select 1 from auth.users where email is null or email not like '%@alquimia.test') then raise exception 'NON_FIXTURE_USER'; end if;
if (select count(*) from pg_attribute a join pg_class t on t.oid=a.attrelid join pg_namespace n on n.oid=t.relnamespace join pg_collation c on c.oid=a.attcollation where n.nspname='public' and t.relname='patient_intake_submissions' and a.attname in ('given_names','family_names') and c.collname='default')<>2 then raise exception 'COLLATION_MISMATCH'; end if; end $$;
select json_agg(json_build_array(i,encode(convert_to(lower(trim(regexp_replace(regexp_replace(normalize(v,NFD),U&'[\\0300-\\036F]','','g'),'[[:space:]]+',' ','g'))),'UTF8'),'hex')) order by i) from (values ${values}) t(i,v);commit;`
const output=run(['exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-Atq','-v','ON_ERROR_STOP=1'],query)
const database=JSON.parse(output.split('\n').find(line=>line.startsWith('[')))
console.log(JSON.stringify({fixture:'alquimia_storage_fixture_261221',readOnly:true,comparison:'legacy_sql_expression',unicode:process.versions.unicode,
  cases:database.map(([i,hex])=>({fixture:samples[i][0],matches:hex===Buffer.from(normalize(samples[i][1])).toString('hex')}))}))
