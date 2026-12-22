import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { GET, HEAD } from './route'
import { DENTAL_MODEL_FILE, DENTAL_MODEL_HASH, DENTAL_MODEL_URL } from '@/lib/dental-model'

const context = { params: Promise.resolve({ file: DENTAL_MODEL_FILE }) }
const source = readFileSync('public/models/teeth.glb')
const request = (headers: Record<string, string> = {}, method = 'GET') =>
  new Request(`http://localhost/models/${DENTAL_MODEL_FILE}`, { headers, method })

describe('Modelo dental servido sin compresión duplicada', () => {
  it.each(['br, gzip', 'gzip', 'identity'])('devuelve bytes originales ante Accept-Encoding: %s', async accept => {
    const response = await GET(request({ 'accept-encoding': accept }), context)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-encoding')).toBeNull()
    const body = Buffer.from(await response.arrayBuffer())
    expect(body.equals(source)).toBe(true)
    expect(createHash('sha256').update(body).digest('hex')).toBe(DENTAL_MODEL_HASH)
  })
  it('usa el archivo estático versionado y admite HEAD y revalidación de la ruta anterior', async () => {
    expect(DENTAL_MODEL_URL).toBe(`/models/teeth.glb?v=${DENTAL_MODEL_HASH}`)
    const first = await GET(request(), context)
    const cached = await GET(request({ 'if-none-match': first.headers.get('etag')! }), context)
    expect(cached.status).toBe(304)
    const head = await HEAD(request({}, 'HEAD'), context)
    expect((await head.arrayBuffer()).byteLength).toBe(0)
  })
  it('rechaza versiones inexistentes', async () => {
    expect((await GET(request(), { params: Promise.resolve({ file: 'another.glb' }) })).status).toBe(404)
  })
})
