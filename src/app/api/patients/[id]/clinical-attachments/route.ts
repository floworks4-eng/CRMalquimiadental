import { createHash } from 'node:crypto'
import { z } from 'zod'
import { journalAccess } from '@/server/journal'
import { createAdminClient } from '@/server/supabase/admin'

const MAX_FILE = 3 * 1024 * 1024
const MAX_BODY = MAX_FILE + 100_000
const extensions: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
}
const reservation = z.object({ uploadId: z.uuid(), status: z.enum(['pending', 'committed', 'abandoned']), path: z.string() })
const receipt = z.object({ uploadId: z.uuid(), fileId: z.uuid(), status: z.literal('committed') })
const reply = (message: string, status: number) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } })

function matchesFormat(type: string, b: Buffer) {
  switch (type) {
    case 'application/pdf': return b.toString('ascii', 0, 5) === '%PDF-'
    case 'image/jpeg': return b[0] === 255 && b[1] === 216
    case 'image/png': return b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    case 'image/webp': return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
    case 'audio/webm': return b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    case 'audio/ogg': return b.toString('ascii', 0, 4) === 'OggS'
    case 'audio/wav': return b.toString('ascii', 0, 4) === 'RIFF'
    case 'audio/mp4': return b.toString('ascii', 4, 8) === 'ftyp'
    case 'audio/mpeg': return b.toString('ascii', 0, 3) === 'ID3' || b[0] === 255
    default: return false
  }
}

async function boundedForm(request: Request): Promise<FormData | null> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data;') || request.headers.has('content-encoding')) return null
  const advertised = request.headers.get('content-length')
  if (advertised && (!/^\d+$/.test(advertised) || Number(advertised) > MAX_BODY)) return null
  if (!request.body) return null
  const reader = request.body.getReader(), chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) { await reader.cancel(); return null }
    chunks.push(value)
  }
  return new Request(request.url, { method: 'POST', headers: { 'content-type': request.headers.get('content-type')! }, body: Buffer.concat(chunks) }).formData().catch(() => null)
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply('Origen no permitido.', 403)
  const access = await journalAccess(request, id)
  if (access.response) return access.response
  try {
    const form = await boundedForm(request)
    if (!form) return reply('Archivo o solicitud no validos.', 400)
    const allowed = new Set(['file', 'sessionId', 'guardId', 'generation', 'key', 'category', 'patientVisible', 'reason'])
    if ([...form.keys()].some(key => !allowed.has(key) || form.getAll(key).length !== 1)) return reply('Solicitud no valida.', 400)
    const file = form.get('file'), sessionId = form.get('sessionId'), guardId = form.get('guardId'), key = form.get('key')
    const generation = form.get('generation'), category = form.get('category'), visible = form.get('patientVisible'), reasonField = form.get('reason')
    if (!(file instanceof File) || !file.name || file.size < 1 || file.size > MAX_FILE || !extensions[file.type] ||
      !z.uuid().safeParse(sessionId).success || !z.uuid().safeParse(guardId).success || !z.uuid().safeParse(key).success ||
      typeof generation !== 'string' || !/^[1-9][0-9]{0,14}$/.test(generation) || !Number.isSafeInteger(Number(generation)) ||
      typeof category !== 'string' || !['radiograph','history','surgical_contract','image','document','audio'].includes(category) ||
      (file.type.startsWith('audio/') !== (category === 'audio')) || (visible !== 'true' && visible !== 'false') ||
      (reasonField !== null && (typeof reasonField !== 'string' || reasonField.length > 500))) return reply('Archivo o solicitud no validos.', 400)
    const reason = typeof reasonField === 'string' && reasonField.trim() ? reasonField.trim() : null
    const bytes = Buffer.from(await file.arrayBuffer())
    if (!matchesFormat(file.type, bytes)) return reply('El archivo no corresponde al formato indicado.', 400)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const { data, error } = await access.db.rpc('clinical_attachment_reserve', {
      p_session: sessionId, p_patient: id, p_guard: guardId, p_generation: Number(generation), p_key: key,
      p_name: file.name.slice(0, 240), p_mime: file.type, p_size: bytes.length, p_sha256: digest,
      p_category: category, p_visible: visible === 'true', p_reason: reason,
    })
    const parsed = reservation.safeParse(data)
    if (error || !parsed.success) return reply('No se pudo confirmar la reserva del adjunto.', 409)
    const reserved = parsed.data
    if (reserved.status === 'abandoned') return reply('La carga fue abandonada.', 409)
    const expectedPath = `${access.clinicId}/${id}/${reserved.uploadId}.${extensions[file.type]}`
    if (reserved.path !== expectedPath) return reply('No se pudo confirmar la reserva del adjunto.', 409)
    const admin = createAdminClient()
    // A failed upload response may hide a committed object; inspect it before retrying.
    if (reserved.status === 'pending') await access.db.storage.from('clinical').upload(reserved.path, bytes, { contentType: file.type, upsert: false })
    const downloaded = await admin.storage.from('clinical').download(reserved.path)
    if (downloaded.error || !downloaded.data || downloaded.data.size !== bytes.length) return reply('No se pudo confirmar la carga; reintenta sin cambiarla.', 503)
    const persisted = Buffer.from(await downloaded.data.arrayBuffer())
    if (!persisted.equals(bytes)) return reply('El archivo almacenado no coincide; consulta al administrador.', 409)
    const result = await admin.rpc('clinical_attachment_finalize_verified', { p_session: sessionId, p_patient: id, p_upload: reserved.uploadId, p_actor: access.session.userId, p_reason: reason })
    const confirmed = receipt.safeParse(result.data)
    if (result.error || !confirmed.success || confirmed.data.uploadId !== reserved.uploadId) return reply('No se pudo confirmar el adjunto; reintenta sin cambiarlo.', 503)
    return Response.json(confirmed.data, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch {
    // Never delete an object when a transport error may hide a committed operation.
    return reply('No se pudo confirmar el adjunto; reintenta sin cambiarlo.', 503)
  }
}
