# Asistente multiagente de WhatsApp — Alquimia Dental

Complementa [agente-whatsapp-alquimia.md](agente-whatsapp-alquimia.md) (diseño y reglas). El documento «Plan Bot
WhatsApp» recibido por WhatsApp **no se pudo leer** desde el entorno de desarrollo: contrastarlo contra la tabla de
situaciones antes de activar.

## Arquitectura

```
Paciente ─ WhatsApp ─ YCloud ──webhook firmado──▶ n8n ──token──▶ Plataforma /api/bot/* ──▶ Supabase (funciones bot_*)
                                                   │
                                                   ├─ Enrutador ─┬─ Agenda        (horarios, proponer, confirmar)
                                                   │             ├─ Ventas        (objeciones, interés, cierre)
                                                   │             ├─ Información   (saludos y datos oficiales)
                                                   │             └─ Urgencia / Reclamo / Persona → sin modelo
                                                   └─ YCloud (envío)                         CRM → Agente (equipo)
```

- **n8n orquesta; la plataforma decide.** La agenda es la del CRM (no hay un segundo calendario). n8n no tiene clave de
  la base de datos: solo `BOT_API_TOKEN`, y las funciones `bot_*` no leen historia clínica.
- **Memoria, interesados y avisos** se guardan en la plataforma y sobreviven a reinicios de n8n.
- **Ráfagas (Redis):** cada mensaje deja su id en Redis (`alq:burst:<conversación>`, caduca a los 300 s). Tras 7 s solo
  responde el mensaje que sigue siendo el último, con todo lo recibido junto. Si Redis falla, la plataforma agrupa por
  su cuenta (`bot_claim_turn`). El Redis corre en Dokploy (servicio `redis-alquimia`, red interna, sin puerto público).
- **Memoria de los agentes (Supabase lumenchat):** los tres agentes comparten una memoria de las últimas 12 interacciones
  en la tabla `alquimia.alquimia_chat_memory` del proyecto lumenchat (esquema fuera de la API pública, RLS activo;
  n8n entra con el usuario `alquimia_memory`, que solo accede a ese esquema; la tabla
  `n8n_chat_histories` de otros agentes no se toca). El estado del momento (citas, propuesta pendiente, tratamientos) llega
  aparte, en el mensaje de sistema. Función `alquimia_chat_memory_purge()` borra lo de más de 90 días; hay que ejecutarla
  a mano o programarla.
- Cada agente tiene solo sus herramientas. El identificador de la conversación lo fija el flujo, no el modelo.

## Situaciones cubiertas

| Situación | Qué pasa | Dónde se garantiza |
|---|---|---|
| Saludo, ubicación, horarios, servicios | Agente Información, solo con datos oficiales | Herramienta `catalog` |
| Precio | Solo si «Puede informar precios» está activo; un monto que no esté en el catálogo se bloquea | `reviewReply` |
| Interés, dudas, objeciones, miedo | Agente Ventas: responde, pregunta, propone un paso; registra etapa y puntaje | `lead` |
| Cliente caliente | Aviso a recepción y administración | `bot_lead` |
| Agendar, cambiar, cancelar | Consulta huecos reales → propone → el paciente confirma después → ejecuta | `bot_propose`, `bot_confirm` |
| «Sí, pero mejor a las 16:00» | No se ejecuta | `isClearYes` |
| Dos personas piden la misma hora | La segunda recibe «ocupado» y otras opciones | Restricción de la base |
| Cita para un hijo o familiar | Pasa a recepción | `bot_propose` |
| Más de dos citas futuras | Pasa a recepción | `bot_propose` |
| **Reclamo o queja** | **No se contesta.** Caso de prioridad alta y aviso al equipo; el asistente sigue disponible | Reglas + Enrutador |
| Urgencia | Mensaje fijo de acudir a emergencias, caso urgente y aviso | Reglas + Enrutador |
| Pide una persona; pagos, facturas, seguros, recetas, resultados | Aviso fijo, caso y aviso al equipo | Reglas, Enrutador, `handoff` |
| Audio | Se transcribe | n8n |
| Foto o radiografía | Descripción no diagnóstica | n8n |
| Sticker, video, documento, ubicación | El agente pide texto o deriva | `parseInbound` |
| Botones y listas | Se leen como texto | `parseInbound` |
| Varios mensajes seguidos | Una sola respuesta | `bot_claim_turn` |
| Reenvío del webhook | Se ignora | Índice único |
| Webhook falso | Rechazado: firma y antigüedad máxima de 5 minutos | `verifySignature` |
| Más de 40 mensajes por hora | Se ignoran | `bot_inbound` |
| «No me escriban más» | Sin recordatorios ni seguimientos | `bot_opt_out` |
| El modelo afirma una cita inexistente o nombra medicamentos | Respuesta bloqueada y caso | `reviewReply` |
| Falla el modelo o el envío | Aviso al paciente (si se puede) y caso técnico | ramas de error, `bot_jobs` |
| Recordatorio ~24 h antes | Plantilla de WhatsApp | flujo programado |
| Interesado que dejó de responder | Un solo seguimiento, de 9 a 19 h, dentro de 24 h | `bot_jobs` |
| Retención | Mensajes borrados a los 90 días | `bot_jobs` |

