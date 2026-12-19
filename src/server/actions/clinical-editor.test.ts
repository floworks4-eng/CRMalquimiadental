import { beforeEach, expect, it, vi } from 'vitest'
import { clinicalEditor } from './clinical-editor'
const mock=vi.hoisted(()=>({rpc:vi.fn(),guard:vi.fn()}))
vi.mock('../auth/guards',()=>({requireCapability:mock.guard}))
vi.mock('../supabase/server',()=>({createClient:async()=>mock}))
const id='00000000-0000-4000-8000-000000000101', session='00000000-0000-4000-8000-000000000102', guard='00000000-0000-4000-8000-000000000103', key='00000000-0000-4000-8000-000000000104'
beforeEach(()=>{vi.resetAllMocks();mock.guard.mockResolvedValue({});mock.rpc.mockResolvedValue({data:{receipt:'receipt'},error:null})})
it('sends one note and tooth changes in a single operation with the supplied revision and key',async()=>{
  const command={operation:'save',patientId:id,sessionId:session,guardId:guard,generation:1,sessionRevision:2,legacyRevision:0,key,
    note:'Fictional note',changes:[{tooth:16,expectedRevision:0,action:'set',condition:'caries',surfaces:['M']}],reason:null}
  expect(await clinicalEditor(command)).toMatchObject({ok:true,data:{receipt:'receipt'}})
  expect(mock.guard).toHaveBeenCalledWith('encounters.write')
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('clinical_observations_save',expect.objectContaining({p_patient:id,p_session:session,p_guard:guard,p_key:key,p_note:command.note,p_changes:command.changes}))
})
it('uses the same receipt and resolution keys and preserves explicit abandonment',async()=>{
  await clinicalEditor({operation:'receipt',patientId:id,sessionId:session,guardId:guard,key})
  expect(mock.rpc).toHaveBeenLastCalledWith('clinical_observation_receipt',{p_patient:id,p_session:session,p_guard:guard,p_key:key})
  await clinicalEditor({operation:'resolve',patientId:id,sessionId:session,guardId:guard,generation:1,action:'abandon',saveKey:null,key,reason:'Fictional interruption',warningAcknowledged:true})
  expect(mock.rpc).toHaveBeenLastCalledWith('clinical_editor_resolve',expect.objectContaining({p_action:'abandon',p_warning_ack:true,p_key:key}))
})
it('rejects malformed operations before authentication or database calls',async()=>{
  expect(await clinicalEditor({operation:'open',patientId:id,sessionId:session,unexpected:'fixture'})).toMatchObject({ok:false})
  expect(mock.guard).not.toHaveBeenCalled();expect(mock.rpc).not.toHaveBeenCalled()
})
it('does not claim that an uncertain database error was a failed save or leak server details',async()=>{
  mock.rpc.mockResolvedValue({data:null,error:{message:'private SQL fixture'}})
  const result=await clinicalEditor({operation:'receipt',patientId:id,sessionId:session,guardId:guard,key})
  expect(result).toMatchObject({ok:false})
  expect(JSON.stringify(result)).not.toContain('private SQL fixture')
})
