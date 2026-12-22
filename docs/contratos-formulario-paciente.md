# Estados y contratos del formulario de pacientes

Actualizado: 3 de diciembre de 2026. Especificación normativa con decisiones D01–D08, P01 y P07 aprobadas. La tarea 3 incorporó estructura y pruebas locales; la tarea 4 entregó preparación/recepción segura y espera autenticada. La tarea 5 fue autorizada y entrega [evolución dental y guardado conjunto SQL](tarea-5-evolucion-dental.md), con circuito desactivado hasta integrar las rutas antiguas. No se autorizan interfaces, tarea 6 ni publicación. P06 tiene límites iniciales aprobados de 64 KiB/cuerpo, 10 intentos/token/minuto y 60/IP/minuto configurables; desafío y protección final siguen pendientes.

Decisiones aprobadas por el usuario: QR de 30 minutos, solo el día local de la cita, con regeneración que invalida el anterior; recepción atómica e idempotente; revisión del odontólogo antes del inicio; guardado conjunto de notas y cambios dentales con historial; acuse recuperable durante 24 horas sin lectura de respuestas. Una sola sesión abierta por paciente, escritura exclusiva del responsable o intervención administrativa con autoría y motivo. No guardar borradores clínicos en servidor.

## 1. Alcance y reglas comunes

El flujo es paciente existente con cita → preparar QR → recibir ficha completa → revisar identidad y respuestas → iniciar sesión clínica. Preparar, abrir o enviar el formulario no crea pacientes, encuentros ni sesiones; tampoco cambia el estado del paciente ni el de la cita.

La relación clínica/paciente/cita/profesional la fija el servidor. El token público habilita exclusivamente una declaración para esa relación. No acredita identidad. Un conflicto de CI, teléfono o nombre nunca cambia la asociación ni une historias automáticamente.

Las fechas de eventos son del servidor en UTC; fechas de nacimiento son fechas civiles sin zona. Edad y día de atención se calculan en `America/La_Paz`. Dinero sigue en centavos BOB; no se recibe dinero ni información de cobros en este contrato.

Cada transición comprueba permisos y estado actuales dentro de la operación atómica. Lo que mostraba otra pestaña no constituye autorización. Las operaciones clínicas nuevas no pueden seguir entrando por el circuito antiguo para eludir estas reglas; su unificación corresponde a la tarea 6.

Toda transición no enumerada se rechaza por defecto. No se puede escribir directamente un estado desde el cliente para saltarse una acción y sus precondiciones. Los estados terminales y la hora efectiva se comprueban en servidor, incluidos los reintentos.

## 2. Estados independientes

### 2.1 Paciente

Se conservan `new`, `active`, `in_treatment`, `inactive` y el archivo independiente `archived_at` existentes.

| Origen | Acción | Destino | Condición |
|---|---|---|---|
| `new` | Preparar, enviar o revisar ficha | `new` | Sin cambio por formulario |
| `new` | Iniciar primera sesión | `active` | Misma transacción que encuentro/sesión y cita en atención |
| `active`, `in_treatment` | Iniciar otra sesión | Mismo estado | No reiniciar su ciclo de paciente |
| Cualquier estado | Vencer/revocar QR o cancelar cita previa a atención | Mismo estado | No equivale a baja ni atención |
| `inactive` o archivado | Preparar QR o iniciar atención | Rechazo | Admin debe resolver/reactivar por operación interna explícita |

No se convierte automáticamente `active` en `in_treatment` por enviar ficha, recomendar o cotizar. Su gestión general queda fuera del formulario; no se cambian las reglas existentes. No se permite volver a `new` para repetir una ficha. El estado nuevo no garantiza que no haya registros históricos; la revisión debe comprobarlos.

### 2.2 Solicitud QR

Estados persistentes: `pending`, `consumed`, `revoked`. Estado efectivo `expired` si está `pending` y `serverNow >= expiresAt`; no depende de que una tarea programada lo haya materializado.

| Origen efectivo | Acción | Resultado |
|---|---|---|
| Sin solicitud | Preparar | Nueva `pending`, sin sesión |
| `pending` | Abrir o recargar | Sigue `pending`; formulario vacío, sin datos previos |
| `pending` | Enviar válido antes del vencimiento | `consumed` y ficha recibida en una transacción |
| `pending` | Alcanzar vencimiento | `expired`; no admite nuevo envío |
| `pending` | Revocar o regenerar | Antigua `revoked`; regenerar crea otra `pending` con token diferente |
| `expired`, `revoked` | Volver a habilitar | Rechazo; crear una nueva solicitud |
| `consumed` | Reenviar misma operación y contenido | Recuperar recibo mínimo; no crear otra ficha |
| `consumed` | Otra operación o contenido | Rechazo genérico; no leer ni sobrescribir |
| `consumed` | Revocar retroactivamente | Rechazo; conservar declaración y resolver internamente |

Vigencia aprobada: 30 minutos desde creación, con regeneración que invalida el anterior; abrir, validar o reintentar no la extiende. Propuesta técnica: token de 32 bytes aleatorios criptográficos, codificado base64url; almacenar solo su hash en el registro de solicitud. No incluir PII ni identificadores internos en la URL. Solo una solicitud pendiente efectiva por cita y propósito. Preparar usa clave de idempotencia y versión esperada; dos preparaciones simultáneas no generan dos solicitudes. Si el token ya no está disponible en la pestaña que lo creó, se regenera explícitamente, sin recuperar el secreto desde su hash.

El token se entrega en la primera respuesta exitosa de preparación. Un reintento de preparación recupera ID/estado/expiración, sin prometer reconstruir la URL; si se perdió la respuesta inicial, el profesional regenera. No almacenar el token en claro para ofrecer repetición de URL. Un profesional distinto tampoco puede recuperar el token de otra pestaña.

Regenerar exige motivo y versión esperada; revoca la anterior y crea la nueva atómicamente. Nunca reutiliza token ni borradores. Una ficha recibida exige decidir si se revisa o se pide una nueva declaración: una solicitud de corrección lleva `supersedesSubmissionId` y motivo, empieza vacía y no borra la anterior. Su apertura no invalida por sí sola una ficha revisada; al recibirse una versión nueva se exige revisar la última antes del inicio.

### 2.3 Formulario y revisión

`pending` es un estado derivado del requisito de ficha inicial sin declaración utilizable, no una fila vacía con respuestas negativas. Cada envío crea una declaración inmutable con revisión separada `received`, `needs_clarification` o `reviewed`. `superseded` es una relación derivada cuando una declaración posterior válida la reemplaza; no elimina ni modifica las respuestas originales.

| Origen | Acción del profesional | Destino y condición |
|---|---|---|
| Pendiente | Recibir envío completo | `received`, sin confirmar identidad |
| `received` | Detectar discrepancias | `needs_clarification`, motivos registrados |
| `received`, `needs_clarification` | Revisar | `reviewed`, identidad comprobada y conflictos resueltos explícitamente |
| `reviewed` | Detectar un error posterior | `needs_clarification` mediante nuevo evento, conservar revisión previa |
| Cualquier versión | Recibir corrección nueva | Nueva `received`; preservar vínculo con anterior |

