// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntakeReview } from './intake-review'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it('muestra la declaración y los datos vigentes sin declarar que se revisaron', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301'
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z',
    identity: { givenNames: 'Declarado ficticio' }, patient: { fullName: 'Vigente ficticio' }, answers: { fixture: { value: 'unknown' }, period: 'week' },
    definition: { fixture: { label: 'Pregunta de prueba' }, period: { label: 'Período de prueba', choiceLabels: { week: 'Semana' } } }, acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture',
    patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 1, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }) })
  vi.stubGlobal('fetch', fetchMock)
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  expect(await screen.findByText('Declarado ficticio')).toBeTruthy()
  expect(screen.getByText('Vigente ficticio')).toBeTruthy()
  expect(screen.getByText(/sin revisión profesional/)).toBeTruthy()
  expect(screen.getByText(/La lectura por sí sola no confirma/)).toBeTruthy()
  expect(screen.getByText('Respuesta: No sé')).toBeTruthy()
  expect(screen.getByText('Semana')).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: 'Pregunta de prueba' })).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledOnce()
})

it('exige decisiones y reconocimientos explícitos, y reintenta la revisión idéntica si se pierde la respuesta', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301', reviewId = '00000000-0000-4000-8000-000000000401'
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z',
    identity: { givenNames: 'Paciente', familyNames: 'Ficticio', birthDate: '1990-01-01' }, patient: { fullName: 'Ficha ficticia', birthDate: null },
    answers: { fixture: { value: 'unknown' } }, definition: { fixture: { label: 'Pregunta de prueba' } }, acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture',
    patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 1, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => context }).mockRejectedValueOnce(new Error('respuesta perdida'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ reviewId, submissionId, outcome: 'reviewed', reviewVersion: 1, patientRevision: 2 }) })
  vi.stubGlobal('fetch', fetchMock)
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  const name = await screen.findByRole('group', { name: 'Nombre completo' })
  const birth = screen.getByRole('group', { name: 'Fecha de nacimiento' })
  const save = screen.getByRole('button', { name: 'Guardar revisión' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(within(name).getByRole('radio', { name: 'Aplicar declarado' }))
  fireEvent.click(within(birth).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Pregunta de prueba' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Comprobé la identidad/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisé las respuestas/ }))
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar la misma revisión' }))
  await screen.findByText(/Revisión guardada/)
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
  expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[2][1].body)
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ decisions: { name: 'apply', birthDate: 'keep' }, acknowledgments: ['fixture'] })
})

it('no muestra respuestas si el servidor rechaza la lectura', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }))
  render(<IntakeReview appointmentId="appointment" submissionId="submission" />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByText('Respuestas declaradas')).toBeNull()
})

