import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
const root=process.cwd(), image='public.ecr.aws/supabase/postgres:17.6.1.167', name=`alquimia-upgrade-check-${randomUUID().slice(0,8)}`
// Solo crea un contenedor temporal propio sin puertos; jamás acepta una conexión remota.
const remote=JSON.parse(readFileSync(`${root}/supabase/production-migration-inventory-20261222.json`,'utf8'))
const files=readdirSync(`${root}/supabase/migrations`).filter(x=>x.endsWith('.sql')).sort()
const byVersion=new Map(files.map(f=>[f.slice(0,f.indexOf('_')),f]))
for(const m of remote) if(byVersion.get(m.version)!==`${m.version}_${m.name}.sql`) throw Error(`MIGRATION_MISMATCH ${m.version}`)
const set=new Set(remote.map(m=>m.version)), pending=files.filter(f=>!set.has(f.slice(0,f.indexOf('_'))))
const run=(args,input)=>{const r=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:16*1024*1024});if(r.status!==0)throw Error((r.stderr||r.stdout).slice(-4000));return r.stdout.trim()}
let created=false
const sql=(input)=>run(['exec','-i',name,'psql','-h','/tmp','-U','postgres','-d','postgres','-X','-v','ON_ERROR_STOP=1','-Atq'],input)
try{
 run(['run','-d','--pull=never','--name',name,'--label','alquimia.upgrade-verification=disposable','--user','100:101','--tmpfs','/var/lib/postgresql/data:rw,uid=100,gid=101,mode=0700,size=512m','--entrypoint','sh',image,'-ec','initdb -D /var/lib/postgresql/data --auth=trust >/tmp/init.log; exec postgres -D /var/lib/postgresql/data -c listen_addresses= -c unix_socket_directories=/tmp -c shared_buffers=32MB']);created=true
 for(let n=0;n<45;n++){if(spawnSync('docker',['exec',name,'pg_isready','-h','/tmp','-U','postgres'],{stdio:'ignore'}).status===0)break;if(n===44)throw Error('PostgreSQL no inició');await new Promise(r=>setTimeout(r,1000))}
 sql(readFileSync(`${root}/supabase/tests/supabase-shim.sql`,'utf8'))
 const apply=f=>{try{sql(`set search_path=public,extensions; begin;\n${readFileSync(`${root}/supabase/migrations/${f}`,'utf8')}\ncommit;`)}catch(e){throw Error(`MIGRACION ${f}: ${e.message}`)}}
 for(const m of remote)apply(byVersion.get(m.version))
 console.log(`PASS: reconstruidas ${remote.length} migraciones registradas en remoto`)
 sql(readFileSync(`${root}/supabase/seed.dev.sql`,'utf8'))
 const snapshot = `select jsonb_build_object(
  'patients',(select jsonb_agg(jsonb_build_array(id,clinic_id,full_name,phone_e164,birth_date,status) order by id) from public.patients),
  'appointments',(select jsonb_agg(jsonb_build_array(id,clinic_id,patient_id,dentist_id,starts_at,ends_at,status) order by id) from public.appointments),
  'sessions',(select count(*) from public.clinical_sessions),'invoices',(select count(*) from public.invoices))::text;`
 const before=sql(snapshot)
 for(const f of pending)apply(f)
 const after=sql(snapshot)
 if(before!==after)throw Error(`DATOS FICTICIOS CAMBIARON ${before} ${after}`)
 console.log(`PASS: ${pending.length} migraciones pendientes aplicadas en orden, campos de pacientes y citas ficticios y conteos conservados`)
 const state=sql("select (select enabled from clinical_private.runtime where singleton)::text, to_regprocedure('public.clinical_dental_projection(uuid)') is not null, to_regclass('public.patient_intake_form_versions') is not null;")
 if(state!=='false|t|t') throw Error(`ESTADO INESPERADO ${state}`)
 const permissions=sql("select count(*), count(*) filter(where not c.relrowsecurity), count(*) filter(where has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('anon',c.oid,'INSERT')) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and c.relname like 'patient_intake_%';")
 const [tables,rlsMissing,anonGrants]=permissions.split('|').map(Number)
 if(!tables || rlsMissing || anonGrants)throw Error(`PERMISOS INESPERADOS ${permissions}`)
 console.log(`PASS: circuito desactivado, funciones disponibles, ${tables} tablas de formulario con RLS y sin SELECT/INSERT para anon`)
}finally{if(created)spawnSync('docker',['rm','-f',name],{stdio:'ignore'})}
