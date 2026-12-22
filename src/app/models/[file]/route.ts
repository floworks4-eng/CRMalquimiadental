import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DENTAL_MODEL_FILE, DENTAL_MODEL_HASH } from '@/lib/dental-model'

export const runtime = 'nodejs'

// The platform handles HTTP compression. Returning pre-compressed bytes here can
// result in double compression at the hosting edge and corrupt the GLB response.
let buffer: Promise<Buffer> | undefined

async function serve(request: Request, { params }: { params: Promise<{ file: string }> }) {
  if ((await params).file !== DENTAL_MODEL_FILE) return new Response(null, { status: 404 })
  const etag = `"${DENTAL_MODEL_HASH}"`
  const headers = new Headers({
    'Content-Type': 'model/gltf-binary',
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
  })
  const matches = request.headers.get('if-none-match')?.split(',').map(value => value.trim().replace(/^W\//, ''))
  if (matches?.includes(etag) || matches?.includes('*')) return new Response(null, { status: 304, headers })
  if (!buffer) buffer = readFile(join(process.cwd(), 'public/models/teeth.glb')).catch(error => { buffer = undefined; throw error })
  const bytes = await buffer
  return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), { headers })
}

export const GET = serve
export const HEAD = serve