La revisión es un evento con autor, fecha, versión esperada, resultado y resoluciones; no convierte al odontólogo en autor de la declaración. Las aclaraciones profesionales se agregan con procedencia; si se cambia lo declarado por el paciente se solicita nueva declaración/aceptación. Si ya hubo sesión, una nueva ficha no modifica su referencia histórica.

### 2.4 Sesión y cita

Sesión: ausencia → `open` → `closed`. No hay sesión `waiting_for_form`. El encuentro conserva `in_progress`, `finished`, `voided`; la anulación no se representa como reapertura de sesión.

| Acción | Requisito | Efecto |
|---|---|---|
| Preparar QR | Cita `scheduled`, `confirmed` o `checked_in`, del día local; paciente vigente; profesional autorizado | Ningún encuentro/sesión ni cambio de cita |
| Recibir ficha | Solicitud y revisión de cita vigentes | Ningún inicio clínico |
| Iniciar primera sesión | Última ficha aplicable `reviewed`, identidad resuelta, cita elegible del día local | Un encuentro por cita y una sesión por encuentro; cita `in_progress`; `new` → `active` |
| Reintentar inicio | Misma cita y sesión abierta | Recuperar mismos IDs, incluso desde otra pestaña |
| Guardar observaciones | Sesión abierta, mismo paciente/cita/profesional, revisiones esperadas válidas | Guardar sin crear otra sesión |
| Finalizar | Guardados confirmados, ningún editor/guardado registrado pendiente o incierto, nota de evaluación o tratamiento realizado, revisiones vigentes | Sesión `closed`, encuentro `finished`, cita `completed`, con cierre idempotente |
| Iniciar sobre cita finalizada | Cita cerrada | Rechazo; otra atención requiere otra cita |
| Editar sesión cerrada | Cualquier autor | Rechazo; corrección mediante addenda |

El requisito de ficha se aplica al nuevo circuito de primera atención; no bloquea retrospectivamente expedientes antiguos por falta de un formulario que no existía. En un paciente marcado `new` con historial se exige conciliación interna antes de usar este circuito. Las sesiones manuales históricas se conservan, pero no se crean atenciones sin cita en este alcance.

Una sola sesión abierta de atención por paciente en este circuito; iniciar una segunda cita mientras otra sigue abierta se rechaza mostrando el conflicto solo al personal autorizado. No se deduplica por fecha: puede haber varias sesiones cerradas el mismo día. Se deben detectar sesiones manuales abiertas y resolverlas expresamente antes del inicio; no cerrarlas automáticamente.

Cerrar no exige cotización, cita futura ni pago completo. Conservar `finish_care`: cobro/consumo y faltantes de stock según reglas actuales; no regresar al bloqueo del cierre antiguo por faltantes. Una evaluación solo en `clinical_assessments` no sustituye una nota vinculada a sesión: el cierre debe exigir el vínculo explícito.

## 3. Cancelación y reprogramación

Una revisión de cita se incrementa al cambiar fecha/hora, gabinete, profesional, paciente o elegibilidad para esta captura. Confirmar o registrar llegada no invalida el QR si conserva los demás datos y sigue siendo elegible. No usar indiscriminadamente `updated_at` como revisión semántica del QR.

| Evento | Solicitud pendiente | Declaración recibida | Sesión |
|---|---|---|---|
| Cancelar o marcar no asistió antes de iniciar | Revocar | Conservar; no autoriza atención cancelada | No crear |
| Reprogramar fecha/hora o cambiar gabinete/profesional | Revocar; nueva preparación en cita elegible | Conservar con contexto original; exigir reconfirmación profesional antes de iniciar | Prohibido alterar cita en atención |
| Cambiar paciente de cita | Revocar | Nunca trasladar declaración; permanece en paciente original | Rechazo si existe encuentro; gestionar internamente |
| Reactivar cita cancelada | No revivir token | Revisar aplicabilidad de ficha previa | Nuevo QR si hace falta |
| Intentar cancelar cita en atención | Sin efecto automático | Conservar | Rechazar cancelación administrativa; finalizar o anular con motivo mediante circuito clínico |

Para reutilizar ficha recibida/revisada tras reprogramación se registra reconfirmación con revisión actual de cita, identidad y confirmación de antecedentes vigentes. Si cambió su salud o la persona declara errores, pedir nueva versión. Un nuevo profesional debe revisar él mismo; no hereda autorización por un QR emitido para otro. No se fija una caducidad clínica universal de antecedentes: la vigencia se reconfirma, a diferencia del vencimiento técnico del QR.

En carreras entre envío y cancelación/regeneración/reprogramación, todas las operaciones bloquean y validan la misma cita y solicitud. Si el envío confirma primero, se conserva la ficha aunque después se cancele. Si el cambio confirma primero, el envío falla completo; no quedan ficha parcial ni consumo. El inicio clínico revalida siempre la cita actual.

## 4. Permisos

Se exige membresía activa en la clínica en cada operación. El permiso clínico de paciente permite lectura según reglas actuales; no concede por sí solo escritura en la atención de otro profesional.

| Operación | Administrador | Odontólogo de la cita | Otro odontólogo con acceso clínico | Recepción/caja | Visitante con token |
|---|---|---|---|---|---|
| Preparar, regenerar, revocar | Sí | Sí | No | No | No |
| Ver estado de recepción sin respuestas | Sí | Sí | No en la nueva operación de espera | Solo indicador administrativo de pendiente/recibida | No |
| Leer respuestas/revisión | Sí | Sí | Según `can_read_clinical` | No | Nunca |
| Revisar, resolver identidad, iniciar, guardar, cerrar | Sí, con autor real y motivo si sustituye responsable | Sí | No | No | No |
| Enviar declaración | No suplantar paciente | No suplantar paciente | No | No | Solo solicitud vigente |
| Gestionar agenda | Según permisos actuales | Según permisos actuales | Según permisos actuales | Según permisos actuales | Nunca |

Regla aprobada D01: sin edición clínica colaborativa entre profesionales distintos en esta primera entrega. La sustitución exige reasignación explícita previa a la atención o intervención administrativa auditada con autoría real y motivo; no reasigna historias. No ampliar permisos de recepción por necesidad de mostrar un indicador. La tarea 6 deberá cerrar las diferencias de permisos de los caminos de escritura existentes.

## 5. Contrato del formulario

Versión lógica `initial-medical-v1`, todavía no publicable. Los identificadores de campo son estables; cualquier cambio de pregunta, obligatoriedad, opción o declaración exige nueva versión. Guardar la definición exacta publicada, incluidas etiquetas y condiciones. No reinterpretar datos antiguos con una definición posterior.

