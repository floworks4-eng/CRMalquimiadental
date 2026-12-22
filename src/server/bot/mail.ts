// Correo al doctor cuando el asistente abre un caso de urgencia, reclamo o consulta clinica. Sin proveedor configurado no envia nada.

export type DoctorAlert = { to: string; caseId: string; kind: string; priority: string; who: string; phone: string; summary: string }

const TITLE: Record<string, string> = { emergency: 'URGENCIA', complaint: 'RECLAMO', clinical: 'Consulta clínica' }

export function alertText(a: DoctorAlert) {
  return {
    subject: `[${TITLE[a.kind] ?? 'Caso'}] ${a.who} · WhatsApp`,
    text: [
      `Motivo: ${TITLE[a.kind] ?? a.kind}${a.priority === 'urgent' ? ' (urgente)' : ''}`,
      `Paciente: ${a.who}`,
      `Celular: ${a.phone}`,
      '',
      `Resumen: ${a.summary}`,
      '',
      'Responda desde WhatsApp o llame al paciente. El caso queda abierto en el CRM, sección Agente.',
    ].join('\n'),
  }
}

/** Envia con Resend (RESEND_API_KEY y BOT_MAIL_FROM). Devuelve false si no hay configuracion o el envio falla. */
export async function sendDoctorAlert(a: DoctorAlert, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const key = process.env.RESEND_API_KEY
  const from = process.env.BOT_MAIL_FROM
  if (!key || !from) {
    console.warn('bot: correo al doctor sin configurar (RESEND_API_KEY / BOT_MAIL_FROM)')
    return false
  }
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [a.to], ...alertText(a) }),
  })
  if (!res.ok) console.error('bot: el correo al doctor no se envió', res.status)
  return res.ok
}
