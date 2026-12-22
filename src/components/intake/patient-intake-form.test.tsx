// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PatientIntakeForm } from './patient-intake-form'

const credential = 'A'.repeat(43)
const definition = { formVersion: 'fixture', acceptanceVersion: 'fixture', acceptanceText: 'Texto ficticio sin validez jurídica.', clinicalFields: { fixtureQuestion: { type: 'answer', label: 'Pregunta ficticia' } } }
beforeEach(() => { window.history.replaceState({}, '', `/formulario-paciente#token=${credential}`) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('inicia vacío, no selecciona respuestas negativas y conserva el mismo envío tras perder la respuesta', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => definition })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: false, status: 422 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'accepted', receipt: 'invalid' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'accepted', receipt: '00000000-0000-4000-8000-000000000001' }) })
  vi.stubGlobal('fetch', fetchMock)
  render(<PatientIntakeForm />)
  await screen.findByText('Identificación')
  expect(window.location.hash).toBe('')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  fireEvent.change(screen.getByLabelText('Apellidos *'), { target: { value: 'Ficticio' } })
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'), { target: { value: '1990-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  expect((screen.getByRole('radio', { name: 'No' }) as HTMLInputElement).checked).toBe(false)
  fireEvent.click(screen.getByRole('radio', { name: 'No sé' }))
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Enviar formulario' }))
  await screen.findByText(/No se pudo confirmar el envío/)
  window.location.hash = `token=${'B'.repeat(43)}`
  await waitFor(() => expect(window.location.hash).toBe(''))
  expect(screen.getByText(/El nuevo código no se abrió/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  for (let attempt = 0; attempt < 3; attempt++) {
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar el mismo envío' }))
    if (attempt < 2) await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(attempt + 3))
    if (attempt < 2) await screen.findByRole('button', { name: 'Reintentar el mismo envío' })
  }
  await screen.findByText(/formulario de prueba fue recibido/)
  const first = fetchMock.mock.calls[1][1] as RequestInit, retry = fetchMock.mock.calls[2][1] as RequestInit
  expect(retry.body).toBe(first.body)
  expect((fetchMock.mock.calls[3][1] as RequestInit).body).toBe(first.body)
  expect((fetchMock.mock.calls[4][1] as RequestInit).body).toBe(first.body)
  expect((first.headers as Record<string, string>).Authorization).toBe(`Bearer ${credential}`)
  expect(JSON.parse(String(first.body)).clinicalAnswers.fixtureQuestion.value).toBe('unknown')
  expect(fetchMock.mock.calls.every(([path]) => !String(path).includes(credential))).toBe(true)
})

it('no solicita contexto si el fragmento no contiene una credencial válida', async () => {
  window.history.replaceState({}, '', '/formulario-paciente#token=invalido')
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock)
  render(<PatientIntakeForm />)
  await screen.findByText(/Este enlace no está disponible/)
  expect(screen.getByRole('alert').textContent).toContain('Vuelve a escanear el código')
  expect(screen.getByRole('alert').textContent).toContain('Si ya enviaste el formulario')
  expect(window.location.hash).toBe('')
  expect(fetchMock).not.toHaveBeenCalled()
})


it('acepta un nuevo escaneo solo si no hay formulario activo', async () => {
  window.history.replaceState({}, '', '/formulario-paciente')
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => definition })
  vi.stubGlobal('fetch', fetchMock)
  render(<PatientIntakeForm />)
  await screen.findByRole('alert')
  window.location.hash = `token=${credential}`
  await screen.findByText('Identificaci\u00f3n')
  expect(window.location.hash).toBe('')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  window.location.hash = `token=${'B'.repeat(43)}`
  await waitFor(() => expect(window.location.hash).toBe(''))
  expect((screen.getByLabelText('Nombres *') as HTMLInputElement).value).toBe('Paciente')
  expect(screen.getByText(/El nuevo código no se abrió/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('exige representante para menores sin inventar sus datos', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => definition }))
  render(<PatientIntakeForm />)
  await screen.findByText('Identificación')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  fireEvent.change(screen.getByLabelText('Apellidos *'), { target: { value: 'Ficticio' } })
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'), { target: { value: '2020-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('radio', { name: 'No sé' }))
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Enviar formulario' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Revisa'))
  expect(screen.getByText(/Las personas menores de edad necesitan uno/)).toBeTruthy()
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
})

it('regresa a la pregunta sin respuesta y conserva los demás datos', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => definition }))
  render(<PatientIntakeForm />); await screen.findByText('Identificación')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  fireEvent.change(screen.getByLabelText('Apellidos *'), { target: { value: 'Ficticio' } })
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'), { target: { value: '1990-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Enviar formulario' }))
  expect(screen.getByRole('group', { name: 'Pregunta ficticia' }).textContent).toContain('Revisa esta respuesta')
  fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
  expect((screen.getByLabelText('Nombres *') as HTMLInputElement).value).toBe('Paciente')
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
})

it('muestra junto al campo el rechazo definitivo del servidor', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => definition })
    .mockResolvedValueOnce({ ok: false, status: 422, json: async () => ({ fields: ['identification.birthDate'] }) })
  vi.stubGlobal('fetch', fetchMock); render(<PatientIntakeForm />)
  await screen.findByText('Identificación')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  fireEvent.change(screen.getByLabelText('Apellidos *'), { target: { value: 'Ficticio' } })
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'), { target: { value: '1990-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('radio', { name: 'No sé' }))
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Enviar formulario' }))
  await screen.findByText('Identificación')
  expect(screen.getByLabelText(/Fecha de nacimiento/).className).toContain('border-bad')
  expect((screen.getByLabelText('Nombres *') as HTMLInputElement).value).toBe('Paciente')
  expect(screen.queryByRole('button', { name: /Reintentar/ })).toBeNull()
})