Texto: Unicode, trim para valor normalizado, sin interpretación HTML; conservar también el valor declarado aceptado. No imponer solo letras ASCII ni separar nombres por espacios. Las longitudes son caracteres Unicode; el límite global se mide en bytes UTF-8. Claves desconocidas, tipos incorrectos y JSON ambiguo con claves duplicadas se rechazan. Los campos opcionales ausentes se conservan ausentes en la evidencia original y se interpretan como sin respuesta (`null`) en las proyecciones, sin inferir respuestas. El reintento conserva el JSON lógico original: clave ausente y clave con null son contenidos distintos para el hash.

### 5.1 Identificación

| Campo lógico | Tipo y límite | Obligatoriedad aprobada y regla |
|---|---|---|
| `givenNames`, `familyNames` | Texto, cada uno 1–80; combinación ≤120 | Obligatorios; varios nombres y uno o varios apellidos; sin exigir dos apellidos |
| `identityDocument` | Texto 1–40 o null | Opcional, ausencia señalada para revisión; sin convertir a número ni exigir unicidad pública |
| `email` | Email ≤254 o null | Opcional; normalización para contacto, conservar declarado |
| `sex` | `F`, `M`, `X` o null | Opcional; pendiente etiqueta final; no deducir embarazo ni anatomía |
| `birthDate` | `YYYY-MM-DD` | Obligatoria, fecha real, no futura; mayor de 120 años pide aclaración interna, sin alterar fecha |
| `residence`, `address` | Texto ≤80 / ≤200 o null | Opcionales; conservar diferencia residencia/dirección |
| `mobilePhone` | Texto ≤32 o null | Normalizar a E.164 si válido; Bolivia por defecto, aceptar prefijo internacional válido |
| `landlinePhone` | Texto ≤32 o null | Validación de fijo separada; no aplicar regla de celular boliviano |
| `maritalStatus`, `occupation` | Texto ≤80 / ≤120 o null | Opcionales, sin inferencia |
| `representative` | Objeto o null | Obligatorio para edad <18 al enviar; también admitido para adulto representado |

`representative` contiene `givenNames`, `familyNames` con los mismos límites, `relationship` (texto 1–80), `identityDocument` (texto ≤40 o null), `phone` (≤32 o null) y `representationReason` (≤500 o null, obligatorio si representa a adulto). La declaración identifica si responde paciente o representante y quién acepta. La representación y sus evidencias jurídicas se validan antes de publicar; no se presume por compartir teléfono.

Edad derivada: `ageAtSubmissionYears`, `ageReferenceDate`, `ageTimezone=America/La_Paz` y nacimiento declarado. Se calculan en servidor al confirmar. No aceptar edad enviada por el cliente como autoridad. Un cumpleaños durante el llenado obliga a revalidar representación/aceptación antes de guardar.

No exigir teléfono exclusivo: familiares pueden compartirlo. Si choca con el índice único actual de `patients.phone_e164`, conservar la declaración y abrir conflicto interno; no modificar índice ni fusionar pacientes en este contrato.

### 5.2 Antecedentes y hábitos

Las etiquetas exactas de A.3–A.4 y B.1–B.2 de [la transcripción](campos-formulario-paciente.md) son la referencia de versión, salvo las ambigüedades expresas de la sección 12. No se corrigen silenciosamente.

Tipo `Answer`: `{ value: 'yes' | 'no' | 'unknown' | 'not_applicable' | null, detail: string | null }`. `null` significa sin responder, `unknown` desconocido y `not_applicable` no corresponde; ninguna equivale a `no`. Solo se admite `not_applicable` en campos ginecológicos y derivados condicionales. Detalle ≤1000 caracteres. Si hay respuesta afirmativa, se permite detalle ausente y se genera alerta de aclaración, sin inventar descripción. No bloquear una declaración porque el paciente no recuerda un medicamento.

| Campos | Correspondencia y tipo |
|---|---|
| `consultationReason`, `lastDentalVisit` | A.12–13; texto ≤2000 / ≤1000 o null |
| `bruxism`, `drugAllergy`, `medicationLast72h`, `currentMedicalTreatment`, `previousDentalAnesthesia`, `anesthesiaReaction` | A.14–19; `Answer` |
| `neurological`, `pulmonary`, `cardiac`, `liver`, `gastric`, `pulmonaryVenerealUnconfirmed`, `renal`, `joint`, `diabetes`, `highBloodPressure`, `lowPressureWordingUnconfirmed`, `anemia` | A.20–31 en ese orden; `Answer` |
| `hivTest` | A.32; `Answer`; no pedir ni inferir diagnóstico |
| `hivTestResult` | `positive`, `negative`, `unknown` o null; solo si prueba `yes`; pendiente validación de pertinencia |
| `hormonalContraception`, `possiblePregnancy` | B.33–34; `Answer`; no ocultar únicamente por sexo declarado |
| `gestationWeeks` | B.35; entero 0–45 o null, solo si posibilidad `yes`/`unknown`; alerta si no conoce semana |
| `brushingFrequency`, `dentalFloss`, `mouthwash`, `citrusConsumption` | B.36–38 y 41; texto ≤200 o null, conserva formato de respuesta breve del papel |
| `smoking` | B.39; `Answer` |
| `cigaretteCount`, `cigarettePeriod` | B.40; entero 0–1000 o null y `day`/`week` o null; ambos o ninguno; si fuma `yes`, cantidad >0 |

Regla aprobada D04: toda pregunta cerrada aplicable exige una elección explícita `yes`, `no`, `unknown` o `not_applicable` únicamente donde proceda. No seleccionar por defecto ni aceptar ausencia/null como respuesta de una declaración nueva completa. `null` se conserva para datos históricos, campos no incluidos en una versión y borradores en memoria; nunca significa `no`. Los textos libres son opcionales y una respuesta afirmativa no obliga a inventar un detalle desconocido. La revisión debe recorrer desconocidos, campos condicionales y afirmativas sin detalle, registrando aclaración o reconocimiento de que sigue desconocido. Revisión completa no significa antecedentes normales. Las preguntas sensibles y sus opciones definitivas requieren confirmación del Doc antes de publicación.

Validaciones de coherencia bloqueantes: resultado VIH cuando prueba no es `yes`, cantidad de cigarrillos con tabaco distinto de `yes`, semanas cuando embarazo no es `yes`/`unknown`, y respuesta a un campo no permitido por esa versión. Mostrar error junto al campo y conservar valores en memoria; nunca borrar silenciosamente el contenido ocultado al cambiar una opción. La persona debe resolver o limpiar explícitamente el dependiente antes de enviar. Un detalle no vacío junto a `no` o `not_applicable` se conserva y marca para revisión humana: puede ser una aclaración válida. No analizar automáticamente si un texto libre expresa una afirmación o negación ni obligar a cambiar una negación a `unknown` para poder aclararla.

No rechazar clínicamente combinaciones plausibles como anestesia previa `no` y reacción `yes` sin preguntar contexto: conservar y marcar para aclaración. Diferencias con antecedentes de otras visitas son alertas clínicas, no errores de JSON. No sustituir una alergia anterior por “sin alergias” al recibir un `no`; la resolución profesional queda versionada.

