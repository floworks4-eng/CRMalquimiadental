'use client'

import { QRCodeSVG } from 'qrcode.react'

export function IntakeQr({ value }: { value: string }) {
  return <QRCodeSVG value={value} size={240} marginSize={4} level="M" title="Código QR para el formulario de prueba" />
}
