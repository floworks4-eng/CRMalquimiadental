// Read-only counts in the explicitly labelled fictional storage fixture only.
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
if (process.argv.length !== 2) throw Error('No arguments or alternate destinations are accepted')
const name='supabase_db_alquimia_storage_fixture_261221'
function run(args,input) {
  const result=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:1024*1024})
  if (result.status!==0) throw Error('The local fixture could not be inspected; output suppressed')
  return result.stdout.trim()
}
const inspected=JSON.parse(run(['inspect',name]))[0]
assert.equal(inspected.Config.Labels?.['com.supabase.cli.project'],'alquimia_storage_fixture_261221')
assert.equal(inspected.State.Running,true)
const query=`begin read only;
do $$ begin
  if exists(select 1 from auth.users where email is null or email not like '%@alquimia.test') then raise exception 'NON_FIXTURE_USER'; end if;
end $$;
select jsonb_build_object(
  'pending_with_object',(select count(*) from clinical_private.attachment_uploads u where u.status='pending' and exists(select 1 from storage.objects o where o.bucket_id='clinical' and o.name=u.storage_path)),
  'abandoned_unreferenced_with_object',(select count(*) from clinical_private.attachment_uploads u where u.status='abandoned' and exists(select 1 from storage.objects o where o.bucket_id='clinical' and o.name=u.storage_path) and not exists(select 1 from public.patient_files f where f.storage_path=u.storage_path)),
  'committed_missing_object',(select count(*) from clinical_private.attachment_uploads u where u.status='committed' and not exists(select 1 from storage.objects o where o.bucket_id='clinical' and o.name=u.storage_path)),
  'committed_missing_metadata',(select count(*) from clinical_private.attachment_uploads u where u.status='committed' and not exists(select 1 from public.patient_files f where f.protected_upload_id=u.id)),
  'untracked_unreferenced_objects',(select count(*) from storage.objects o where o.bucket_id='clinical' and not exists(select 1 from public.patient_files f where f.storage_path=o.name) and not exists(select 1 from clinical_private.attachment_uploads u where u.storage_path=o.name))
)::text;
commit;`
const output=run(['exec','-i',name,'psql','-U','postgres','-d','postgres','-X','-Atq','-v','ON_ERROR_STOP=1'],query)
const report=JSON.parse(output.split('\n').find(line=>line.startsWith('{')))
console.log(JSON.stringify({fixture:'alquimia_storage_fixture_261221',readOnly:true,counts:report}))