### 5.3 Aceptación

`acceptance` requiere `accepted=true`, `acceptanceVersion`, `signerRole=patient|representative`, identificación del firmante y `mechanism=explicit_button_v1`. La versión referencia texto exacto e inmutable entregado al navegador; el servidor vuelve a comprobarlo y guarda copia/hash, fecha del servidor, versión del formulario y referencia al contenido aceptado. Ningún checkbox viene marcado por defecto. El envío ocurre después de la revisión final del propio declarante.

Cambiar cualquier respuesta después de aceptar invalida la aceptación local y exige repetirla. No aceptar un texto inventado por el cliente ni una versión retirada. No se capturan firma dibujada, biometría ni copia de CI en v1. Esta evidencia registra un acto de aceptación; no se etiqueta como firma digital certificada ni consentimiento quirúrgico.

## 6. Mapa lógico de datos

Los nombres nuevos son conceptuales; la tarea 3 elegirá esquema físico y migraciones compatibles.

| Entidad | Datos y relaciones | Fuente y autoridad |
|---|---|---|
| `patients` existente | Identidad/contacto vigente, estado, clínica, revisión de edición | Personal autorizado; proyección controlada de identificación declarada |
| `appointments` existente | Paciente, profesional, horario, gabinete, estado; revisión semántica de captura | Agenda interna, nunca visitante |
| Definición de formulario | Versión, campos, textos, reglas y aceptación exactos | Configuración versionada aprobada |
| Solicitud nueva | ID, clínica/paciente/cita, profesional emisor, propósito, revisión de cita, hash de token, estado, expiración, autores, motivo, reemplazo, versión base de paciente/anamnesis | Servidor al preparar |
| Declaración nueva | ID, solicitud única, versión de formulario, respuestas originales y normalizadas, nacimiento/edad, firmante, recepción, hash de contenido, versión anterior opcional | Paciente/representante identificado como declarante; sin `submitted_by` falso de odontólogo |
| Aceptación nueva | Declaración, texto/versiones/hash, mecanismo, firmante, fecha | Servidor conserva evidencia del acto del declarante |
| Revisión y resoluciones nuevas | Declaración, profesional, fecha, estado/evento, revisión, conflictos, comprobación identidad, campos conciliados | Profesional, sin editar declaración |
| `anamnesis_versions` existente | Versión vinculada a declaración y procedencia; revisión profesional separada | Fuente clínica versionada, reutilizada |
| `encounters`, `clinical_sessions` existentes | Cita única → encuentro único → sesión; referencia a declaración/revisión usada al iniciar | Inicio clínico explícito |
| `clinical_messages`, `clinical_assessments` | Notas inmutables y revisiones profesionales; vinculación explícita a sesión cuando corresponde | Profesional autor |
| `patient_tooth_states`, `tooth_findings` | Circuito anterior conservado, observado para detectar conflictos con guardados nuevos | Su retirada/unificación corresponde a tarea 6 |
| `clinical_tooth_heads`, `clinical_tooth_events`, `clinical_observation_saves` | Proyección vigente, eventos inmutables por sesión y recibo del lote nota+dental; revisiones esperadas | Operaciones SQL de tarea 5, desactivadas hasta integración |
| Recibo de envío nuevo | Solicitud, clave idempotente, hash de contenido, resultado mínimo y fecha | Servidor; nunca devolver respuestas |
| Control de edición y guardado aprobado D08 | Sesión, editor opaco por pestaña, actor, generación, revisión base, operación de guardado, estado y resolución | Servidor; bloquea cierre mientras exista edición/guardado no resuelto; sin contenido clínico en este control |
| `audit_log` existente | Actor, operación, referencias y motivo sin contenido clínico/token | Auditoría técnica; no única historia clínica |

La declaración conserva la evidencia original; `anamnesis_versions` es la fuente de antecedentes versionados para uso clínico. No mantener dos resúmenes editables independientes. La relación declaración/anamnesis es única por envío. El mapeo debe ampliarse para respuestas con estado: los arrays vacíos existentes no representan por sí solos “sin alergias”. La vista actual que selecciona la última versión debe mostrar procedencia y revisión, sin tratar `received` como revisado.

Recepción atómica: validar solicitud/cita → fijar instante de recepción → insertar declaración/aceptación/recibo → crear versión de anamnesis con procedencia declarada y vínculo único → consumir solicitud. Si falla cualquiera, rollback completo. Asignar número de anamnesis bajo exclusión por paciente; el trigger actual `max(version)+1` no basta para concurrencia.

La ficha inicial se recibe completa aunque haya diferencias con identidad vigente. La actualización de `patients` es una proyección interna al revisar: llenar/confirmar campos aprobados, comparar revisión base y actual, resolver cada diferencia y actualizar con control de versión. Esto evita que un token cambie nombre/CI/contacto sin verificación. La espera pasa a “recibido, requiere revisión”, no a “identidad confirmada”.

## 7. Contratos de operaciones

Son operaciones lógicas, sin fijar rutas HTTP ni implementar RPC. DTOs privados solo para el rol permitido, sin reutilizarlos como respuestas públicas.

Sobre lógico de envío: `{ submissionKey, formVersion, identification, clinicalAnswers, acceptance }`; token viaja como credencial de la solicitud, separado del contenido que se firma mediante hash. `identification` contiene exactamente los campos de 5.1, `clinicalAnswers` los de 5.2. `acceptance.signer` incluye nombres, apellidos y documento opcional concordantes con el paciente o representante; `signerRole` pertenece al objeto `acceptance`. Cada `Answer` admite únicamente `value` y `detail`. Las omisiones se conservan en el original; la comparación idempotente se hace sobre JSONB, no sobre valores completados después. El servidor valida los límites y las condiciones aunque el navegador ya los haya validado.

Revisiones esperadas son valores opacos del servidor, no horas elegidas por el cliente. Cada edición relevante incrementa su revisión, incluso si ocurre en el mismo instante que otra. Las claves idempotentes se aíslan por clínica, operación y recurso, y por actor autenticado en acciones privadas; no se comparte el espacio de claves de caja con formularios. Los recibos privados no conceden permisos: comprobar autorización antes de recuperarlos.