## Instalación

1. **Base de datos:** aplicar `supabase/migrations/20261204000000_whatsapp_bot.sql` (`supabase db push --linked`).
2. **Vercel:** variables `BOT_API_TOKEN` (32+ caracteres aleatorios) y `YCLOUD_WEBHOOK_SECRET`; desplegar esta rama.
3. **CRM:** cargar tratamientos (nombre, duración, precio). Sin ellos se agenda una «Consulta» de 30 minutos
   (migración `20261208000000_bot_sin_tratamiento.sql`). Completar CRM → Agente →
   «Información autorizada» y agregar su celular en «Celulares de prueba». Dejar el asistente apagado.
4. **n8n** (n8n.lumenlabs.lat): ambos flujos ya están importados y **sin publicar**. Falta pegar las contraseñas en las
   credenciales: «Alquimia Bot API» (`Bearer <BOT_API_TOKEN>`), «Redis Alquimia (Dokploy)» (contraseña del servicio en
   Dokploy) y «Supabase lumenchat (memoria Alquimia)» (contraseña del usuario `alquimia_memory`, con el
   certificado de Supabase en «CA Certificate»). Comprobar que «Header Auth account» envíe `X-API-Key` y
   publicar cuando la plataforma esté desplegada.
5. **YCloud:** webhook a la URL de producción del nodo «WhatsApp · Webhook», evento `whatsapp.inbound_message.received`.
   Desactivar el flujo anterior.
6. **Plantilla** `recordatorio_cita` (idioma `es`, categoría utilidad), para aprobar en Meta:
   `Hola {{1}} 👋 Le recordamos su cita en Alquimia Dental el {{2}}. Si necesita cambiarla, responda este mensaje.`

Los flujos se generan con `node scripts/build-n8n.mjs`.

## Pruebas antes de activar (con el celular de prueba)

Saludo · precio · audio · foto · «quiero una cita» hasta confirmar y verla en Agenda con origen WhatsApp ·
cambiar de hora después del resumen · cancelar · reclamo (no debe responder) · «quiero hablar con una persona» ·
urgencia · descuento cargado en CRM → Agente · apagar y encender el agente · «baja».

## Límites conocidos

- El CRM no muestra conversaciones ni pausa chats: CRM → Agente solo enciende o apaga el asistente y define lo que
  sabe (descuentos, información, precios). Si una persona contesta desde el teléfono, el asistente puede contestar también.
- El aviso al equipo es la campana del CRM; no se envía WhatsApp ni correo al personal.
- El triaje por palabras y el enrutador pueden equivocarse: revisar conversaciones las primeras semanas.
- La memoria vive en Supabase lumenchat, un proyecto distinto del CRM: contiene conversaciones con pacientes.
- Las respuestas del equipo no entran en la memoria de los agentes.
- Texto, audios e imágenes se procesan en OpenAI. Informar a los pacientes y revisar con asesoría legal.
