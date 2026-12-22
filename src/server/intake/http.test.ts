import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }))
vi.mock('@/server/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/server/supabase/server', () => ({ createClient: async () => ({ rpc: mocks.rpc, auth: { getUser: mocks.user } }) }))
import { privateIntake, publicIntake } from './http'

const token = 'A'.repeat(43), origin = 'http://localhost:3114'
const request = (body: string, extra: Record<string, string> = {}) => new Request(origin + '/api/public/intake/submit', {
  method: 'POST', headers: { origin, 'content-type': 'application/json', authorization: `Bearer ${token}`, ...extra }, body,
})
beforeEach(() => {
  vi.stubEnv('INTAKE_LOCAL_ENABLED', '1'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:55421')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', origin); vi.stubEnv('INTAKE_IP_HASH_SECRET', 'fixture-secret-at-least-32-characters')
  vi.clearAllMocks(); mocks.rpc.mockResolvedValue({ data: true, error: null })
})
it('fails closed outside localhost or without the explicit local flag', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://shared.example.test')
  expect((await publicIntake(request('{}'), 'context')).status).toBe(503)
  expect(mocks.rpc).not.toHaveBeenCalled()
})
it('rejects wrong origins, duplicate keys and unexpected fields', async () => {
  expect((await publicIntake(request('{}', { origin: 'https://foreign.example.test' }), 'context')).status).toBe(403)
  expect((await publicIntake(request('{"a":1,"a":2}'), 'context')).status).toBe(400)
  expect((await publicIntake(request('{"patientId":"injected"}'), 'context')).status).toBe(422)
})
it('limits the actual UTF8 stream, including requests without Content-Length', async () => {
  const response = await publicIntake(request(JSON.stringify({ value: 'é'.repeat(40000) })), 'submit')
  expect(response.status).toBe(413); expect(await response.json()).toEqual({ error: 'BODY_TOO_LARGE' })
})
it('honors the shared counter response and never proceeds to contract or receive on rate limit', async () => {
  mocks.rpc.mockResolvedValue({ data: false, error: null })
  const response = await publicIntake(request('{}'), 'context')
  expect(response.status).toBe(429); expect(mocks.rpc).toHaveBeenCalledTimes(1)
})
it('does not echo or log raw SQL errors, credentials or clinical values', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mocks.rpc.mockResolvedValue({ data: null, error: { message: `raw-sql patient-sensitive ${token}` } })
  const response = await publicIntake(request('{}'), 'context')
  expect(await response.text()).toBe('{"error":"TEMPORARY_FAILURE"}')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(log).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled()
  log.mockRestore(); warn.mockRestore()
})
it('requires a verified Auth user independently of proxy redirects', async () => {
  mocks.user.mockResolvedValue({ data: { user: null }, error: null })
  const response = await privateIntake(request('{}'), 'manage')
  expect(response.status).toBe(401); expect(mocks.rpc).not.toHaveBeenCalled()
})
it('requires verified staff and an exact appointment/submission for the private review read', async () => {
  const appointmentId = '00000000-0000-4000-8000-000000000201', submissionId = '00000000-0000-4000-8000-000000000301'
  mocks.user.mockResolvedValue({ data: { user: { id: 'fixture-user' } }, error: null })
  const response = await privateIntake(request(JSON.stringify({ appointmentId, submissionId })), 'review-context')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(mocks.rpc).toHaveBeenCalledWith('intake_review_context', { p_appointment: appointmentId, p_submission: submissionId })
})


it('normaliza el nombre declarado en servidor y no acepta un valor del navegador',async()=>{
  const appointmentId='00000000-0000-4000-8000-000000000201',submissionId='00000000-0000-4000-8000-000000000301',key='00000000-0000-4000-8000-000000000401',actor='00000000-0000-4000-8000-000000000501'
  mocks.user.mockResolvedValue({data:{user:{id:actor}},error:null})
  mocks.rpc.mockResolvedValueOnce({data:{givenNames:'Cafe\u1ab0',familyNames:'Ficticio'},error:null}).mockResolvedValueOnce({data:{outcome:'reviewed'},error:null})
  const command={appointmentId,submissionId,key,patientRevision:0,appointmentRevision:0,anamnesisVersion:0,reviewVersion:0,outcome:'reviewed',identityConfirmed:true,answersReviewed:true,decisions:{name:'apply',birthDate:'keep'},acknowledgments:[],reason:null}
  const response=await privateIntake(request(JSON.stringify(command)),'review-resolve')
  expect(response.status).toBe(200)
  expect(mocks.rpc.mock.calls[0][0]).toBe('intake_name_projection_source')
  expect(mocks.rpc.mock.calls[1][0]).toBe('intake_review_resolve_server')
  expect(mocks.rpc.mock.calls[1][1]).toMatchObject({p_actor:actor,p_name_normalized:'cafe ficticio'})
  expect((await privateIntake(request(JSON.stringify({...command,normalizedName:'forged'})),'review-resolve')).status).toBe(400)
})

it('no proyecta nombre si el contexto clinico no esta autorizado',async()=>{
  const id='00000000-0000-4000-8000-000000000201'
  mocks.user.mockResolvedValue({data:{user:{id}},error:null});mocks.rpc.mockResolvedValueOnce({data:null,error:{message:'INTAKE_FORBIDDEN'}})
  const command={appointmentId:id,submissionId:id,key:id,patientRevision:0,appointmentRevision:0,anamnesisVersion:0,reviewVersion:0,outcome:'reviewed',identityConfirmed:true,answersReviewed:true,decisions:{name:'apply',birthDate:'keep'},acknowledgments:[],reason:null}
  expect((await privateIntake(request(JSON.stringify(command)),'review-resolve')).status).toBe(403)
  expect(mocks.rpc).toHaveBeenCalledTimes(1)
})