| Operación | Entrada | Salida y garantías |
|---|---|---|
| Preparar | `appointmentId`, `expectedAppointmentRevision`, `idempotencyKey` | Privado: solicitud, URL/token solo al emisor, expiración, revisión; ninguna sesión |
| Regenerar/revocar | `requestId`, `expectedRequestRevision`, `expectedAppointmentRevision`, `reason`, clave | Nueva solicitud o revocación, atómica y autorizada |
| Abrir formulario | Token | Público: definición vacía/versiones y mecanismo de aceptación; sin PII, IDs internos ni estado histórico |
| Enviar | Token, `submissionKey` UUID aleatorio, `formVersion`, respuestas, aceptación | Público: `accepted` y recibo opaco; no nombres, conflictos de identidad ni respuestas |
| Consultar espera | `requestId` o cita desde sesión autenticada | Privado: estado efectivo, fecha del servidor, expiración, referencia recibida y revisión; autorizar en cada consulta |
| Leer ficha | ID de declaración bajo acceso clínico | Respuestas, procedencia, revisión y alertas; nunca accesible por token |
| Revisar | Declaración, revisión esperada de ficha/paciente/anamnesis/cita, comprobación de identidad y resoluciones | Revisión nueva y proyección conciliada; todo o nada |
| Iniciar | Cita, revisión esperada de cita/ficha, clave idempotente | IDs de encuentro/sesión y revisión usada; creación o recuperación única |
| Guardar observaciones | Sesión/encuentro, clave, nota revisada, cambios dentales y revisiones esperadas | Recibo y revisiones nuevas, misma sesión |
| Registrar edición clínica, aprobado D08 | Sesión, editor por pestaña, revisión esperada, clave | Guard de edición confirmado antes de habilitar cambios; no crea nota ni sesión |
| Resolver edición/guardado, aprobado D08 | Guard, generación, recibo o decisión explícita de abandono, revisión esperada | Resolución confirmada; cercar operaciones tardías antes de liberar bloqueo |
| Finalizar | Sesión/encuentro, clave, revisión esperada de sesión | Rechazar `SAVE_PENDING`/`EDITOR_UNRESOLVED` si queda trabajo registrado; cierre idempotente solo cuando todo está resuelto |

La lectura pública del formulario solo entrega contenido estático de la versión autorizada; no da acceso SELECT a tablas clínicas. Enlace consumido no abre formulario ni respuestas. Un token inválido, vencido, revocado o consumido con otra operación obtiene el mismo mensaje de enlace no disponible. Errores de validación de una solicitud vigente indican campos, sin información interna. Conflictos clínicos/identidad solo se ven con autenticación.

Límites iniciales aprobados para tarea 4: cuerpo JSON máximo 64 KiB antes de parsear, sin archivos; 10 intentos de envío por minuto por hash de token y 60 por IP, configurables, con espera/reintento y sin invalidar token por rate limit. Los contadores compartidos residen en PostgreSQL, se confirman independientemente del envío y se separan del sondeo autenticado. Prever NAT de clínica, límites del hosting y prueba de carga antes de publicar. Origen estricto, sin CORS abierto; el proveedor de desafío antiautomatización y la protección final siguen pendientes. En desarrollo se admite exclusivamente loopback, sin confiar en cabeceras de IP del visitante. No registrar IP como evidencia jurídica por defecto.

`submissionKey` y hash canónico del contenido aceptado se fijan para un intento lógico. El hash incluye versión, respuestas y aceptación; no incluye token ni reloj del cliente. Tras fallo de validación se permite corregir y usar nueva clave. Tras resultado incierto se conserva la misma clave y contenido para reintentar. Una clave ya confirmada con contenido distinto se rechaza. El recibo no contiene datos médicos.

El reintento exacto de un envío ya confirmado puede recuperar `accepted` incluso después de vencimiento o cancelación: solo reconoce el hecho pasado. Retener este recibo público durante 24 horas desde el guardado; después devolver enlace no disponible y resolver con el profesional. El token por sí solo nunca recupera recibo ni datos: requiere también clave y contenido coincidentes. Aplican los mismos límites de frecuencia.

Errores públicos lógicos: `FORM_UNAVAILABLE` (indisponibilidad indistinguible), `VALIDATION_FAILED` (mapa de rutas de campos, sin eco de respuestas), `RATE_LIMITED` (reintento permitido), `TEMPORARY_FAILURE` (resultado incierto, conservar clave/contenido). Internos autenticados: `FORBIDDEN`, `REVISION_CONFLICT`, `IDENTITY_REVIEW_REQUIRED`, `SESSION_NOT_OPEN`, `SAVE_PENDING`, `EDITOR_UNRESOLVED` e `INVALID_TRANSITION`. Nunca propagar SQL, stack, nombres de otras personas ni diferencias de existencia de CI/teléfono al visitante. El recibo y el estado `accepted` significan guardado completo, no revisión profesional ni permiso para comenzar atención.

## 8. Desconexión y concurrencia

Estados de red locales, independientes de negocio: `connecting`, `waiting`, `reconnecting`, `received`, `unavailable`. Mostrar “esperando” solo tras consulta autenticada exitosa; sin confirmación reciente mostrar “reconectando”. Propuesta: consulta cada 5 segundos, obsoleta tras 15 segundos sin éxito; reducir frecuencia si la pestaña está oculta. Realtime opcional no sustituye la lectura autorizada del estado confirmado.

El formulario mantiene borrador exclusivamente en memoria. No usar localStorage, sessionStorage, IndexedDB, service worker ni caché para contenido clínico; respuestas sensibles con `no-store`, sin analítica de campos ni registro del token en logs. Mientras la página siga viva, una falla conserva respuestas y permite reintento. Recarga/atrás puede perder el borrador: avisar antes de salir y no prometer recuperación. Reabrir comienza vacío si la solicitud sigue pendiente; si ya se consumió, no muestra datos previos. Probar también restauración del navegador en dispositivos compartidos.

### 8.1 Retomar el formulario

| Situación al recuperar conexión | Conducta y garantía |
|---|---|
| Página viva, sin envío previo, QR vigente | Conservar respuestas en memoria y continuar con la misma solicitud |
| Envío pendiente o respuesta perdida | Inmovilizar contenido aceptado y `submissionKey`; reintentar exactamente ambos. No crear nueva solicitud ni nueva clave mientras el resultado sea incierto |
| El servidor guardó y la respuesta se perdió | Recuperar solo recibo mínimo del mismo envío; nunca insertar segunda declaración |
| El servidor no guardó y QR venció/fue revocado | Rechazo; el profesional prepara otro QR vacío. La desconexión no extiende 30 minutos ni autoriza migrar un borrador a otro token |
| Recarga/cierre de navegador o dispositivo perdido | Sin recuperación pública de respuestas ni borrador persistente. Consultar al profesional: él comprueba si se recibió; si no, reabrir vacío cuando proceda |
| Espera del profesional desconectada | Reautenticar y consultar misma cita/solicitud; recuperar estado confirmado sin regenerar automáticamente |

Si el paciente perdió memoria de clave/contenido tras recarga, no se ofrece consulta pública de recibos por token. El profesional resuelve la incertidumbre desde su cuenta antes de pedir otro envío. El paciente puede continuar solo si la solicitud todavía está pendiente; si estaba consumida, un nuevo envío es rechazado. Así no se duplica aunque haya perdido el acuse.

### 8.2 Impedir el cierre con guardados pendientes

El guardado conjunto “observaciones + cambios dentales” está aprobado. Cada operación compara revisión de sesión y de piezas afectadas; una discrepancia devuelve conflicto sin aplicar parte del lote. Las notas confirmadas son append-only y las correcciones nuevas entradas.

Regla aprobada D08: un **control de edición registrado en servidor** protege también frente al cierre desde otra pestaña. No se almacenan borradores clínicos en servidor en esta versión:

