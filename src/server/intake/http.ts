import 'server-only'
import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod'
import { createAdminClient } from '@/server/supabase/admin'
import { createClient } from '@/server/supabase/server'
import { todayLaPaz } from '@/lib/domain/time'
import { normalizeName } from '@/lib/domain/text'
import { contractSchema, envelopeSchema, strictJson, validateSubmission } from './schema'

const headers = { 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }
class PublicFailure extends Error { constructor(readonly code: string, readonly status: number) { super(code) } }
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { ...headers, ...(status === 429 ? { 'Retry-After': '60' } : {}) } })
const hash = (text: string) => '\\x' + createHash('sha256').update(text).digest('hex')
const loopback = (url: string | undefined) => !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
function numberEnv(key: string, fallback: number, max: number) {
  const value = Number(process.env[key] ?? fallback)
  if (!Number.isInteger(value) || value < 1 || value > max) throw new PublicFailure('NOT_AVAILABLE', 503)
  return value
}
function localAccess(request: Request) {
  // Fail closed: these operations cannot use shared Supabase or serve provisional content on a public host.
  if (process.env.INTAKE_LOCAL_ENABLED !== '1' || !loopback(process.env.NEXT_PUBLIC_SUPABASE_URL) ||
    !loopback(process.env.NEXT_PUBLIC_SITE_URL) || !loopback(request.url) || (process.env.INTAKE_IP_HASH_SECRET?.length ?? 0) < 32) throw new PublicFailure('NOT_AVAILABLE', 503)
  if (new URL(request.url).search || request.headers.get('origin') !== new URL(process.env.NEXT_PUBLIC_SITE_URL!).origin) throw new PublicFailure('INVALID_REQUEST', 403)
}
async function body(request: Request) {
  const limit = numberEnv('INTAKE_MAX_BODY_BYTES', 65536, 65536)
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' || request.headers.get('content-encoding')) throw new PublicFailure('INVALID_REQUEST', 415)
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw new PublicFailure('BODY_TOO_LARGE', 413)
  const reader = request.body?.getReader(), chunks: Uint8Array[] = []; let size = 0
  if (!reader) throw new PublicFailure('INVALID_REQUEST', 400)
  while (true) {
    const { value, done } = await reader.read(); if (done) break
    size += value.byteLength
    if (size > limit) { await reader.cancel(); throw new PublicFailure('BODY_TOO_LARGE', 413) }
    chunks.push(value)
  }
  try { return strictJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw new PublicFailure('INVALID_REQUEST', 400) }
}
function credential(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
  if (!token || Buffer.from(token, 'base64url').toString('base64url') !== token) throw new PublicFailure('FORM_UNAVAILABLE', 410)
  return hash(token)
}
function failed(error: unknown) {
  if (error instanceof PublicFailure) return reply({ error: error.code }, error.status)
  return reply({ error: 'TEMPORARY_FAILURE' }, 503) // Never log body, credential, raw SQL errors or stack.
}
async function rate(tokenHash: string, scope: 'context' | 'submit') {
  // Only loopback is enabled. Forwarded headers are deliberately ignored until a trusted ingress is configured.
  const ipHash = '\\x' + createHmac('sha256', process.env.INTAKE_IP_HASH_SECRET!).update('loopback').digest('hex')
  const db = createAdminClient()
  const { data, error } = await db.rpc('intake_rate', { p_token_hash: tokenHash, p_ip_hash: ipHash,
    p_token_limit: numberEnv('INTAKE_TOKEN_PER_MINUTE', 10, 1000), p_ip_limit: numberEnv('INTAKE_IP_PER_MINUTE', 60, 10000), p_scope: scope })
  if (error) throw new PublicFailure('TEMPORARY_FAILURE', 503)
  if (!data) throw new PublicFailure('RATE_LIMITED', 429)
  return db
}

export async function publicIntake(request: Request, operation: 'context' | 'submit') {
  try {
    localAccess(request)
    const tokenHash = credential(request), db = await rate(tokenHash, operation), input = await body(request)
    if (operation === 'context' ? !z.object({}).strict().safeParse(input).success : !envelopeSchema.safeParse(input).success) return reply({ error: 'VALIDATION_FAILED' }, 422)
    const { data, error } = await db.rpc('intake_contract', { p_token_hash: tokenHash, p_payload: operation === 'context' ? null : input, p_allow_fixture: true })
    if (error) throw new PublicFailure('TEMPORARY_FAILURE', 503)
    if (!data) throw new PublicFailure('FORM_UNAVAILABLE', 410)
    const contract = contractSchema.parse(data)
    if (operation === 'context') return reply(contract)
    const valid = validateSubmission(input, contract, todayLaPaz())
    if (!valid.success) return reply({ error: 'VALIDATION_FAILED', fields: [...new Set(valid.error.issues.map(i => i.path.join('.')).filter(p => /^[A-Za-z0-9.]{1,160}$/.test(p)))] }, 422)
    const result = await db.rpc('intake_receive', { p_token_hash: tokenHash, p_payload: input, p_allow_fixture: true })
    if (result.error) {
      if (result.error.message.includes('INTAKE_UNAVAILABLE') || result.error.message.includes('FORM_UNAVAILABLE')) throw new PublicFailure('FORM_UNAVAILABLE', 410)
      if (result.error.message.includes('INTAKE_INVALID')) throw new PublicFailure('VALIDATION_FAILED', 422)
      throw new PublicFailure('TEMPORARY_FAILURE', 503)
    }
    return reply(result.data)
  } catch (error) { return failed(error) }
}

