'use server'

import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { createClient } from '../supabase/server'
import { fail, ok, type ActionResult } from '../errors'
import { rpcError } from '../errors-rpc'

const id = z.uuid()
const schema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('list'), encounterId: id }).strict(),
  z.object({ operation: z.literal('propose'), encounterId: id, key: id, recommendation: z.string().trim().min(1).max(2000), treatmentId: id.nullable() }).strict(),
  z.object({ operation: z.literal('revise'), previousId: id, key: id, recommendation: z.string().trim().min(1).max(2000), treatmentId: id.nullable() }).strict(),
  z.object({ operation: z.literal('reconcile'), encounterId: id, itemId: id, key: id, expectedPriceCents: z.number().int().min(0).max(2147483647), expectedVersion: z.number().int().positive(), reason: z.string().trim().min(3).max(500) }).strict(),
  z.object({ operation: z.literal('book'), proposalId: id, key: id, dentistId: id, cabinetId: id, startsAt: z.iso.datetime({ offset: true }) }).strict(),
])

export async function followup(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail('VALIDATION', 'Revisa los datos del seguimiento.')
  await requireCapability('encounters.write')
  const d = parsed.data
  const name = d.operation === 'list' ? 'followup_list' : d.operation === 'propose' ? 'followup_propose' : d.operation === 'revise' ? 'followup_revise' : d.operation === 'reconcile' ? 'followup_reconcile_quote' : 'followup_confirm_appointment'
  const params = d.operation === 'list' ? { p_encounter: d.encounterId } : d.operation === 'propose'
    ? { p_encounter: d.encounterId, p_key: d.key, p_recommendation: d.recommendation, p_treatment: d.treatmentId }
    : d.operation === 'revise' ? { p_previous: d.previousId, p_key: d.key, p_recommendation: d.recommendation, p_treatment: d.treatmentId }
      : d.operation === 'reconcile' ? { p_encounter: d.encounterId, p_item: d.itemId, p_key: d.key, p_expected_price: d.expectedPriceCents, p_expected_version: d.expectedVersion, p_reason: d.reason }
      : { p_proposal: d.proposalId, p_key: d.key, p_dentist: d.dentistId, p_cabinet: d.cabinetId, p_starts_at: d.startsAt }
  const { data, error } = await (await createClient()).rpc(name, params)
  if (error) {
    if (error.code === 'P0001' && ['SLOT_TAKEN', 'CLOSED', 'HOLIDAY', 'OUTSIDE_HOURS', 'NO_SCHEDULE', 'TIME_OFF', 'PAST', 'BAD_GRANULARITY', 'BAD_DURATION', 'INVALID_REFERENCE'].includes(error.message)) return rpcError(error.message, error.code)
    if (error.code === 'P0001' && ['FOLLOWUP_SUPERSEDED', 'FOLLOWUP_INVALID', 'FOLLOWUP_ALREADY_BOOKED', 'FOLLOWUP_QUOTE_CONFLICT'].includes(error.message)) return fail('CONFLICT', 'La propuesta o el plan cambiaron. Actualiza su estado antes de continuar.')
    return fail('INTERNAL', 'No se pudo confirmar la operación. Conserva los datos y consulta el estado antes de repetirla.')
  }
  return ok(data)
}