1. Antes de habilitar edición de notas o piezas, la pestaña registra un editor ligado a sesión/actor y recibe generación y revisión. Sin confirmación no habilita edición. Abrir una ficha en lectura no registra un editor ni bloquea cierre.
2. Mientras ese editor esté abierto, cualquier cierre se rechaza, incluso desde otra pestaña. El lote de guardado incluye su editor/generación, clave de operación y revisiones esperadas; metadatos de intención no equivalen a datos clínicos guardados.
3. Guardar confirma nota, eventos dentales, estado vigente, recibo y revisión en una transacción. Un resultado incierto mantiene bloqueado el cierre hasta recuperar el recibo o confirmar fallo definitivo. No marcar éxito por timeout ni reintentar con clave distinta.
4. La pestaña confirma que no hay cambios posteriores al lote y libera su editor. Si hubo nuevas ediciones, permanece abierto y debe guardar otra vez. “Finalizar” solo se habilita localmente sin cambios sin guardar, subidas pendientes ni resultados inciertos.
5. El servidor serializa registro de editor, guardado, liberación y cierre bajo el mismo bloqueo de sesión y revisión. Cierre comprueba que todos los editores estén resueltos y que no haya operaciones pendientes; si existe uno devuelve `SAVE_PENDING` o `EDITOR_UNRESOLVED`, sin efectos de cierre/facturación.
6. Si una pestaña pierde conexión o desaparece, su editor no se libera por caducidad automática. El responsable o admin dispone de la operación interna “Resolver editor interrumpido”: identifica editor/autor y estado, revisa recibo y permite recuperar guardado confirmado o abandonar expresamente. Abandonar advierte que el texto solo local puede perderse, exige motivo y registra actor real, editor, generación y resolución. Antes de liberar se incrementa la generación para que mensajes tardíos no escriban. No declarar fallido un guardado que todavía puede confirmar: la resolución espera/serializa la operación y comprueba su resultado. Si no puede confirmar si hubo commit, conserva estado incierto y ofrece reintento de resolución; no convierte timeout en abandono exitoso. La operación SQL y su consulta de estado están implementadas en tarea 5, desactivadas hasta integración; sus consumidores e interfaz corresponden a tareas 6/9.

En el contrato SQL de tarea 5 cada ciclo de edición/lote registra un editor nuevo. Tras commit permanece bloqueando el cierre hasta `confirm_saved`; si no hubo commit, `abandon` exige advertencia y motivo. El recibo idéntico puede recuperarse después de cerrar sin producir otra escritura. Quitar una marca crea `unrecorded`; registrar `sano` crea `healthy`, nunca se infiere salud por ausencia. Ver [contrato físico, reintentos y dependencias](tarea-5-evolucion-dental.md).
7. Después de liberar, la pestaña debe registrar un nuevo editor antes de volver a editar. Si el cierre gana esa carrera, el registro se rechaza y no se habilitan cambios. Un mensaje tardío con generación antigua no puede modificar sesión ni otra atención.

Esto evita cerrar con trabajo registrado sin resolver. No promete recuperar texto que solo estaba en memoria si se cierra el navegador: preservar esos borradores en servidor sería otra decisión de almacenamiento clínico. El bloqueo permanece hasta resolución explícita, en vez de ocultar esa pérdida. La recuperación de un editor interrumpido no se confunde con reabrir una sesión cerrada.

Orden lógico común de exclusión: paciente → cita → solicitud → declaración/revisión → encuentro → sesión → piezas en orden FDI. Las tareas de implementación deberán adaptar todas las rutas implicadas a un orden compatible y probar deadlocks; no basta añadir bloqueos solo al endpoint nuevo. Un fallo por conflicto exige releer y decisión explícita, nunca “última escritura gana”.

## 9. Escenarios de aceptación

Esta matriz es un diseño de pruebas futuras, no pruebas automatizadas ya ejecutadas. Los escenarios con carrera deben usar conexiones concurrentes y verificar filas, permisos y efectos posteriores, además de la respuesta.

