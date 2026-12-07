import 'server-only'
import { createClient } from '../supabase/server'
import { requireCapability } from '../auth/guards'

export type WaCase = {
  id: string; kind: string; priority: 'urgent' | 'high' | 'normal'; summary: string; createdAt: string
  conversationId: string; contact: string; phone: string
}
export type WaConversation = {
  id: string; contact: string; phone: string; patientId: string | null; mode: 'bot' | 'human'
  stage: 'new' | 'interested' | 'hot' | 'booked' | 'lost'; score: number; interest: string | null; note: string | null
  fromAd: string | null; lastAt: string | null
}
export type WaMessage = { id: string; direction: 'in' | 'out'; body: string; agent: string | null; status: string | null; at: string }
export type WaSettings = { enabled: boolean; testPhones: string; sharePrices: boolean; ackComplaints: boolean; info: string }
export type WaBoard = {
  cases: WaCase[]; conversations: WaConversation[]; selected: WaConversation | null; messages: WaMessage[]
  settings: WaSettings; canConfigure: boolean; treatmentCount: number
}

type ConvRow = {
  id: string; phone_e164: string; profile_name: string | null; patient_id: string | null; mode: 'bot' | 'human'
  lead_stage: WaConversation['stage']; lead_score: number; lead_interest: string | null; lead_note: string | null
  referral: { headline?: string } | null; last_inbound_at: string | null; patient: { full_name: string } | null
}
const CONV = 'id, phone_e164, profile_name, patient_id, mode, lead_stage, lead_score, lead_interest, lead_note, referral, last_inbound_at, patient:patients(full_name)'
const toConv = (r: ConvRow): WaConversation => ({
  id: r.id, contact: r.patient?.full_name ?? r.profile_name ?? r.phone_e164, phone: r.phone_e164, patientId: r.patient_id, mode: r.mode,
  stage: r.lead_stage, score: r.lead_score, interest: r.lead_interest, note: r.lead_note, fromAd: r.referral?.headline ?? null, lastAt: r.last_inbound_at,
})

export async function getWhatsappBoard(selectedId?: string): Promise<WaBoard> {
  const s = await requireCapability('whatsapp.manage')
  const supabase = await createClient()
  const clinic = s.member.clinicId
  const [cases, conversations, settings, treatments, selected, messages] = await Promise.all([
    supabase.from('wa_cases').select(`id, kind, priority, summary, created_at, conversation:wa_conversations(${CONV})`).eq('clinic_id', clinic).eq('status', 'open').order('created_at', { ascending: false }).limit(50),
    supabase.from('wa_conversations').select(CONV).eq('clinic_id', clinic).order('last_inbound_at', { ascending: false }).limit(100),
    supabase.from('bot_settings').select('enabled, test_phones, share_prices, ack_complaints, info').eq('clinic_id', clinic).maybeSingle(),
    supabase.from('treatments').select('id', { count: 'exact', head: true }).eq('clinic_id', clinic).eq('active', true),
    selectedId ? supabase.from('wa_conversations').select(CONV).eq('id', selectedId).maybeSingle() : null,
    selectedId ? supabase.from('wa_messages').select('id, direction, body, agent, status, created_at').eq('conversation_id', selectedId).order('created_at', { ascending: false }).limit(60) : null,
  ])
  if (cases.error || conversations.error || settings.error || selected?.error || messages?.error) throw new Error('No pudimos cargar WhatsApp')
  const rank = { urgent: 0, high: 1, normal: 2 }
  const st = settings.data as { enabled: boolean; test_phones: string[]; share_prices: boolean; ack_complaints: boolean; info: string } | null
  return {
    cases: ((cases.data ?? []) as unknown as { id: string; kind: string; priority: WaCase['priority']; summary: string; created_at: string; conversation: ConvRow }[])
      .map((r) => ({ id: r.id, kind: r.kind, priority: r.priority, summary: r.summary, createdAt: r.created_at, conversationId: r.conversation.id, contact: toConv(r.conversation).contact, phone: r.conversation.phone_e164 }))
      .sort((a, b) => rank[a.priority] - rank[b.priority]),
    conversations: ((conversations.data ?? []) as unknown as ConvRow[]).map(toConv),
    selected: selected?.data ? toConv(selected.data as unknown as ConvRow) : null,
    messages: ((messages?.data ?? []) as { id: string; direction: 'in' | 'out'; body: string | null; agent: string | null; status: string | null; created_at: string }[])
      .reverse()
      .map((m) => ({ id: m.id, direction: m.direction, body: m.body ?? '', agent: m.agent, status: m.status, at: m.created_at })),
    settings: { enabled: st?.enabled ?? false, testPhones: (st?.test_phones ?? []).join(', '), sharePrices: st?.share_prices ?? false, ackComplaints: st?.ack_complaints ?? false, info: st?.info ?? '' },
    canConfigure: s.member.role === 'clinic_admin',
    treatmentCount: treatments.count ?? 0,
  }
}
