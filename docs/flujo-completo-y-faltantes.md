# Flujo completo de Alquimia Dental: qué falta

Flujo: **Meta Ads → WhatsApp → agente agenda → depósito → recordatorios → paciente llega → cobro → inventario**.

## Lo que ya funciona
- Meta Ads (campaña Black Friday terminada el 02/12).
- Agente de WhatsApp: responde, ve la agenda y agenda (probado).
- CRM: agenda, pacientes y panel Agente.

## Lo que falta (ordenado por importancia)

### 1. Depósito de Bs 10 para comprometer la cita (lo más importante)
Estados nuevos de la cita: **Reservada (pendiente de pago) → Confirmada (depósito recibido) → Asistió / No asistió**.
- El agente reserva el horario y pide el depósito por **QR**.
- Si no paga en **2 horas** (o antes si faltan menos de 24 h), el horario se libera solo y el agente avisa.
- El paciente manda la foto del comprobante. El agente la lee, pero **solo recepción confirma el pago** con un toque en el CRM. El agente nunca dice "pagado" por su cuenta.
- El depósito **se descuenta del tratamiento** (se llama «abono», no «multa»). Esto convence más y evita reclamos.
- Si no llega (no show), el depósito se queda y el agente le ofrece reprogramar.
- Decisión pendiente: Bs 10 es poco compromiso (cerca de 1,4 USD). Probar Bs 20 o 30 y comparar cuántos llegan.

### 2. Recordatorios y confirmación de asistencia
- **24 h antes:** «¿Confirma que viene? 1 Sí / 2 Cambiar».
- **2 h antes:** recordatorio con dirección y cómo llegar.
- Para escribir fuera de las 24 h hace falta una **plantilla aprobada por Meta** (`recordatorio_cita`, pendiente).
- Si responde «cambiar», el agente reprograma. Si no responde, recepción llama.
- El flujo de recordatorios ya existe en n8n, pero está apagado.

### 3. Seguimiento si el paciente no responde
- Pregunta por horarios y desaparece: mensaje a la **1 h**, a las **24 h** y a los **3 días** (el último con plantilla).
- Máximo 3 intentos. Si dice que no, se detiene.
- Ya existe el registro de interesados (`registrar_interes`), pero falta que escriba solo.

### 4. Medir si el anuncio trae pacientes de verdad (clave para Meta)
- Hoy solo se sabe cuántas conversaciones entran. No se sabe cuántas terminan en cita ni en paciente.
- Hay que guardar de qué anuncio vino cada conversación y marcar «agendó», «pagó depósito» y «asistió».
- Con eso se avisa a Meta (**API de Conversiones para mensajes**), y el algoritmo aprende a buscar gente que paga y llega, no solo gente que escribe.

### 5. Después de la cita
- Registrar asistencia y cobro del tratamiento (QR, efectivo, transferencia) con el abono descontado.
- Mensaje de gracias + pedir reseña en Google.
- Recontacto: control a los 6 meses, siguiente sesión de ortodoncia o tratamiento en curso.

### 6. Inventario y pagos
- Descontar insumos por tratamiento (guantes, resina, anestésico, etc.).
- Alertas de stock mínimo.
- Reporte de caja diaria.

### 7. Lo técnico para salir en vivo
- Publicar el flujo en n8n y cambiar el webhook de YCloud de `/webhook-test/` a `/webhook/`.
- Encender el agente para todos (hoy solo responde al celular de prueba).
- Subir a producción la corrección de «Confirme cita».
- Alertas si n8n o OpenAI fallan, y un tope de gasto de OpenAI.
- Cargar tratamientos, precios, descuentos y datos de la clínica (ver `preguntas-para-el-doctor.md`).
- Cambiar la contraseña de Dokploy.
- Probar audios e imágenes (todavía sin probar).

### 8. Cosas que quizá no estás viendo
- **Capacidad:** si los anuncios traen 50 conversaciones por semana, ¿alcanzan los horarios de los doctores?
- **Filtrar curiosos:** el agente debe preguntar zona y necesidad antes de ofrecer hora. Quien está lejos o solo quiere el precio más bajo no es el paciente ideal.
- **Horas fuera de horario:** quien escribe de noche debe recibir respuesta y una cita para el día siguiente.
- **Quién atiende lo que el agente deriva:** una persona con responsabilidad clara y horario de respuesta.
- **Datos personales:** aviso de privacidad en el primer contacto y cuidado con las fotos clínicas.
- **Políticas de Meta para salud:** no usar antes/después, no prometer resultados, no hablar de condiciones personales en el anuncio.

## Orden recomendado
1. Subir la corrección y cargar precios y datos de la clínica.
2. Depósito + recordatorios (puntos 1 y 2).
3. Seguimiento (punto 3).
4. Medición con Meta (punto 4), antes de gastar más en anuncios.
5. Cobros e inventario (puntos 5 y 6).
6. Activar para todos y relanzar anuncios.
