import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({ update: vi.fn() }))
vi.mock('@/server/env', () => ({ hasSupabaseEnv: () => true }))
vi.mock('@/server/supabase/proxy', () => ({ updateSession: mocks.update }))
import { proxy } from './proxy'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Proxy sin trabajo de sesión para recursos públicos', () => {
  it('expone solo la página pública exacta del formulario mediante GET', async () => {
    expect((await proxy(new NextRequest('http://localhost/formulario-paciente'))).status).toBe(200)
    expect(mocks.update).not.toHaveBeenCalled()
    mocks.update.mockResolvedValue({ claims: null, response: () => NextResponse.next() })
    expect((await proxy(new NextRequest('http://localhost/formulario-paciente/extra'))).status).toBe(307)
    expect((await proxy(new NextRequest('http://localhost/formulario-paciente', { method: 'POST' }))).status).toBe(307)
  })
  it('mantiene accesibles el bot y los POST del formulario sin abrir rutas privadas', async () => {
    for (const path of ['/api/bot/inbound', '/api/public/intake/context', '/api/public/intake/submit']) {
      expect((await proxy(new NextRequest(`http://localhost${path}`, { method: 'POST' }))).status).toBe(200)
    }
    expect(mocks.update).not.toHaveBeenCalled()
    mocks.update.mockResolvedValue({ claims: null, response: () => NextResponse.next() })
    expect((await proxy(new NextRequest('http://localhost/api/public/intake/submit'))).status).toBe(307)
    expect((await proxy(new NextRequest('http://localhost/api/intake/manage', { method: 'POST' }))).status).toBe(307)
  })
  it.each(['/api/public/intake/context', '/api/public/intake/submit'])('abre únicamente POST exacto de %s', async path => {
    expect((await proxy(new NextRequest(`http://localhost${path}`, { method: 'POST' }))).status).toBe(200)
    expect(mocks.update).not.toHaveBeenCalled()
    mocks.update.mockResolvedValue({ claims: null, response: () => NextResponse.next() })
    expect((await proxy(new NextRequest(`http://localhost${path}`))).status).toBe(307)
    expect((await proxy(new NextRequest(`http://localhost${path}/unexpected`, { method: 'POST' }))).status).toBe(307)
  })
  it.each(['/preview/dental', '/models/ATTRIBUTION.md', '/models/manifest.json', '/api/health'])(
    'no inicia autenticación innecesaria en %s',
    async (path) => {
      const response = await proxy(new NextRequest(`http://localhost${path}`))
      expect(response.status).toBe(200)
      expect(mocks.update).not.toHaveBeenCalled()
    },
  )

  it('conserva protección, cookies y cabeceras privadas al redirigir una sesión vencida', async () => {
    const refreshed = NextResponse.next()
    refreshed.cookies.set('session', 'refreshed', { httpOnly: true })
    refreshed.headers.set('cache-control', 'private, no-store')
    refreshed.headers.set('expires', '0')
    mocks.update.mockResolvedValue({ claims: null, response: () => refreshed })
    const response = await proxy(new NextRequest('http://localhost/pacientes'))
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('http://localhost/login')
    expect(response.cookies.get('session')?.value).toBe('refreshed')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('expires')).toBe('0')
  })
})
