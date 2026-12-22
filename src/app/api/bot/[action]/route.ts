import { timingSafeEqual } from 'node:crypto'
import { ZodError } from 'zod'
import { createAdminClient } from '@/server/supabase/admin'
import { actions, type Action, type BotDb } from '@/server/bot/handlers'
import { verifySignature } from '@/server/bot/rules'

// Unica puerta del asistente de WhatsApp (n8n). Sin sesion: token propio, y en la entrada ademas la firma de YCloud.
export const dynamic = 'force-dynamic'

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function authorized(header: string | null) {
  const token = process.env.BOT_API_TOKEN ?? ''
  const got = Buffer.from(header ?? '')
  const expected = Buffer.from(`Bearer ${token}`)
  return token.length >= 32 && got.length === expected.length && timingSafeEqual(got, expected)
}

function database(): BotDb {
  const supabase = createAdminClient()
  return {
    async rpc(fn, args) {
      const { data, error } = await supabase.rpc(fn, args)
      if (error) throw new Error(error.message)
      return data
    },
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  if (!authorized(request.headers.get('authorization'))) return json({ error: 'UNAUTHORIZED' }, 401)
  const { action } = await params
  if (!Object.hasOwn(actions, action)) return json({ error: 'NOT_FOUND' }, 404)
  const raw = await request.text()
  if (raw.length > 100_000) return json({ error: 'TOO_LARGE' }, 413)
  if (action === 'inbound' && !verifySignature(raw, request.headers.get('ycloud-signature'), process.env.YCLOUD_WEBHOOK_SECRET ?? '')) {
    return json({ error: 'BAD_SIGNATURE' }, 401)
  }
  try {
    const body: unknown = raw ? JSON.parse(raw) : {}
    return json(await actions[action as Action](database(), body))
  } catch (e) {
    if (e instanceof ZodError || e instanceof SyntaxError) return json({ error: 'INVALID_PAYLOAD' }, 400)
    // Sin contenido de mensajes en los logs.
    console.error('bot', action, (e as Error).message)
    return json({ error: 'INTERNAL' }, 500)
  }
}