| ID | Escenario | Resultado exigido |
|---|---|---|
| T01 | Preparar para paciente nuevo con cita válida | QR pendiente; cero sesiones/encuentros; paciente sigue `new` |
| T02 | Abrir QR dos veces | Ambos formularios vacíos, sin lectura previa |
| T03 | Dos preparaciones con misma clave | Una solicitud y resultado coherente; no dos tokens activos |
| T04 | Dos regeneraciones con revisión anterior | Una gana; otra conflicto; token anterior inválido |
| T05 | Enviar a 29:59 y exactamente en expiración | Antes del límite válido; `now >= expiresAt` rechaza; reloj del cliente irrelevante |
| T06 | Dos envíos simultáneos misma clave/contenido | Una declaración, aceptación, anamnesis y recibo; ambos reconocen mismo guardado |
| T07 | Dos envíos distintos al mismo QR | Solo uno confirma; otro error genérico, sin sobrescritura |
| T08 | Misma clave con contenido distinto | Rechazo; no editar recibo ni declaración |
| T09 | Respuesta HTTP perdida tras commit | Reintento exacto recupera recibo; sin duplicados, incluso tras vencer dentro de 24 h |
| T10 | Falla entre insertar declaración y consumir | Rollback de todo; QR utilizable si aún vigente |
| T11 | Cancelar/reprogramar/regenerar contra envío | Resultado según orden de commit; jamás ficha parcial ni asociación cambiada |
| T12 | Cambiar paciente de cita | Revocar QR; conservar declaración en paciente original; no mover historias |
| T13 | Cambiar dentista o reactivar cita | QR previo no revive; nuevo responsable revisa/reconfirma |
| T14 | Enlace vencido/revocado/consumido/aleatorio | Mensaje público indistinguible, sin respuestas ni PII |
| T15 | Modificar IDs o añadir `clinicId`, `patientId`, odontograma o precios al envío | Rechazar claves ajenas; no modificar asociación ni datos clínicos profesionales |
| T16 | Recepción o dentista ajeno intenta revisar/iniciar | Denegado también por acceso directo a operación/base |
| T17 | Personal desactivado mientras espera | Siguiente consulta/acción denegada; no continuar con autorización antigua |
| T18 | Teléfono/CI coincide con otro paciente | Recepción exitosa sin revelar coincidencia; conflicto interno, sin fusión |
| T19 | Nombre/contacto editado por recepción durante formulario | Declaración conservada; revisión exige conciliación; ninguna pérdida de edición |
| T20 | Dos revisiones simultáneas | Una confirma; otra conflicto sin proyección parcial |
| T21 | Dos envíos para distintas citas del mismo paciente | Versiones anamnesis únicas, sin `max+1` concurrente; nueva revisión de vigencia |
| T22 | Recibir corrección durante revisión/inicio | Revalidar última versión bajo bloqueo; no iniciar usando una versión desplazada sin revisión |
| T23 | Menor, adulto representado y cumpleaños durante llenado | Firmante/representación validados con edad del servidor |
| T24 | Varios nombres, un apellido, CI con letras/ceros, fijo o teléfono compartido | Valores válidos conservados; sin conversiones ni unicidad pública |
| T25 | Respuesta ausente, no, desconocido, no corresponde | Persisten distintos; PDF/resumen no convierten null en normal |
| T26 | Tabaco no con cantidad; VIH sin prueba; embarazo no con semanas | Error localizable; conservar respuestas; no guardar hasta resolver |
| T27 | Contradicción con anamnesis anterior o respuesta clínica plausible | Alerta revisable; conservar ambas procedencias; no diagnóstico automático |
| T28 | Cambiar respuestas después de aceptar; texto/versiones manipulados | Exigir aceptación nueva; servidor rechaza definición no válida |
| T29 | Desconexión de odontólogo o paciente | “Reconectando” separado; ningún éxito prematuro; reintento sin duplicar |
| T30 | Recarga, atrás, otra persona en equipo compartido | Sin borrador persistente, caché ni exposición de respuestas previas |
| T31 | Dos pestañas inician misma cita | Un encuentro y una sesión; una transición `new` → `active` |
| T32 | Otra cita del paciente con sesión abierta; dos citas mismo día tras cerrar | Primer caso rechazo; segundo sesiones distintas válidas |
| T33 | Guardado dental concurrente sobre misma pieza | Un lote gana; otro conflicto; nota y dental no quedan parcialmente guardados |
| T34 | Cierre simultáneo a guardado o desde otra pestaña | Editor/guardado pendiente bloquea cierre sin facturar; resolver recibo y liberar antes de cerrar |
| T35 | Cierre sin seguimiento; evaluación solo en tabla no vinculada | Sin seguimiento permitido; evaluación sin nota/vínculo exigido no basta |
| T36 | Cierre repetido y faltantes de insumos | Una factura/consumo; conservar política nueva de faltantes y recibo |
| T37 | Cuerpo >64 KiB, exceso de frecuencia, claves duplicadas | Rechazo previo a efectos; sin datos sensibles en error/log |
| T38 | Anon consulta tablas/RPC/vistas/Storage y profesional de otra clínica | Sin acceso clínico; verificar RLS, grants por tabla/columna y EXECUTE directamente |
| T39 | Flujo completo en dos dispositivos y pacientes distintos | Sin cruzar estados, declaraciones, sesión ni profesional |
| T40 | Otra pestaña intenta cerrar con edición registrada sin enviar | `EDITOR_UNRESOLVED`; ninguna transición de sesión/cita ni factura |
| T41 | Se pierde respuesta del guardado conjunto | Misma clave recupera recibo único; cierre bloqueado hasta resolver y liberar editor |
| T42 | Editor desconectado supera intervalo de actividad | No liberar automáticamente ni permitir cierre por timeout |
| T43 | Abandono explícito y luego llega guardado antiguo | Cercar generación bajo bloqueo; confirmar resultado previo y rechazar escritura tardía, sin duplicación |
| T44 | Liberar editor y comenzar edición contra cierre simultáneo | Si registro nuevo gana, cierre bloqueado; si cierre gana, edición no se habilita |
| T45 | Formulario sin commit pierde conexión hasta vencer QR | No inserta fuera de plazo; nuevo QR vacío, sin transferencia silenciosa de borrador |

## 10. Diferencias que deberá resolver la implementación

El estado `new` ya pasa a `active` en `start_encounter` (`0014`, línea 339); se formaliza ese momento al iniciar la sesión completa, sin implementarlo nuevamente como efecto del formulario. `start_care` crea/reutiliza sesión por encuentro; faltan precondiciones de ficha/revisión, recuperación de su ID y control de sesión abierta por paciente.

`clinical_sessions.encounter_id` único y `encounters.appointment_id` único son una base útil. No garantizan por sí solos revisión de ficha ni exclusión entre citas del mismo paciente. No cambiar migraciones históricas: ampliar mediante nuevas migraciones cuando se autorice.

En el punto de partida faltaban solicitud, evidencia de aceptación, procedencia/vínculos y revisión de identidad. La tarea 3 incorpora su estructura SQL, campos adicionales y numeración de anamnesis serializada, sin convertir arrays vacíos en respuestas negativas. El alcance físico, pruebas y garantías todavía pendientes están en [la entrega de estructura local](tarea-3-estructura-formulario.md). La edición dental directa, el cierre antiguo y los permisos amplios de escritura del diario deben conciliarse en tareas 5–6; no se han unificado sus operaciones en tarea 3.

## 11. Distribución de pruebas por tarea

Tarea 3: integridad, versiones, procedencia, representación, unicidad, metadatos de edición y compatibilidad de datos existentes (T18–25, T31–32, T40–44). Tarea 4: recepción pública, atomicidad, idempotencia, QR, permisos y carreras de agenda (T01–17, T28, T37–38, T45). Tareas 5–6: guardado/cierre, evolución, permisos de escritura y circuito único (T22, T31–36, T40–44). Tareas 7–9: estados visibles, espera, recuperación y móvil (T02, T09, T23–30, T40–45). Tarea 11: repetir matriz con stack completo, dos dispositivos y aislamiento por rol (T38–45). Tarea 10 conserva su matriz de disponibilidad y cotización independiente.

## 12. Decisiones para cerrar la especificación

Las cuatro decisiones del encabezado están aprobadas. No se abre una excepción a la revisión obligatoria previa ni se permite atender sin cita. La identidad nunca se fusiona ni se sobrescribe automáticamente; las opciones siguientes respetan ese límite. El contenido médico y jurídico no se completa por inferencia.

### 12.1 Decisiones de diseño técnico aprobadas

El usuario eligió D01 A, D02 A, D03 A, D04 B, D05 A, D06 A, D07 A y D08 A. Sus reglas están incorporadas a las secciones normativas. La tabla siguiente conserva las alternativas para trazabilidad; su columna de recomendación ya no representa una decisión pendiente. Algunas reglas se aplicarán en tareas posteriores, pero condicionan relaciones, revisiones, permisos o metadatos que se prevén en la base.

