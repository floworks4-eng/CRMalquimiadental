'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { fail, ok, type ActionResult } from '../errors'
import { createClient } from '../supabase/server'
import { normalizeBoPhone } from '@/lib/domain/phone'

const settings = z.object({
  enabled: z.boolean(), testPhones: z.string().max(400), sharePrices: z.boolean(), ackComplaints: z.boolean(),
  discounts: z.string().max(2000), info: z.string().max(6000), doctorEmail: z.union([z.literal(''), z.email().max(200)]),
})

export async function saveAgentSettings(input: unknown): Promise<ActionResult> {
  const p = settings.safeParse(input)
  if (!p.success) return fail('VALIDATION', 'Revisa los datos.')
  const s = await requireCapability('settings.manage')
  const raw = p.data.testPhones.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)
  const phones = raw.map(normalizeBoPhone)
  if (phones.some((x) => !x)) return fail('VALIDATION', 'Hay un celular de prueba inválido.', { testPhones: 'Usa celulares de Bolivia separados por coma.' })
  const { error } = await (await createClient()).from('bot_settings').upsert(
    {
      clinic_id: s.member.clinicId, enabled: p.data.enabled, test_phones: phones, share_prices: p.data.sharePrices,
      ack_complaints: p.data.ackComplaints, discounts: p.data.discounts.trim(), info: p.data.info.trim(), doctor_email: p.data.doctorEmail.trim(),
    },
    { onConflict: 'clinic_id' },
  )
  if (error) return fail('INTERNAL', 'No se pudo guardar.')
  revalidatePath('/agente')
  return ok(undefined)
}
