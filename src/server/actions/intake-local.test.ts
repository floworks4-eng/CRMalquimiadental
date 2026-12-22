import { beforeEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ capability: vi.fn(), appointment: vi.fn(), forms: vi.fn(), headers: vi.fn(), admin: vi.fn(), runtime: vi.fn() }))
vi.mock('next/headers', () => ({ headers: mock.headers }))
vi.mock('../auth/guards', () => ({ requireCapability: mock.capability }))
vi.mock('../supabase/server', () => ({ createClient: async () => ({ rpc: mock.runtime, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: mock.appointment }) }) }) }) }) }))
vi.mock('../supabase/admin', () => ({ createAdminClient: () => { mock.admin(); return { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ order: mock.forms }) }) }) }) } } }))
import { listLocalIntakeForms } from './intake-local'
const appointment = '00000000-0000-4000-8000-000000000201'
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('INTAKE_LOCAL_ENABLED', '1'); vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3314'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:57421')
  mock.headers.mockResolvedValue(new Headers({ host: 'localhost:3314' }))
  mock.capability.mockResolvedValue({ userId: 'dentist', member: { role: 'dentist', clinicId: 'clinic' } })
  mock.appointment.mockResolvedValue({ data: { clinic_id: 'clinic', dentist_id: 'dentist' }, error: null })
  mock.runtime.mockResolvedValue({ data: false, error: null })
  mock.forms.mockResolvedValue({ data: [{ id: 'fixture', version: 'fixture' }], error: null })
})
it('rejects remote targets before creating a privileged client', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://shared.example.test')
  expect(await listLocalIntakeForms(appointment)).toMatchObject({ ok: false })
  expect(mock.admin).not.toHaveBeenCalled()
})
it('rejects another dentist before listing fixture definitions', async () => {
  mock.appointment.mockResolvedValue({ data: { clinic_id: 'clinic', dentist_id: 'other' }, error: null })
  expect(await listLocalIntakeForms(appointment)).toMatchObject({ ok: false })
  expect(mock.admin).not.toHaveBeenCalled()
})
it('returns only the scoped fixture selection after authorization', async () => {
  expect(await listLocalIntakeForms(appointment)).toMatchObject({ ok: true, data: [{ id: 'fixture', version: 'fixture' }] })
  expect(mock.capability).toHaveBeenCalledWith('encounters.write')
  expect(mock.admin).toHaveBeenCalledOnce()
})
it.each([{data:true,error:null},{data:null,error:{message:'unavailable'}}])('does not enumerate forms when the guarded runtime is disabled or unavailable', async result => {
  mock.runtime.mockResolvedValue(result)
  expect(await listLocalIntakeForms(appointment)).toMatchObject({ ok: false })
  expect(mock.admin).not.toHaveBeenCalled()
})
