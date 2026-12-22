'use server'

import { headers } from 'next/headers'
import { z } from 'zod'
import { requireCapability } from '../auth/guards'
import { createClient } from '../supabase/server'
import { createAdminClient } from '../supabase/admin'
import { fail, ok, type ActionResult } from '../errors'

type FixtureForm = { id: string; version: string }

/** Solo enumera definiciones ficticias del consultorio asociado a una cita visible. */
export async function listLocalIntakeForms(appointmentId: string): Promise<ActionResult<FixtureForm[]>> {
  try {
    const local = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    const site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '')
    const database = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    if (process.env.INTAKE_LOCAL_ENABLED !== '1' || !local(site) || !local(database) || (await headers()).get('host') !== site.host) return fail('FORBIDDEN', 'El formulario de prueba no está disponible.')
  } catch { return fail('FORBIDDEN', 'El formulario de prueba no está disponible.') }
  if (!z.uuid().safeParse(appointmentId).success) return fail('VALIDATION', 'Cita no válida.')
  const user = await requireCapability('encounters.write')
  const db = await createClient()
  const { data: appointment, error } = await db.from('appointments').select('clinic_id,dentist_id').eq('id', appointmentId).eq('clinic_id', user.member.clinicId).maybeSingle()
  if (error || !appointment || (user.member.role === 'dentist' && appointment.dentist_id !== user.userId)) return fail('FORBIDDEN', 'No se puede preparar esta cita.')
  const runtime = await db.rpc('clinical_legacy_journal_allowed')
  if (runtime.error || runtime.data !== false) return fail('FORBIDDEN', 'El circuito clínico protegido no está disponible.')
  const forms = await createAdminClient().from('patient_intake_form_versions').select('id,version')
    .eq('clinic_id', user.member.clinicId).eq('definition->>fixtureOnly', 'true').order('version')
  if (forms.error) return fail('INTERNAL', 'No se pudieron cargar los formularios de prueba.')
  return ok((forms.data ?? []) as FixtureForm[])
}
