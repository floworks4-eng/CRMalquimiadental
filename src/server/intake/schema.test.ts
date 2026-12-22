import { describe, expect, it } from 'vitest'
import { strictJson, validateSubmission, type IntakeContract } from './schema'

const contract: IntakeContract = { formVersion: 'fixture', acceptanceVersion: 'fixture', acceptanceText: 'FICTICIO sin validez', clinicalFields: {
  fixtureQuestion: { type: 'answer' }, fixtureDetail: { type: 'text', required: true, maxLength: 20, when: { field: 'fixtureQuestion', values: ['yes'] } },
  fixtureCount: { type: 'integer', min: 0, max: 10 }, fixtureChoice: { type: 'enum', choices: ['one', 'unknown'] },
} }
const payload = () => ({ submissionKey: '00000000-0000-4000-8000-000000009001', formVersion: 'fixture',
  identification: { givenNames: 'Paciente Ficticio', familyNames: 'Prueba', birthDate: '1990-01-01' },
  clinicalAnswers: { fixtureQuestion: { value: 'unknown', detail: null } },
  acceptance: { accepted: true, acceptanceVersion: 'fixture', mechanism: 'explicit_button_v1', signerRole: 'patient', signer: { givenNames: 'Paciente Ficticio', familyNames: 'Prueba' } },
})
const validate = (p: unknown) => validateSubmission(p, contract, '2026-11-24').success
describe('strict intake contract', () => {
  it('accepts explicit unknown without inventing details', () => { expect(validate(payload())).toBe(true) })
  it.each([
    { patientId: '00000000-0000-4000-8000-000000009001' }, { clinicId: 'arbitrary' }, { token: 'arbitrary' }, { tooth: 16 },
  ])('rejects unexpected identifiers and professional fields: %j', extra => { expect(validate({ ...payload(), ...extra })).toBe(false) })
  it.each([null, 'yes', {}, { value: null }, { value: 'not_applicable' }, { value: 'yes', detail: 7 }, { value: 'no', injected: true }])('rejects invalid closed answer %j', value => {
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: value } })).toBe(false)
  })
  it('enforces conditional fields without erasing their contents', () => {
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'yes' } } })).toBe(false)
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'yes' }, fixtureDetail: 'Dato ficticio' } })).toBe(true)
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'no' }, fixtureDetail: 'No debe ocultarse' } })).toBe(false)
  })
  it('rejects invalid numeric/enum types', () => {
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'unknown' }, fixtureCount: '2' } })).toBe(false)
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'unknown' }, fixtureCount: 11 } })).toBe(false)
    expect(validate({ ...payload(), clinicalAnswers: { fixtureQuestion: { value: 'unknown' }, fixtureChoice: 'invented' } })).toBe(false)
  })
  it('requires representation for minors and the matching signer identity', () => {
    expect(validate({ ...payload(), identification: { ...payload().identification, birthDate: '2020-01-01' } })).toBe(false)
    expect(validate({ ...payload(), acceptance: { ...payload().acceptance, signer: { givenNames: 'Otra persona', familyNames: 'Prueba' } } })).toBe(false)
    expect(validate({ ...payload(), identification: { ...payload().identification, birthDate: '2027-01-01' } })).toBe(false)
  })
  it('rejects changed acceptance and form versions', () => {
    expect(validate({ ...payload(), formVersion: 'other' })).toBe(false)
    expect(validate({ ...payload(), acceptance: { ...payload().acceptance, accepted: false } })).toBe(false)
  })
  it('counts Unicode code points like PostgreSQL for names and clinical text', () => {
    const symbol = '𝒜', p = payload()
    const given = symbol.repeat(80), family = symbol.repeat(39)
    const identity = { ...p.identification, givenNames: given, familyNames: family, identityDocument: symbol.repeat(40) }
    const acceptance = { ...p.acceptance, signer: { givenNames: given, familyNames: family, identityDocument: identity.identityDocument } }
    const clinicalAnswers = { fixtureQuestion: { value: 'yes', detail: symbol.repeat(1000) }, fixtureDetail: symbol.repeat(20) }
    const complete = { ...p, identification: identity, acceptance, clinicalAnswers }
    expect(validate(complete)).toBe(true)
    expect(validate({ ...complete, identification: { ...identity, givenNames: symbol.repeat(81) }, acceptance: { ...acceptance, signer: { ...acceptance.signer, givenNames: symbol.repeat(81) } } })).toBe(false)
    expect(validate({ ...complete, identification: { ...identity, familyNames: symbol.repeat(40) }, acceptance: { ...acceptance, signer: { ...acceptance.signer, familyNames: symbol.repeat(40) } } })).toBe(false)
    expect(validate({ ...complete, identification: { ...identity, identityDocument: symbol.repeat(41) }, acceptance: { ...acceptance, signer: { ...acceptance.signer, identityDocument: symbol.repeat(41) } } })).toBe(false)
    expect(validate({ ...complete, clinicalAnswers: { ...clinicalAnswers, fixtureDetail: symbol.repeat(21) } })).toBe(false)
    expect(validate({ ...complete, clinicalAnswers: { ...clinicalAnswers, fixtureQuestion: { value: 'yes', detail: symbol.repeat(1001) } } })).toBe(false)
  })
  it('rejects a representative relationship containing only whitespace', () => {
    const p = payload(), rep = { givenNames: 'Otra', familyNames: 'Persona', relationship: ' ', representationReason: 'Motivo ficticio' }
    expect(validate({ ...p, identification: { ...p.identification, representative: rep }, acceptance: { ...p.acceptance, signerRole: 'representative', signer: { givenNames: rep.givenNames, familyNames: rep.familyNames } } })).toBe(false)
  })
})
describe('bounded strict JSON', () => {
  it('rejects duplicate keys including escaped equivalents', () => {
    expect(() => strictJson('{"a":1,"a":2}')).toThrow()
    expect(() => strictJson('{"a":1,"\\u0061":2}')).toThrow()
    expect(() => strictJson('{"nested":{"a":1,"a":2}}')).toThrow()
  })
  it('accepts strings containing JSON punctuation and rejects excessive nesting', () => {
    const p = { a: '\\ " : { ,', b: [{ a: 1 }, { a: 2 }] }
    expect(strictJson(JSON.stringify(p))).toEqual(p)
    expect(() => strictJson('['.repeat(34) + '0' + ']'.repeat(34))).toThrow()
    expect(() => strictJson('{"value":"\\u0000"}')).toThrow()
    expect(() => strictJson('{"value":"\\ud800"}')).toThrow()
    expect(strictJson('{"value":"\\ud83d\\ude00"}')).toEqual({ value: '😀' })
  })
})