const manageSchema = z.object({
  action: z.enum(['prepare', 'regenerate', 'revoke']), appointmentId: z.uuid(), formVersionId: z.uuid().nullable(),
  requestId: z.uuid().nullable(), idempotencyKey: z.uuid(), expectedRevision: z.number().int().nonnegative(),
  expectedRequestRevision: z.number().int().positive().nullable(), reason: z.string().trim().min(1).max(500).nullable(),
  supersedesSubmissionId: z.uuid().nullable().optional(),
}).strict()
const reviewSchema = z.object({
  appointmentId: z.uuid(), submissionId: z.uuid(), key: z.uuid(), patientRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  appointmentRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), anamnesisVersion: z.number().int().nonnegative(),
  reviewVersion: z.number().int().nonnegative(), outcome: z.enum(['reviewed', 'reconfirmed', 'needs_clarification']), identityConfirmed: z.boolean(), answersReviewed: z.boolean(),
  decisions: z.record(z.string().max(40), z.enum(['keep', 'apply'])), acknowledgments: z.array(z.string().max(80)).max(200), reason: z.string().trim().min(1).max(500).nullable(),
}).strict()
export async function privateIntake(request: Request, operation: 'manage' | 'wait' | 'review-context' | 'review-resolve') {
  try {
    localAccess(request)
    const db = await createClient(), { data: user, error: authError } = await db.auth.getUser()
    if (authError || !user.user) throw new PublicFailure('UNAUTHENTICATED', 401)
    const input = await body(request)
    let result
    if (operation === 'review-resolve') {
      const parsed = reviewSchema.safeParse(input)
      if (!parsed.success) throw new PublicFailure('INVALID_REQUEST', 400)
      const p = parsed.data
      const params = { p_appointment: p.appointmentId, p_submission: p.submissionId, p_key: p.key,
        p_patient_revision: p.patientRevision, p_appointment_revision: p.appointmentRevision, p_anamnesis_version: p.anamnesisVersion,
        p_review_version: p.reviewVersion, p_outcome: p.outcome, p_identity_confirmed: p.identityConfirmed, p_answers_reviewed: p.answersReviewed,
        p_decisions: p.decisions, p_acknowledgments: p.acknowledgments, p_reason: p.reason }
      if (p.decisions.name === 'apply') {
        // Read the immutable declaration under the caller's clinical permissions.
        // Never accept a normalized directory name from the browser.
        const context = await db.rpc('intake_name_projection_source', { p_appointment: p.appointmentId, p_submission: p.submissionId })
        if (context.error?.message?.includes('INTAKE_FORBIDDEN')) throw new PublicFailure('FORBIDDEN', 403)
        const identity = z.object({ givenNames: z.string(), familyNames: z.string() }).safeParse(context.data)
        if (context.error || !identity.success) throw new PublicFailure('TEMPORARY_FAILURE', 503)
        const name = normalizeName(`${identity.data.givenNames} ${identity.data.familyNames}`)
        result = await createAdminClient().rpc('intake_review_resolve_server', { ...params, p_name_normalized: name, p_actor: user.user.id })
      } else result = await db.rpc('intake_review_resolve', params)
    } else if (operation === 'review-context') {
      const parsed = z.object({ appointmentId: z.uuid(), submissionId: z.uuid() }).strict().safeParse(input)
      if (!parsed.success) throw new PublicFailure('INVALID_REQUEST', 400)
      result = await db.rpc('intake_review_context', { p_appointment: parsed.data.appointmentId, p_submission: parsed.data.submissionId })
    } else if (operation === 'wait') {
      const parsed = z.object({ appointmentId: z.uuid() }).strict().safeParse(input)
      if (!parsed.success) throw new PublicFailure('INVALID_REQUEST', 400)
      result = await db.rpc('intake_wait', { p_appointment: parsed.data.appointmentId })
    } else {
      const parsed = manageSchema.safeParse(input)
      if (!parsed.success) throw new PublicFailure('INVALID_REQUEST', 400)
      const p = parsed.data
      if ((p.action === 'prepare' && (p.requestId || p.expectedRequestRevision || (!p.supersedesSubmissionId && p.reason))) ||
        (p.supersedesSubmissionId && (p.action !== 'prepare' || !p.reason)) ||
        (p.action !== 'revoke' && !p.formVersionId) || (p.action !== 'prepare' && (!p.requestId || !p.expectedRequestRevision || !p.reason))) throw new PublicFailure('INVALID_REQUEST', 400)
      result = await db.rpc('intake_manage', { p_action: p.action, p_appointment: p.appointmentId, p_form: p.formVersionId,
        p_request: p.requestId, p_key: p.idempotencyKey, p_expected_revision: p.expectedRevision,
        p_expected_request_revision: p.expectedRequestRevision, p_reason: p.reason, p_supersedes: p.supersedesSubmissionId ?? null })
    }
    if (result.error) {
      if (result.error.message.includes('INTAKE_FORBIDDEN')) throw new PublicFailure('FORBIDDEN', 403)
      if (/INTAKE_REVIEW_CONFLICT|INTAKE_REVIEW_KEY_CONFLICT|INTAKE_IDENTITY_CONFLICT/.test(result.error.message)) throw new PublicFailure('CONFLICT', 409)
      if (/INTAKE_REVIEW_INVALID|INTAKE_REASON_REQUIRED|INTAKE_ACK_REQUIRED|INTAKE_PHONE_INVALID/.test(result.error.message)) throw new PublicFailure('VALIDATION_FAILED', 422)
      if (/INTAKE_CONFLICT|INTAKE_FORM_NOT_READY|INACTIVE_PATIENT|INVALID_INTAKE_APPOINTMENT/.test(result.error.message)) throw new PublicFailure('CONFLICT', 409)
      throw new PublicFailure('TEMPORARY_FAILURE', 503)
    }
    return reply(result.data)
  } catch (error) { return failed(error) }
}