| ID y pregunta concreta | Opciones | Recomendación | Consecuencia de elegirla |
|---|---|---|---|
| D01. ¿Quién puede escribir/revisar una atención? | A: responsable de cita y admin auditado. B: colaboradores explícitos por sesión | A para primera entrega | A evita tabla de colaboradores; otro odontólogo conserva solo lectura según permisos. B exige asignaciones, revocación y autoría por sesión; nunca basta tener una cita histórica del paciente |
| D02. ¿Puede haber dos sesiones abiertas del mismo paciente? | A: una, incluso entre citas. B: varias con selección explícita | A, conciliando sesiones manuales existentes | A exige exclusión por paciente y resolver sesiones antiguas abiertas. B exige controles adicionales para impedir guardar en la atención equivocada |
| D03. ¿Qué identificación es obligatoria? | A: nombres, apellidos y nacimiento; CI/contacto opcionales. B: añadir CI. C: añadir también un teléfono | A; marcar falta de contacto/CI para revisión | A admite menores y ausencia de documento/contacto sin inventarlos. B/C bloquean envío si faltan; en todos los casos los valores existentes de `patients` permanecen hasta conciliación interna |
| D04. ¿Se admite dejar preguntas clínicas sin responder? | A: omisión permitida con revisión obligatoria de vacíos. B: exigir elección explícita Sí/No/No sé, y No corresponde donde aplique | B aprobada para preguntas cerradas; textos libres opcionales; afirmativa sin detalle genera aclaración | B reduce omisiones accidentales sin forzar respuestas falsas. La base conserva `null` para históricos/borradores y lo distingue de `unknown` y `no`; la obligatoriedad vive en definición versionada, no en defaults negativos. Sección 5.2 actualizada; preguntas sensibles pendientes del Doc |
| D05. ¿Qué información de representante se guarda como mínimo? | A: nombres, apellidos, relación y motivo si adulto; CI/teléfono opcionales. B: además CI obligatorio. C: exigir además evidencia documental adjunta | A para captura, sujeto a validación jurídica antes de uso real | A modela declarante y representante separados del paciente. B cambia obligatoriedad. C añade archivos privados y controles de acceso/retención; no incluirlo sin decisión explícita |
| D06. ¿Cómo se concilia una identificación distinta? | A: odontólogo confirma identidad y cada cambio antes de actualizar. B: discrepancias de identidad las resuelve admin; odontólogo revisa salud | A; escalar al admin si no puede comprobar correspondencia | A requiere resoluciones por campo y versión esperada de paciente. B añade circuito de resolución administrativa. Ambas preservan originales y bloquean revisión/inicio si identidad sigue en duda; ninguna fusiona pacientes ni sobrescribe por coincidencia |
| D07. ¿Una ficha recibida sirve después de reprogramar? | A: sí, con reconfirmación profesional de identidad/vigencia. B: siempre nueva declaración | A si no hubo cambios; nueva declaración si los hubo | A necesita evento de reconfirmación ligado a revisión de cita, sin copiar respuestas ni borrar contexto anterior. B aumenta recaptura y conserva ambas versiones. Cambio de paciente nunca traslada la ficha |
| D08. ¿Cómo se bloquea cierre con trabajo de otra pestaña? | A: control de edición registrado, sin liberación automática. B: borradores clínicos guardados también en servidor con control de editores | A, según 8.2 | A añade metadatos de editor/operación/generación y exige resolver desconexiones; no recupera texto perdido al cerrar navegador. B añade almacenamiento/versionado de borradores sensibles y permite recuperación. Deshabilitar solo el botón local no cumple el requisito y no es opción válida |

### 12.2 Decisiones que pueden esperar hasta publicar

Pueden diferirse respecto del diseño base si se adopta definición de formulario versionada con campos anulables y políticas configurables. Deben cerrarse antes de probar pacientes reales; los límites técnicos de P06 deben fijarse antes de implementar tarea 4. No son autorización para publicar una versión incompleta.

P01 A (QR solo el día local de la cita) y P07 A (acuse por 24 horas desde guardado) están aprobadas. P06 tiene aprobados los límites iniciales de desarrollo, manteniendo pendientes proveedor de desafío, ingress confiable y validación final. Permanecen pendientes P02–P05 y P08; las tablas conservan las alternativas originales.

| ID y pregunta concreta | Opciones | Recomendación | Consecuencia de elegirla |
|---|---|---|---|
| P01. ¿Se prepara QR solo el día de cita? | A: solo ese día. B: también antes de cita | A para flujo presencial actual | No cambia 30 minutos aprobados. B permite captura anticipada y exige explicar vencimiento/reconfirmación; no modifica asociación a cita |
| P02. ¿Qué dicen exactamente preguntas 25 y 30? | A: texto confirmado por Doc. B: versión limitada que las omite, expresamente aprobada por Doc | A; no inventar corrección | Detiene publicación de esas preguntas, no exige columnas clínicas rígidas. B solo tras aprobación explícita, sin reducir silenciosamente los campos ya aprobados |
| P03. ¿Qué redacción/opciones y condiciones usar para VIH, ginecología y sexo? | A: Doc confirma los campos y opciones propuestos. B: Doc determina cambios versionados | Validación explícita del Doc; mantener desconocido y no corresponde donde proceda | Fija definición de versión y validaciones antes de tareas 4/8; no deducir condiciones por sexo ni presentar respuestas como diagnósticos. Si cambia tipo de dato o se piden adjuntos, reabrir diseño técnico |
| P04. ¿Qué texto y mecanismo de aceptación aprueba la clínica? | A: botón explícito con texto validado. B: otro mecanismo exigido por asesoría | A solo si lo valida asesoría de la clínica | Conservar texto exacto, versión, firmante, fecha y evidencia. Sin validación no se usa con pacientes reales. Si B añade firma/biometría/certificados, reabrir alcance y esquema antes de implementar |
| P05. ¿Cómo comprueba el personal identidad y representación? | A: comprobación presencial y constancia de quién/cuándo/qué verificó, sin copia del documento. B: además adjuntos de evidencia | A, sujeto a requisitos de la clínica y asesoría | Procedimiento queda pendiente de validación; B reabre almacenamiento de archivos y retención. No confundir el nombre declarado del representante con acreditación de su autoridad |
| P06. ¿Qué límites y protección antiabuso usar? | A: 64 KiB, 10 intentos/token/min, 60/IP/min y desafío al umbral. B: parámetros ajustados tras prueba con red de clínica | Límites A aprobados como configuración inicial; desafío sin proveedor y no listo para producción | Contadores compartidos y prueba NAT implementados en local. Falta desafío, IP confiable en ingress y ajuste antes de publicación; no registrar respuestas/tokens ni contratar servicios sin autorización |
| P07. ¿Cuánto tiempo se recupera el recibo público de reintento? | A: 24 horas desde commit. B: otra duración definida | A; política configurable | Dentro de ventana, misma clave/contenido recupera acuse sin reenviar. Después, verificar con profesional. No borra declaración ni autoriza lectura pública |
| P08. ¿Cuánto conservar declaraciones, revisiones y metadatos técnicos? | A: plazos separados definidos por clínica/asesoría, sin IP por defecto. B: añadir IP como evidencia con finalidad/plazo justificados | A; no inventar plazos clínicos | La base distingue historia clínica, aceptación, controles de edición y recibos técnicos. No implementar borrado/purga antes de política aprobada; B reabre evidencia y privacidad, no convierte IP en prueba de identidad |

Si una decisión de publicación introduce nuevos tipos de dato, adjuntos, actores o evidencias, pasa a bloquear el diseño afectado antes de implementar. Las decisiones D03–D05 precisan obligatoriedad de campos ya aprobados; no solicitan aprobar de nuevo su existencia. La tarea 4 autoriza únicamente operaciones/rutas de preparación y recepción segura en desarrollo local, con definiciones ficticias para textos pendientes. No habilita publicación, interfaces ni el nuevo circuito clínico.