it('exige reconocer campos condicionales activos aun cuando no fueron respondidos', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301'
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z',
    identity: { givenNames: 'Paciente', familyNames: 'Ficticio' }, patient: {},
    answers: { source: { value: 'yes', detail: 'Detalle ficticio' }, inactiveSource: { value: 'no' } },
    definition: { source: { label: 'Pregunta de prueba' }, dependent: { label: 'Dato condicional', when: { field: 'source', values: ['yes'] } },
      inactiveSource: { label: 'Otra pregunta' }, inactive: { label: 'Condicional inactivo', when: { field: 'inactiveSource', values: ['yes'] } } },
    acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture', patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 1, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => context }))
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  fireEvent.click(within(await screen.findByRole('group', { name: 'Nombre completo' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Comprobé la identidad/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisé las respuestas/ }))
  const save = screen.getByRole('button', { name: 'Guardar revisión' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  expect(screen.queryByRole('checkbox', { name: 'Condicional inactivo' })).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Dato condicional' }))
  expect(save.disabled).toBe(false)
})

it('señala detalles negativos y pide aclarar el contexto de la anestesia', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301'
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z', identity: { givenNames: 'Paciente', familyNames: 'Ficticio' }, patient: {},
    answers: { drugAllergy: { value: 'no', detail: 'Detalle ficticio' }, previousDentalAnesthesia: { value: 'no' }, anesthesiaReaction: { value: 'yes', detail: 'Contexto ficticio' } },
    definition: { drugAllergy: { label: 'Alergia de prueba' }, previousDentalAnesthesia: { label: 'Anestesia de prueba' }, anesthesiaReaction: { label: 'Reacción de prueba' } },
    acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture', patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 1, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => context }))
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  await screen.findByText(/requieren aclaración de contexto/)
  expect(screen.getByText(/Detalle: Detalle ficticio/)).toBeTruthy()
  for (const label of ['Alergia de prueba','Anestesia de prueba','Reacción de prueba']) expect(screen.getByRole('checkbox', { name: label })).toBeTruthy()
})

it('muestra el antecedente anterior y exige reconocer cambios comparables', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301', field = { type: 'answer', label: 'Pregunta histórica ficticia' }
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z', identity: { givenNames: 'Paciente', familyNames: 'Ficticio' }, patient: {},
    answers: { fixture: { value: 'no' } }, definition: { fixture: field }, changes: ['fixture'],
    previous: { version: 1, source: 'patient_intake', submittedAt: '2026-12-18T12:00:00Z', formVersion: 'fixture', definition: { fixture: field }, answers: { fixture: { value: 'yes', detail: 'Anterior ficticio' } }, legacy: null },
    acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture', patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 2, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => context }))
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  await screen.findByText(/Hay respuestas distintas/)
  expect(screen.getByText(/Anterior ficticio/)).toBeTruthy()
  fireEvent.click(within(screen.getByRole('group', { name: 'Nombre completo' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Comprobé la identidad/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisé las respuestas/ }))
  const save = screen.getByRole('button', { name: 'Guardar revisión' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Pregunta histórica ficticia' }))
  expect(save.disabled).toBe(false)
})

it('avisa si falta documento y exige aclaración cuando la edad al envío supera 120 años', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301'
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z',
    identity: { givenNames: 'Paciente', familyNames: 'Ficticio', birthDate: '1905-01-01' }, patient: {}, answers: {}, definition: {},
    ageAtSubmissionYears: 121, ageReferenceDate: '2026-12-19', ageTimezone: 'America/La_Paz', identityDocumentMissing: true,
    acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture', patientRevision: 1, appointmentRevision: 0, anamnesisVersion: 1, reviewVersion: 0, reviewOutcome: null, reviewCurrent: false, requiresReconfirmation: false }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => context }))
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  expect(await screen.findByText(/No se declaró documento de identidad/)).toBeTruthy()
  expect(screen.getByText(/edad calculada al recibir la declaración es 121 años/)).toBeTruthy()
  fireEvent.click(within(screen.getByRole('group', { name: 'Nombre completo' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Fecha de nacimiento' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Comprobé la identidad/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisé las respuestas/ }))
  const save = screen.getByRole('button', { name: 'Guardar revisión' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Motivo de aclaración o intervención administrativa'), { target: { value: 'Aclaración ficticia' } })
  expect(save.disabled).toBe(false)
})

it('exige confirmar vigencia antes de reconfirmar una revisión tras reprogramar', async () => {
  const submissionId = '00000000-0000-4000-8000-000000000301'
  const context = { submissionId, formVersion: 'fixture', receivedAt: '2026-12-19T12:00:00Z',
    identity: { givenNames: 'Paciente', familyNames: 'Ficticio', birthDate: '1990-01-01' }, patient: {}, answers: {}, definition: {},
    acceptanceText: 'Texto ficticio', acceptanceVersion: 'fixture', patientRevision: 1, appointmentRevision: 1,
    anamnesisVersion: 1, reviewVersion: 1, reviewOutcome: 'reviewed', reviewCurrent: false, requiresReconfirmation: true }
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => context }).mockResolvedValueOnce({ ok: true, json: async () => ({ reviewId: '00000000-0000-4000-8000-000000000401', submissionId, outcome: 'reconfirmed', reviewVersion: 2, patientRevision: 1 }) })
  vi.stubGlobal('fetch', fetchMock)
  render(<IntakeReview appointmentId="appointment" submissionId={submissionId} />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha inicial recibida' }))
  fireEvent.click(within(await screen.findByRole('group', { name: 'Nombre completo' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Fecha de nacimiento' })).getByRole('radio', { name: 'Conservar vigente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Comprobé la identidad/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisé las respuestas/ }))
  const save = screen.getByRole('button', { name: 'Guardar reconfirmación' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: /Confirmé con el paciente/ }))
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  await screen.findByText(/Revisión guardada/)
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).outcome).toBe('reconfirmed')
})
