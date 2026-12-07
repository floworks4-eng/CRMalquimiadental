import { z } from 'zod'
import { WhatsappView } from '@/components/whatsapp/whatsapp-view'
import { getWhatsappBoard } from '@/server/queries/whatsapp'

export const metadata = { title: 'WhatsApp · Alquimia Dental' }

export default async function WhatsappPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const id = z.uuid().safeParse((await searchParams).c)
  return <WhatsappView data={await getWhatsappBoard(id.success ? id.data : undefined)} />
}
