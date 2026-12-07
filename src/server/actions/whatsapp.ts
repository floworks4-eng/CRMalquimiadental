'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { fail, ok, type ActionResult } from '../errors'
import { rpcError } from '../errors-rpc'
import { createClient } from '../supabase/server'
import { normalizeBoPhone } from '@/lib/domain/phone'

const mode = z.object({ conversationId: z.uuid(), mode: z.enum(['bot', 'human']) })
const resolve = z.object({ caseId: z.uuid(), returnToBot: z.boolean() })
const settings = z.object({ enabled: z.boolean(), testPhones: z.string().max(400), sharePrices: z.boolean(), ackComplaints: z.boolean(), info: z.string().max(6000) })

export async function setConversationMode(input: unknown): Promise<ActionResult> {
  const p = mode.safeParse(input)
  if (!p.success) return fail('VALIDATION', 'Revisa los datos.')
  await requireCapability('whatsapp.manage')
  const { error } = await (await createClient()).rpc('wa_set_mode', { p_conversation: p.data.conversationId, p_mode: p.data.mode })
  if (error) return rpcError(error.message, error.code)
  revalidatePath('/whatsapp')
  return ok(undefined)
}

export async function resolveCase(input: unknown): Promise<ActionResult> {
  const p = resolve.safeParse(input)
  if (!p.success) return fail('VALIDATION', 'Revisa los datos.')
  await requireCapability('whatsapp.manage')
  const { error } = await (await createClient()).rpc('wa_resolve_case', { p_case: p.data.caseId, p_return_to_bot: p.data.returnToBot })
  if (error) return rpcError(error.message, error.code)
  revalidatePath('/whatsapp')
  return ok(undefined)
}

export async function saveBotSettings(input: unknown): Promise<ActionResult> {
  const p = settings.safeParse(input)
  if (!p.success) return fail('VALIDATION', 'Revisa los datos.')
  const s = await requireCapability('settings.manage')
  const raw = p.data.testPhones.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)
  const phones = raw.map(normalizeBoPhone)
  if (phones.some((x) => !x)) return fail('VALIDATION', 'Hay un celular de prueba inválido.', { testPhones: 'Usa celulares de Bolivia separados por coma.' })
  const { error } = await (await createClient()).from('bot_settings').upsert(
    { clinic_id: s.member.clinicId, enabled: p.data.enabled, test_phones: phones, share_prices: p.data.sharePrices, ack_complaints: p.data.ackComplaints, info: p.data.info.trim() },
    { onConflict: 'clinic_id' },
  )
  if (error) return fail('INTERNAL', 'No se pudo guardar.')
  revalidatePath('/whatsapp')
  return ok(undefined)
}
