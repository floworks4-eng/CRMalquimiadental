import type { IntakeContract } from './schema'

// Test fixture only. Labels transcribe the source document; they are not approval
// to publish. Questions 25, 30 and 32 deliberately remain neutral placeholders.
const closed = [
  ['bruxism', '¿Ha sido diagnosticado antes con bruxismo? (Acto repetitivo de apretar y/o rechinar los dientes)'],
  ['drugAllergy', '¿Tiene alergia a algún medicamento? *Indique cual:'],
  ['medicationLast72h', '¿Ha tomado algún medicamento en las últimas 72 horas? *Indique cual:'],
  ['currentMedicalTreatment', '¿Actualmente está con algún tratamiento médico? *Indique cual:'],
  ['previousDentalAnesthesia', '¿Ha sido anestesiado anteriormente en consultorio odontológico? *Indique cual:'],
  ['anesthesiaReaction', '¿Tuvo alguna reacción desfavorable al ser anestesiado? *Indique cual:'],
  ['neurological', '¿Enfermedades neurológicas? *Indique cual:'],
  ['pulmonary', '¿Enfermedades pulmonares? *Indique cual:'],
  ['cardiac', '¿Enfermedades cardiacas? *Indique cual:'],
  ['liver', '¿Enfermedades en el hígado? *Indique cual:'],
  ['gastric', '¿Enfermedades gástricas? *Indique cual:'],
  ['pulmonaryVenerealUnconfirmed', 'Campo ficticio 25: texto pendiente de revisión'],
  ['renal', '¿Enfermedades renales? *Indique cual:'],
  ['joint', '¿Problemas con las articulaciones? *Indique cual:'],
  ['diabetes', '¿Diabetes? *Indique cual:'],
  ['highBloodPressure', '¿Hipertensión arterial? (Presión Arterial Alta) *Indique cual:'],
  ['lowPressureWordingUnconfirmed', 'Campo ficticio 30: texto pendiente de revisión'],
  ['anemia', '¿Anemia? *Indique cual:'],
  ['hivTest', 'Campo ficticio 32: pertinencia y texto pendientes de revisión'],
  ['hormonalContraception', '¿Usa algún método anticonceptivo hormonal? *Indique cual:'],
  ['possiblePregnancy', '¿Existe la posibilidad de que actualmente esté embarazada?'],
  ['smoking', '¿Fuma? Sí / No'],
] as const

export const fullFixture: IntakeContract = {
  formVersion: 'fixture-full-not-for-patients',
  acceptanceVersion: 'fixture-only',
  acceptanceText: 'PRUEBA FICTICIA SIN VALIDEZ CLÍNICA NI JURÍDICA',
  clinicalFields: {
    consultationReason: { type: 'text', maxLength: 2000, label: 'Motivo de consulta:' },
    lastDentalVisit: { type: 'text', maxLength: 1000, label: '¿Hace cuánto tiempo fue la última vez que visitó al odontólogo y cuál fue el motivo?' },
    ...Object.fromEntries(closed.map(([key, label]) => [key, {
      type: 'answer' as const, label,
      ...(key === 'hormonalContraception' || key === 'possiblePregnancy' ? { allowNotApplicable: true } : {}),
    }])),
    hivTestResult: { type: 'enum', label: 'Campo ficticio 32: resultado de prueba', choices: ['positive', 'negative', 'unknown'], choiceLabels: { positive: 'Positivo', negative: 'Negativo', unknown: 'No sé' }, when: { field: 'hivTest', values: ['yes'] } },
    gestationWeeks: { type: 'integer', label: '¿En qué semana de gestación se encuentra?', min: 0, max: 45, when: { field: 'possiblePregnancy', values: ['yes', 'unknown'] } },
    brushingFrequency: { type: 'text', label: '¿Cuántas veces al día se cepilla los dientes?', maxLength: 200 },
    dentalFloss: { type: 'text', label: '¿Usa hilo dental?', maxLength: 200 },
    mouthwash: { type: 'text', label: '¿Usa enjuague Bucal?', maxLength: 200 },
    cigaretteCount: { type: 'integer', label: '¿Cuántos cigarrillos al día o semana?', min: 0, max: 1000, when: { field: 'smoking', values: ['yes'] } },
    cigarettePeriod: { type: 'enum', label: 'Período para la cantidad de cigarrillos', choices: ['day', 'week'], choiceLabels: { day: 'Día', week: 'Semana' }, when: { field: 'smoking', values: ['yes'] } },
    citrusConsumption: { type: 'text', label: '¿Consume alimentos cítricos a diario o más de 3 veces por semana?', maxLength: 200 },
  },
}
