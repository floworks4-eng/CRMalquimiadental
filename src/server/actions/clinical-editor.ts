'use server'

import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { createClient } from '../supabase/server'
import { fail, ok, type ActionResult } from '../errors'

const id = z.uuid()
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const reason = z.string().trim().min(1).max(500)
const change = z.discriminatedUnion('action', [
  z.object({ tooth: z.number().int(), expectedRevision: revision, action: z.literal('clear') }).strict(),
  z.object({ tooth: z.number().int(), expectedRevision: revision, action: z.literal('set'), condition: z.string().min(1).max(60),
    surfaces: z.array(z.enum(['M', 'D', 'V', 'L', 'O', 'I'])).max(6), notes: z.string().max(2000).nullable().optional() }).strict(),
])
const scope = { patientId: id, sessionId: id }
const schema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('context'), ...scope }).strict(),
  z.object({ operation: z.literal('attachmentStatus'), ...scope }).strict(),
  z.object({ operation: z.literal('attachmentAbandon'), ...scope, uploadId: id, reason, warningAcknowledged: z.literal(true) }).strict(),
  z.object({ operation: z.literal('status'), ...scope }).strict(),
  z.object({ operation: z.literal('open'), ...scope, editorId: id, key: id, sessionRevision: revision, legacyRevision: revision, reason: reason.nullable() }).strict(),
  z.object({ operation: z.literal('save'), ...scope, guardId: id, generation: revision, sessionRevision: revision, legacyRevision: revision,
    key: id, note: z.string().max(12000).nullable(), changes: z.array(change).max(52), reason: reason.nullable() }).strict(),
  z.object({ operation: z.literal('receipt'), ...scope, guardId: id, key: id }).strict(),
  z.object({ operation: z.literal('resolve'), ...scope, guardId: id, generation: revision, action: z.enum(['confirm_saved', 'abandon']),
    saveKey: id.nullable(), key: id, reason, warningAcknowledged: z.boolean() }).strict(),
])

// Keep keys and the exact save payload in the client until the outcome is known.
// A transport error is uncertain, never a statement that the transaction failed.
export async function clinicalEditor(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return fail('VALIDATION', 'Revisa los datos del editor.')
  await requireCapability('encounters.write')
  const d = parsed.data
  const common = { p_patient: d.patientId, p_session: d.sessionId }
  let name: string
  let params: Record<string, unknown>
  switch (d.operation) {
    case 'context': name = 'clinical_observation_context'; params = common; break
    case 'attachmentStatus': name = 'clinical_attachment_status'; params = common; break
    case 'attachmentAbandon': name = 'clinical_attachment_abandon'; params = { ...common, p_upload: d.uploadId, p_reason: d.reason, p_warning_ack: d.warningAcknowledged }; break
    case 'status': name = 'clinical_editor_status'; params = common; break
    case 'open': name = 'clinical_editor_open'; params = { ...common, p_editor: d.editorId, p_key: d.key,
      p_expected_revision: d.sessionRevision, p_expected_legacy: d.legacyRevision, p_reason: d.reason }; break
    case 'save': name = 'clinical_observations_save'; params = { ...common, p_guard: d.guardId, p_generation: d.generation,
      p_expected_revision: d.sessionRevision, p_expected_legacy: d.legacyRevision, p_key: d.key, p_note: d.note, p_changes: d.changes, p_reason: d.reason }; break
    case 'receipt': name = 'clinical_observation_receipt'; params = { ...common, p_guard: d.guardId, p_key: d.key }; break
    case 'resolve': name = 'clinical_editor_resolve'; params = { ...common, p_guard: d.guardId, p_generation: d.generation,
      p_action: d.action, p_save_key: d.saveKey, p_key: d.key, p_reason: d.reason, p_warning_ack: d.warningAcknowledged }; break
  }
  const { data, error } = await (await createClient()).rpc(name, params)
  if (error) return fail('IMMUTABLE', 'No se pudo confirmar la operación. Comprueba su estado antes de volver a guardar o cerrar.')
  return ok(data)
}
