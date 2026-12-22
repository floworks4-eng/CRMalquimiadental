import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { PatientIntakeForm } from '@/components/intake/patient-intake-form'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Formulario de prueba · Alquimia Dental', robots: { index: false, follow: false } }

export default async function PatientIntakePage() {
  try {
    const site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '')
    const database = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    const host = (await headers()).get('host')
    const local = (hostname: string) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
    if (process.env.INTAKE_LOCAL_ENABLED !== '1' || !local(site.hostname) || !local(database.hostname) || host !== site.host) return notFound()
  } catch { return notFound() }
  return <PatientIntakeForm />
}