it('conserva respuestas condicionales hasta eliminarlas explícitamente e invalida la aceptación al editar', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...definition, clinicalFields: {
    fixtureQuestion: { type: 'answer', label: 'Pregunta ficticia' },
    fixtureDetail: { type: 'text', label: 'Detalle ficticio', when: { field: 'fixtureQuestion', values: ['yes'] } },
  } }) }))
  render(<PatientIntakeForm />)
  await screen.findByText('Identificación')
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Sí' }))
  fireEvent.change(screen.getByRole('group', { name: 'Detalle ficticio' }).querySelector('input')!, { target: { value: 'Detalle de prueba' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
  fireEvent.click(screen.getByRole('radio', { name: 'No' }))
  expect(screen.getByText(/dejó de aplicar/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  expect((screen.getByRole('checkbox', { name: /Acepto el texto/ }) as HTMLInputElement).checked).toBe(false)
  fireEvent.click(screen.getByRole('checkbox', { name: /Acepto el texto/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Enviar formulario' }))
  expect(screen.getByRole('alert').textContent).toContain('elimínalas explícitamente')
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar respuesta de Detalle ficticio' }))
  expect(screen.queryByText(/dejó de aplicar/)).toBeNull()
})


it('permite corregir un rechazo de validacion del primer envio', async () => {
  const fetchMock=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>definition}).mockResolvedValueOnce({ok:false,status:422})
  vi.stubGlobal('fetch',fetchMock);render(<PatientIntakeForm />)
  await screen.findByText('Identificaci\u00f3n')
  fireEvent.change(screen.getByLabelText('Nombres *'),{target:{value:'Paciente'}})
  fireEvent.change(screen.getByLabelText('Apellidos *'),{target:{value:'Ficticio'}})
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'),{target:{value:'1990-01-01'}})
  fireEvent.click(screen.getByRole('button',{name:'Siguiente'}))
  fireEvent.click(screen.getByRole('radio',{name:'No s\u00e9'}))
  fireEvent.click(screen.getByRole('button',{name:'Siguiente'}))
  fireEvent.click(screen.getByRole('checkbox',{name:/Acepto el texto/}))
  fireEvent.click(screen.getByRole('button',{name:'Enviar formulario'}))
  await screen.findByText(/Revisa los campos indicados/)
  expect(screen.queryByRole('button',{name:/Reintentar/})).toBeNull()
  expect(screen.getByRole('button',{name:'Enviar formulario'})).toBeTruthy()
})


it('bloquea la aceptacion y la navegacion durante el envio en curso', async () => {
  let reply!: (value: unknown) => void
  const fetchMock=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>definition}).mockReturnValueOnce(new Promise(resolve=>{reply=resolve}))
  vi.stubGlobal('fetch',fetchMock);render(<PatientIntakeForm />)
  await screen.findByText('Identificaci\u00f3n')
  fireEvent.change(screen.getByLabelText('Nombres *'),{target:{value:'Paciente'}})
  fireEvent.change(screen.getByLabelText('Apellidos *'),{target:{value:'Ficticio'}})
  fireEvent.change(screen.getByLabelText('Fecha de nacimiento *'),{target:{value:'1990-01-01'}})
  fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));fireEvent.click(screen.getByRole('radio',{name:'No s\u00e9'}))
  fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));fireEvent.click(screen.getByRole('checkbox',{name:/Acepto el texto/}))
  fireEvent.click(screen.getByRole('button',{name:'Enviar formulario'}))
  expect(screen.getByRole('checkbox',{name:/Acepto el texto/}).matches(':disabled')).toBe(true)
  expect(screen.getByRole('button',{name:'Anterior'}).matches(':disabled')).toBe(true)
  reply({ok:false,status:422})
  await screen.findByText(/Revisa los campos indicados/)
  expect(screen.getByRole('checkbox',{name:/Acepto el texto/}).matches(':disabled')).toBe(false)
})

it('da nombre accesible a controles dinamicos de texto, numero y seleccion', async () => {
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({...definition,clinicalFields:{
    fixtureText:{type:'text',label:'Texto ficticio'},fixtureNumber:{type:'integer',label:'Numero ficticio'},
    fixtureEnum:{type:'enum',label:'Eleccion ficticia',choices:['A','B']},
  }})}))
  render(<PatientIntakeForm />);await screen.findByText('Identificaci\u00f3n')
  fireEvent.click(screen.getByRole('button',{name:'Siguiente'}))
  expect(screen.getByRole('textbox',{name:'Texto ficticio'})).toBeTruthy()
  expect(screen.getByRole('spinbutton',{name:'Numero ficticio'})).toBeTruthy()
  expect(screen.getByRole('combobox',{name:'Eleccion ficticia'})).toBeTruthy()
})

it('lleva el foco al comienzo del siguiente paso sin perder lo escrito', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => definition }))
  render(<PatientIntakeForm />)
  await screen.findByText('Identificación')
  fireEvent.change(screen.getByLabelText('Nombres *'), { target: { value: 'Paciente' } })
  fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }))
  expect(document.activeElement?.textContent).toContain('Paso 2 de 3')
  fireEvent.click(screen.getByRole('button', { name: 'Anterior' }))
  expect(document.activeElement?.textContent).toContain('Paso 1 de 3')
  expect((screen.getByLabelText('Nombres *') as HTMLInputElement).value).toBe('Paciente')
})
