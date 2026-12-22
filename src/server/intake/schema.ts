import { z } from 'zod'
import { parsePhoneNumberFromString } from 'libphonenumber-js'

// PostgreSQL char_length counts Unicode code points, not UTF-16 code units.
const textLength = (value: string) => Array.from(value).length
const boundedText = (max: number) => z.string().refine(value => textLength(value) <= max)
const name = boundedText(80).refine(v => v.trim().length > 0)
const optionalText = (max: number) => boundedText(max).nullable().optional()
const phone = z.string().max(32).refine(v => !!parsePhoneNumberFromString(v, 'BO')?.isValid()).nullable().optional()
const representative = z.object({
  givenNames: name, familyNames: name, relationship: boundedText(80).refine(v => v.trim().length > 0),
  identityDocument: optionalText(40), phone, representationReason: optionalText(500),
}).strict()
export const envelopeSchema = z.object({
  submissionKey: z.uuid(), formVersion: z.string().min(1).max(100),
  identification: z.object({
    givenNames: name, familyNames: name, birthDate: z.iso.date(), identityDocument: optionalText(40),
    email: z.email().max(254).nullable().optional(), sex: z.enum(['F', 'M', 'X']).nullable().optional(),
    residence: optionalText(80), address: optionalText(200), mobilePhone: phone, landlinePhone: phone,
    maritalStatus: optionalText(80), occupation: optionalText(120), representative: representative.nullable().optional(),
  }).strict(),
  clinicalAnswers: z.record(z.string(), z.unknown()),
  acceptance: z.object({
    accepted: z.literal(true), acceptanceVersion: z.string().min(1).max(100),
    mechanism: z.literal('explicit_button_v1'), signerRole: z.enum(['patient', 'representative']),
    signer: z.object({ givenNames: name, familyNames: name, identityDocument: optionalText(40) }).strict(),
  }).strict(),
}).strict()

const fieldSchema = z.object({
  type: z.enum(['answer', 'text', 'integer', 'enum']), label: z.string().max(1000).optional(),
  allowNotApplicable: z.boolean().optional(), required: z.boolean().optional(),
  maxLength: z.number().int().min(1).max(2000).optional(), min: z.number().int().optional(), max: z.number().int().optional(),
  choices: z.array(z.string().max(100)).max(50).optional(),
  choiceLabels: z.record(z.string().max(100), z.string().min(1).max(200)).optional(),
  when: z.object({ field: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,79}$/), values: z.array(z.string()).min(1).max(10) }).strict().optional(),
}).strict().refine(field => !field.choiceLabels || (field.type === 'enum' && Object.keys(field.choiceLabels).every(choice => field.choices?.includes(choice))), 'Invalid choice labels')
export const contractSchema = z.object({
  formVersion: z.string(), clinicalFields: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,79}$/), fieldSchema),
  acceptanceVersion: z.string(), acceptanceText: z.string(),
}).strict()
export type IntakeContract = z.infer<typeof contractSchema>

