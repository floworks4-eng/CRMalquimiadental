import 'server-only'
import { createClient } from '../supabase/server'
import { requireCapability } from '../auth/guards'

export type AgentSettings = { enabled: boolean; testPhones: string; sharePrices: boolean; ackComplaints: boolean; discounts: string; info: string; doctorEmail: string }

export async function getAgentPanel(): Promise<AgentSettings> {
  const s = await requireCapability('settings.manage')
  const { data, error } = await (await createClient())
    .from('bot_settings').select('enabled, test_phones, share_prices, ack_complaints, discounts, info, doctor_email').eq('clinic_id', s.member.clinicId).maybeSingle()
  if (error) throw new Error('No pudimos cargar el asistente')
  const st = data as { enabled: boolean; test_phones: string[]; share_prices: boolean; ack_complaints: boolean; discounts: string; info: string; doctor_email: string } | null
  return {
    enabled: st?.enabled ?? false, testPhones: (st?.test_phones ?? []).join(', '), sharePrices: st?.share_prices ?? false,
    ackComplaints: st?.ack_complaints ?? false, discounts: st?.discounts ?? '', info: st?.info ?? '', doctorEmail: st?.doctor_email ?? '',
  }
}
