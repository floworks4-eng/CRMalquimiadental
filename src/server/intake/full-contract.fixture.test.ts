import { describe, expect, it } from 'vitest'
import { fullFixture } from './full-contract.fixture'
import { contractSchema, validateSubmission } from './schema'

const closed = Object.entries(fullFixture.clinicalFields).filter(([, field]) => field.type === 'answer').map(([key]) => key)
const answers = () => Object.fromEntries(closed.map(key => [key, { value: 'unknown', detail: null }]))
const payload = () => ({
  submissionKey: '00000000-0000-4000-8000-000000009001', formVersion: fullFixture.formVersion,
  identification: { givenNames: 'Persona', familyNames: 'Ficticia', birthDate: '1990-01-01' },
  clinicalAnswers: answers(),
  acceptance: { accepted: true, acceptanceVersion: fullFixture.acceptanceVersion, mechanism: 'explicit_button_v1', signerRole: 'patient', signer: { givenNames: 'Persona', familyNames: 'Ficticia' } },
})
const valid = (p: unknown) => validateSubmission(p, fullFixture, '2026-12-21').success

describe('full intake contract fixture, not for patients', () => {
  it('covers every logical field without defaulting closed answers', () => {
    expect(contractSchema.safeParse(fullFixture).success).toBe(true)
    expect(Object.keys(fullFixture.clinicalFields)).toHaveLength(32)
    expect(closed).toHaveLength(22)
    expect(valid(payload())).toBe(true)
    const p = payload(); delete p.clinicalAnswers.bruxism
    expect(valid(p)).toBe(false)
  })
  it('keeps displayed option labels inside the immutable definition', () => {
    expect(fullFixture.clinicalFields.cigarettePeriod.choiceLabels?.week).toBe('Semana')
    const invalid = structuredClone(fullFixture)
    invalid.clinicalFields.cigarettePeriod.choiceLabels = { other: 'Otra' }
    expect(contractSchema.safeParse(invalid).success).toBe(false)
  })
  it('requires an explicit smoking quantity and period together when provided', () => {
    const p = payload(); p.clinicalAnswers.smoking = { value: 'yes', detail: null }
    expect(valid(p)).toBe(true) // Unknown quantity is permitted.
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, cigaretteCount: 2 } })).toBe(false)
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, cigaretteCount: 0, cigarettePeriod: 'day' } })).toBe(false)
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, cigaretteCount: 2, cigarettePeriod: 'day' } })).toBe(true)
    expect(valid({ ...payload(), clinicalAnswers: { ...answers(), cigaretteCount: 2, cigarettePeriod: 'day' } })).toBe(false)
  })
  it('enforces conditional answers without silently removing them', () => {
    const p = payload()
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, hivTestResult: 'positive' } })).toBe(false)
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, hivTest: { value: 'yes' }, hivTestResult: 'unknown', gestationWeeks: 12 } })).toBe(true)
    expect(valid({ ...p, clinicalAnswers: { ...p.clinicalAnswers, possiblePregnancy: { value: 'no' }, gestationWeeks: 12 } })).toBe(false)
  })
})
