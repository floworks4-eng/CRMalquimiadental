// Frases reales de pacientes contra las reglas fijas del asistente.
import { describe, expect, it } from 'vitest'
import { asksToBook, isClearYes, offeredSlot, otherPersonName, triage } from '../../src/server/bot/rules'

const hoy = '2026-12-29' // martes
const slot = (fecha: string, hora: string) => `${fecha}T${hora}:00-04:00`
const mie = (hora: string) => slot('2026-12-30', hora)

describe('urgencias', () => {
  it.each([
    'tengo la cara hinchada', 'amanecí con el cachete hinchado', 'se me hinchó la cara', 'mi encía sangra y no para',
    'me sacaron la muela ayer y sigue sangrando, no para', 'me caí y se me salió un diente', 'mi hijo se cayó y se rompió un diente',
    'me golpearon... me pegaron en la boca', 'no puedo respirar',
  ])('urgencia: %s', (t) => expect(triage(t)).toBe('emergency'))
  it.each([
    'me duele un poco la muela', 'se me cayó la tapadura', 'a mi niño se le cayó un diente de leche', 'quiero una limpieza',
    'me molesta un diente al comer', 'cuánto cuesta un diente nuevo', 'quiero blanquear los dientes de la cara frontal',
  ])('no es urgencia: %s', (t) => expect(triage(t)).not.toBe('emergency'))
})

describe('reclamos y pedido de persona', () => {
  it.each(['el doctor me hizo doler, quiero mi plata', 'estoy muy molesto con la atención', 'quiero mi dinero'])('reclamo: %s', (t) => expect(triage(t)).toBe('complaint'))
  it.each(['pásame con la doctora', 'me atiende una persona?', 'comuníqueme con recepción', 'quiero hablar con alguien'])('persona: %s', (t) => expect(triage(t)).toBe('human_request'))
  it.each(['quiero cita con la doctora Ivana', 'me molesta la muela', 'qué persona me va a atender?'])('nada: %s', (t) => expect(triage(t)).toBeNull())
})

describe('sí', () => {
  it.each([
    'ya', 'ya pues', 'dale nomás', 'claro que sí', 'me parece bien', 'bueno', 'va', 'de una', 'ya, gracias', 'esa hora me sirve',
    'Si está bien a esa hora', 'siiii', 'ok', 'listo entonces', '👍', 'Audio transcrito: sí, está bien',
  ])('sí: %s', (t) => expect(isClearYes(t)).toBe(true))
  it.each([
    'ya no', 'ya veré', 'ya tengo cita', 'bueno pero más tarde', 'ya, a qué hora', 'no', 'no, gracias', 'gracias', 'a las 11 mejor',
    'va a llover', 'claro, primero el precio', 'ya pagué', 'me parece caro', 'está bien?',
  ])('no es sí: %s', (t) => expect(isClearYes(t)).toBe(false))
})

describe('horas y fechas', () => {
  it.each([
    ['quiero el miércoles a las 10', mie('10:00')], ['mañana 4pm', mie('16:00')], ['el miércoles a las 4 de la tarde', mie('16:00')],
    ['miércoles 10 de la mañana', mie('10:00')], ['para el miércoles a las diez', mie('10:00')], ['mañana a medio día', mie('12:00')],
    ['quiero el miércoles a las 10 y media', mie('10:30')], ['pasado mañana a las 10', slot('2026-12-31', '10:00')], ['sí, a las 10', mie('10:00')],
  ])('pide esa hora: %s', (t, s) => expect(asksToBook(t, s, hoy)).toBe(true))
  it.each([
    ['quiero el miércoles a las 10 y cuarto', mie('10:00')], ['el miércoles a las 11 menos cuarto', mie('11:00')],
    ['quiero el miércoles de la otra semana a las 10', mie('10:00')], ['el miércoles de la semana que viene a las 10', mie('10:00')],
    ['pasado mañana a las 10', mie('10:00')], ['quiero el miércoles a las 7 de la mañana', mie('19:00')], ['el miércoles a las 10 o a las 11', mie('10:00')],
  ])('no agenda: %s', (t, s) => expect(asksToBook(t, s, hoy)).toBe(false))
})

describe('hora que ofreció el asistente', () => {
  const slots = [mie('10:00'), slot('2026-12-31', '10:00'), slot('2027-01-04', '10:00')]
  it.each([
    ['¿Le anoto el miércoles a las 10:00?', mie('10:00')], ['¿Le viene bien el miércoles a las 10:00?', mie('10:00')],
    ['¿Le reservo para el miércoles a las 10?', mie('10:00')], ['El miércoles tengo a las 10:00, ¿le parece?', mie('10:00')],
    ['¿Quiere que le anote el miércoles a las 10:00?', mie('10:00')], ['¿Le anoto pasado mañana a las 10:00?', slot('2026-12-31', '10:00')],
  ])('entiende: %s', (q, s) => expect(offeredSlot(q, slots, hoy)).toBe(s))
  it.each(['¿Atendemos a las 10:00 el miércoles, quiere saber más?', '¿Le anoto el miércoles a las 10:00 o a las 11:00?', '¿Le anoto el viernes a las 10:00?'])(
    'no adivina: %s', (q) => expect(offeredSlot(q, slots, hoy)).toBeNull())
})

describe('cita para otra persona', () => {
  it.each([
    [['para mi señora, se llama Rosa Mamani'], 'Rosa Mamani'], [['para mi mamá, su nombre es Rosa Mamani'], 'Rosa Mamani'],
    [['es para mi wawa'], ''], [['quiero cita para mi papá'], ''],
  ] as const)('%j', (t, nombre) => expect(otherPersonName([...t])).toBe(nombre))
  it('«ahora una para mí» vuelve a ser de quien escribe', () => expect(otherPersonName(['ahora una para mí', 'para mi hermano'])).toBeNull())
})
