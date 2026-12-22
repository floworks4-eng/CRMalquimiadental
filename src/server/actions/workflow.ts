'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { fail, ok, type ActionResult } from '../errors'
import { rpcError } from '../errors-rpc'
import { createClient } from '../supabase/server'

const appointment = z.object({ appointmentId: z.uuid() })
const finish = appointment.extend({ idempotencyKey: z.string().min(8).max(100) })
const financialFinish = z.object({
  encounterId: z.uuid(), idempotencyKey: z.string().min(8).max(100),
  amountCents: z.number().int().min(0).max(2147483647), discountCents: z.number().int().min(0).max(2147483647),
  method: z.enum(['cash', 'qr', 'transfer', 'card']).nullable(),
  discountReason: z.string().max(500).nullable(), reference: z.string().max(500).nullable(),
}).strict().refine(value => value.amountCents === 0 || value.method !== null)

export type FinishCareResult = {
  encounterId: string
  invoiceId: string | null
  totalCents: number
  pendingSupplyCount: number
}

function refreshCare(appointmentId: string, patientId: string) {
  revalidatePath('/inicio')
  revalidatePath('/agenda')
  revalidatePath('/consulta')
  revalidatePath('/recepcion')
  revalidatePath(`/consulta/${appointmentId}`)
  revalidatePath(`/pacientes/${patientId}`)
}

export async function startCare(input: { appointmentId: string }): Promise<ActionResult<{ encounterId: string }>> {
  const parsed = appointment.safeParse(input)
  if (!parsed.success) return fail('VALIDATION', 'Cita no válida.')
  await requireCapability('encounters.write')
  const { data, error } = await (await createClient()).rpc('start_care', { p_appointment: parsed.data.appointmentId })
  if (error) return rpcError(error.message, error.code)
  const { encounterId, patientId } = data as { encounterId: string; patientId: string }
  refreshCare(parsed.data.appointmentId, patientId)
  return ok({ encounterId })
}

export async function finishCare(input: { appointmentId: string; idempotencyKey: string }): Promise<ActionResult<FinishCareResult>> {
  const parsed = finish.safeParse(input)
  if (!parsed.success) return fail('VALIDATION', 'Revisa la cita y la clave de cierre.')
  const session = await requireCapability('encounters.finish')
  const db = await createClient()
  const { appointmentId, idempotencyKey } = parsed.data
  const { data: encounter, error: lookupError } = await db.from('encounters').select('id, patient_id')
    .eq('clinic_id', session.member.clinicId).eq('appointment_id', appointmentId).maybeSingle()
  if (lookupError) return rpcError(lookupError.message, lookupError.code)
  if (!encounter) return fail('NOT_FOUND', 'No encontramos una atención para esta cita.')

  let { data, error } = await db.rpc('finish_care', { p_encounter: encounter.id, p_idempotency_key: idempotencyKey })
  // The database decides which circuit is active; a transition between calls fails closed.
  if (error?.message === 'UNIFIED_FINISH_REQUIRED') {
    const unified = await db.rpc('finish_care_financial', { p_encounter: encounter.id, p_key: idempotencyKey,
      p_method: null, p_amount: 0, p_discount: 0, p_reason: null, p_reference: null })
    data = unified.data
    error = unified.error
  }
  if (error?.message === 'EVALUATION_NOTE_REQUIRED') {
    return fail('VALIDATION', 'Guarda una nota de evaluación o agrega el tratamiento realizado para finalizar.')
  }
  if (error) return rpcError(error.message, error.code, error.details)
  refreshCare(appointmentId, encounter.patient_id)
  revalidatePath('/inventario')
  revalidatePath('/caja')
  return ok(data as FinishCareResult)
}

// Prepared for the unified circuit; no existing screen calls this action yet.
export async function finishCareFinancial(input: unknown): Promise<ActionResult<FinishCareResult & { paidCents: number; balanceCents: number; invoiceNumber: string | null }>> {
  const parsed = financialFinish.safeParse(input)
  if (!parsed.success) return fail('VALIDATION', 'Revisa los datos del cierre.')
  await requireCapability('encounters.finish')
  const d = parsed.data
  const { data, error } = await (await createClient()).rpc('finish_care_financial', {
    p_encounter: d.encounterId, p_key: d.idempotencyKey, p_method: d.method,
    p_amount: d.amountCents, p_discount: d.discountCents, p_reason: d.discountReason, p_reference: d.reference,
  })
  if (error) return rpcError(error.message, error.code, error.details)
  revalidatePath('/consulta')
  revalidatePath('/agenda')
  revalidatePath('/caja')
  revalidatePath('/inventario')
  return ok(data as FinishCareResult & { paidCents: number; balanceCents: number; invoiceNumber: string | null })
}