export function validateSubmission(input: unknown, contract: IntakeContract, today: string) {
  const shape: Record<string, z.ZodType> = {}
  for (const [key, field] of Object.entries(contract.clinicalFields)) {
    let validator: z.ZodType
    if (field.type === 'answer') validator = z.object({
      value: z.enum(field.allowNotApplicable ? ['yes', 'no', 'unknown', 'not_applicable'] : ['yes', 'no', 'unknown']),
      detail: optionalText(1000),
    }).strict()
    else if (field.type === 'text') validator = boundedText(field.maxLength ?? 1000)
    else if (field.type === 'integer') validator = z.number().int().min(field.min ?? 0).max(field.max ?? 1000)
    else validator = z.string().refine(v => (field.choices ?? []).includes(v))
    shape[key] = field.when || (field.type !== 'answer' && !field.required) ? validator.nullable().optional() : validator
  }
  const schema = envelopeSchema.extend({ clinicalAnswers: z.object(shape).strict() }).superRefine((body, ctx) => {
    const issue = (path: (string | number)[]) => ctx.addIssue({ code: 'custom', message: 'Revisa este campo.', path })
    const id = body.identification, rep = id.representative
    if (id.birthDate > today) issue(['identification', 'birthDate'])
    const age = Number(today.slice(0, 4)) - Number(id.birthDate.slice(0, 4)) - (today.slice(5) < id.birthDate.slice(5) ? 1 : 0)
    if (age < 18 && !rep) issue(['identification', 'representative'])
    if (rep && age >= 18 && !rep.representationReason?.trim()) issue(['identification', 'representative', 'representationReason'])
    if (textLength(id.givenNames.trim() + ' ' + id.familyNames.trim()) > 120) issue(['identification', 'givenNames'])
    const expectedSigner = rep ?? id, signer = body.acceptance.signer
    if (body.acceptance.signerRole !== (rep ? 'representative' : 'patient') ||
      signer.givenNames.trim() !== expectedSigner.givenNames.trim() || signer.familyNames.trim() !== expectedSigner.familyNames.trim() ||
      (signer.identityDocument ?? null) !== (expectedSigner.identityDocument ?? null)) issue(['acceptance', 'signer'])
    if (body.formVersion !== contract.formVersion) issue(['formVersion'])
    if (body.acceptance.acceptanceVersion !== contract.acceptanceVersion) issue(['acceptance', 'acceptanceVersion'])
    for (const [key, field] of Object.entries(contract.clinicalFields)) {
      if (!field.when) continue
      const dependency = body.clinicalAnswers[field.when.field]
      const value = dependency && typeof dependency === 'object' && 'value' in dependency ? dependency.value : dependency
      const active = field.when.values.includes(String(value))
      const answer = body.clinicalAnswers[key]
      if ((!active && answer != null) || (active && (field.type === 'answer' || field.required) && answer == null)) issue(['clinicalAnswers', key])
    }
    // The versioned contract includes these two fields as a single quantity.
    if ('cigaretteCount' in contract.clinicalFields && 'cigarettePeriod' in contract.clinicalFields) {
      const count = body.clinicalAnswers.cigaretteCount
      const period = body.clinicalAnswers.cigarettePeriod
      if ((count == null) !== (period == null)) {
        issue(['clinicalAnswers', count == null ? 'cigaretteCount' : 'cigarettePeriod'])
      }
      const smoking = body.clinicalAnswers.smoking
      if (count === 0 && smoking && typeof smoking === 'object' && 'value' in smoking && smoking.value === 'yes') {
        issue(['clinicalAnswers', 'cigaretteCount'])
      }
    }
  })
  return schema.safeParse(input)
}

// JSON.parse validates syntax first; this walk additionally rejects repeated decoded keys and excessive nesting.
export function strictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text)
  let at = 0
  const ws = () => { while (/\s/.test(text[at] ?? '') && at < text.length) at++ }
  const string = () => {
    const start = at++
    while (at < text.length) { if (text[at++] === '"') break; if (text[at - 1] === '\\') at++ }
    const decoded = JSON.parse(text.slice(start, at)) as string
    if (decoded.includes('\u0000') || [...decoded].some(char => char.length === 1 && char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdfff)) throw new Error('INVALID_JSON')
    return decoded
  }
  const value = (depth: number) => {
    if (depth > 32) throw new Error('INVALID_JSON')
    ws()
    if (text[at] === '"') { string(); return }
    if (text[at] === '{') {
      at++; ws(); const keys = new Set<string>()
      if (text[at] === '}') { at++; return }
      while (true) {
        ws(); const key = string()
        if (keys.has(key)) throw new Error('INVALID_JSON')
        keys.add(key); ws(); at++; value(depth + 1); ws()
        if (text[at++] === '}') break
      }
    } else if (text[at] === '[') {
      at++; ws(); if (text[at] === ']') { at++; return }
      while (true) { value(depth + 1); ws(); if (text[at++] === ']') break }
    } else { while (at < text.length && !/[\s,}\]]/.test(text[at])) at++ }
  }
  value(0)
  return parsed
}
