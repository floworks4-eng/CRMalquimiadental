// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntakeQrButton } from './intake-qr-button'

vi.mock('@/components/intake/intake-preparation', () => ({ IntakePreparation: ({ appointmentId }: { appointmentId: string }) => <div>Formulario de {appointmentId}</div> }))

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(cleanup)

it('abre el QR y vincula el formulario solo a la cita seleccionada', () => {
  render(<IntakeQrButton available appointments={[{ id: 'cita-1', name: 'Paciente de prueba', time: '10:00' }]} />)
  fireEvent.click(screen.getByRole('button', { name: 'QR del formulario' }))
  fireEvent.change(screen.getByLabelText('Cita del paciente'), { target: { value: 'cita-1' } })
  expect(screen.getByText('Formulario de cita-1')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
  fireEvent.click(screen.getByRole('button', { name: 'QR del formulario' }))
  expect(screen.getByText('Formulario de cita-1')).toBeTruthy()
})

it('explica que el formulario no está disponible sin intentar prepararlo', () => {
  render(<IntakeQrButton available={false} appointments={[]} />)
  fireEvent.click(screen.getByRole('button', { name: 'QR del formulario' }))
  expect(screen.getByText('El formulario todavía no está disponible en este entorno.')).toBeTruthy()
  expect(screen.queryByLabelText('Cita del paciente')).toBeNull()
})
