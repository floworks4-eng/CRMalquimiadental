// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AnamnesisCard } from './anamnesis-card'
import type { AnamnesisView } from '@/server/queries/patients'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/server/actions/patients', () => ({ reviewAnamnesis: vi.fn() }))
vi.mock('@/server/actions/clinical', () => ({ saveAnamnesis: vi.fn() }))
afterEach(cleanup)

const base: AnamnesisView = { id: 'fixture', version: 1, allergies: [], allergyOther: null, conditions: [], medications: null,
  reason: null, emergencyContactName: null, emergencyContactPhone: null, pregnancy: null, anticoagulants: null,
  source: 'patient_intake', submittedAt: '2026-12-19T12:00:00Z', reviewedAt: null }

it.each([
  ['pending', /pendiente de revisión profesional/], ['recorded', /su vigencia se comprueba/],
  ['clarification', /Requiere aclaración profesional/], ['unavailable', /Estado de revisión no disponible/],
] as const)('muestra el estado %s sin convertir la declaración en anamnesis antigua', (status, message) => {
  render(<AnamnesisCard patientId="fixture" anamnesis={{ ...base, intakeReviewStatus: status }} />)
  expect(screen.getByText(message)).toBeTruthy()
  expect(screen.getByText(/campos antiguos vacíos no indican ausencia/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Marcar como revisada' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Actualizar' })).toBeNull()
})

it('mantiene explícitamente como no registrados los campos históricos vacíos', () => {
  render(<AnamnesisCard patientId="fixture" anamnesis={{ ...base, source: 'staff' }} />)
  expect(screen.getAllByText('No registrado')).toHaveLength(2)
})
