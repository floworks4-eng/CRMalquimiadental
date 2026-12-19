import { beforeEach, expect, it, vi } from 'vitest'
import { finishEncounter } from './clinical'
const mock=vi.hoisted(()=>({rpc:vi.fn(),guard:vi.fn(),refresh:vi.fn()}))
vi.mock('next/cache',()=>({revalidatePath:mock.refresh}))
vi.mock('../auth/guards',()=>({requireCapability:mock.guard}))
vi.mock('../supabase/server',()=>({createClient:async()=>mock}))
const input={encounterId:'00000000-0000-4000-8000-000000000201',idempotencyKey:'fixture-payment-key',amountCents:5000,discountCents:1000,discountReason:'Fixture reason',method:'cash' as const}
beforeEach(()=>vi.clearAllMocks())
it('preserves the legacy payment and discount contract when disabled',async()=>{
  mock.rpc.mockResolvedValueOnce({data:{invoice_id:'i',number:'F1',total_cents:9000,paid_cents:5000,balance_cents:4000},error:null})
  expect(await finishEncounter(input)).toMatchObject({ok:true,data:{invoiceId:'i',totalCents:9000,paidCents:5000,balanceCents:4000}})
  expect(mock.rpc).toHaveBeenCalledOnce()
  expect(mock.rpc).toHaveBeenCalledWith('finish_encounter',expect.objectContaining({p_payment_amount_cents:5000,p_discount_cents:1000,p_idempotency_key:input.idempotencyKey}))
})
it('passes payment, discount and stable retry key to the unified operation',async()=>{
  const result={invoiceId:'i',invoiceNumber:'F1',totalCents:9000,paidCents:5000,balanceCents:4000}
  mock.rpc.mockResolvedValueOnce({error:{message:'UNIFIED_FINISH_REQUIRED'}}).mockResolvedValueOnce({data:result,error:null})
  mock.rpc.mockResolvedValueOnce({error:{message:'UNIFIED_FINISH_REQUIRED'}}).mockResolvedValueOnce({data:result,error:null})
  const first=await finishEncounter(input),retry=await finishEncounter(input)
  expect(first).toEqual(retry)
  expect(first).toMatchObject({ok:true,data:{invoiceId:'i',number:'F1',totalCents:9000,paidCents:5000,balanceCents:4000}})
  expect(mock.rpc).toHaveBeenNthCalledWith(2,'finish_care_financial',{p_encounter:input.encounterId,p_key:input.idempotencyKey,p_method:'cash',p_amount:5000,p_discount:1000,p_reason:'Fixture reason',p_reference:null})
})
it('does not report success when the unified circuit becomes unavailable',async()=>{
  mock.rpc.mockResolvedValueOnce({error:{message:'UNIFIED_FINISH_REQUIRED'}}).mockResolvedValueOnce({error:{message:'OBS_DISABLED',code:'P0001'}})
  expect(await finishEncounter(input)).toMatchObject({ok:false})
  expect(mock.refresh).not.toHaveBeenCalled()
})
