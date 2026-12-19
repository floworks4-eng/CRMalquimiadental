# Operaciones locales de preparación y recepción del formulario

Entrega de tarea 4. Alcance: preparación autenticada, credencial temporal, definición vacía, envío atómico, acuse idempotente y espera por rol. No se habilitan interfaces ni el circuito nuevo de edición clínica. No hubo modificaciones de CRMdoc, despliegues remotos, contratación de servicios ni avance a tarea 5.

## Rutas y permisos

Todas las operaciones usan POST y JSON, exigen Origin coincidente con `NEXT_PUBLIC_SITE_URL`, rechazan query strings y responden con `private, no-store` y política `no-referrer`. Las credenciales públicas viajan exclusivamente en `Authorization: Bearer`, nunca en la URL, body, logs o almacenamiento del navegador.

| Ruta | Autorización | Resultado permitido |
|---|---|---|
| `/api/intake/manage` | Usuario verificado con Auth `getUser`, y membresía activa revalidada por SQL. Solo responsable de cita o administrador | Preparar, regenerar o revocar; IDs/revisiones internas y expiración. Credencial aleatoria únicamente al crear |
| `/api/intake/wait` | Auth y membresía actual; responsable o admin para detalle; recepción para indicador administrativo | Profesional: estado efectivo, revisiones, hora del servidor, expiración y referencia de declaración; recepción: solo pendiente/recibida |
| `/api/public/intake/context` | Credencial vigente, sin sesión de paciente | Versión, definición estática vacía y texto/versiones de aceptación. Sin nombres, CI, IDs internos ni respuestas |
| `/api/public/intake/submit` | Credencial y contenido validado; para reintento, clave y contenido coincidentes | Solo `{status: 'accepted', receipt: UUID}` tras commit completo. Nunca devuelve respuestas |

El proxy omite autenticación únicamente para POST en las dos rutas públicas exactas. GET, subrutas inesperadas y las rutas privadas conservan la protección anterior. El handler privado verifica Auth por sí mismo, además del proxy. No se creó una página pública ni una URL de formulario para pacientes; la interfaz y representación visual del QR siguen pendientes de tareas 7–8.

Una sesión ausente puede ser redirigida a login por el proxy, como antes; si el handler privado se invoca directamente, devuelve 401 por falta de usuario verificado. La interfaz de espera futura debe distinguir expiración de sesión de una desconexión de red.

## Operación del personal

`manage` recibe `action=prepare|regenerate|revoke`, `appointmentId`, `formVersionId` (null solo al revocar), `requestId`, `idempotencyKey` UUID, `expectedRevision`, `expectedRequestRevision` y `reason`. Al preparar se envían null los últimos datos de solicitud/motivo; al regenerar/revocar son obligatorios solicitud, su revisión y motivo. La revisión de cita es `appointments.intake_revision`, también disponible en la espera autenticada.

Para solicitar una declaración nueva por corrección/antecedentes cambiados, `prepare` admite `supersedesSubmissionId` y exige motivo. SQL comprueba que sea la última declaración aplicable de la misma cita, clínica y paciente. La solicitud nueva empieza vacía, conserva el vínculo y no modifica la anterior; regenerar esa solicitud preserva el vínculo. Una declaración consumida no se reabre. La revisión/reconfirmación profesional y su interfaz siguen fuera de esta tarea.

SQL vuelve a comprobar clínica, paciente, profesional, membresías activas, estado y día local. Se registra un recibo privado por actor/clave y contenido; reutilizar esa clave con otra operación o contenido produce conflicto. Dos preparaciones de una cita no generan dos solicitudes pendientes.

La credencial se genera en PostgreSQL con 32 bytes aleatorios criptográficos y base64url. El cliente autenticado no puede elegir una credencial débil mediante la RPC. Solo se almacena su hash. Un reintento de preparación devuelve la referencia/estado, sin reconstruir el secreto; si se perdió la primera respuesta, el profesional regenera explícitamente. Nunca se guarda la credencial en claro para recuperarla.

Regenerar revoca la anterior e inserta la nueva dentro de la misma transacción. Si falla la creación, se revierte también la revocación. Una solicitud consumida no se regenera para sobrescribir su declaración. Revocar y recuperar recibos privados no crean encuentros ni sesiones, ni modifican datos personales.

## Validación y guardado público

El formulario vacío devuelve `formVersion`, `clinicalFields`, `acceptanceVersion` y `acceptanceText`. La definición es inmutable y procede exclusivamente de la solicitud del servidor. Su esquema admite preguntas `answer`, `text`, `integer`, `enum`, límites y dependencia `when: {field, values}`; nunca deriva las condiciones médicas de identidad o sexo. No se publicaron preguntas médicas ambiguas ni textos jurídicos: los fixtures se identifican expresamente como ficticios.

El envío tiene el sobre `{submissionKey, formVersion, identification, clinicalAnswers, acceptance}` definido en [los contratos](contratos-formulario-paciente.md). Se valida en el servidor:

- Tipos exactos y claves permitidas en cada nivel. Rechazo de identificadores elegidos por el visitante, campos profesionales, preguntas desconocidas, claves JSON duplicadas incluso con escapes, profundidad excesiva, NUL y Unicode inválido.
- Nombres/apellidos/nacimiento obligatorios; contactos/CI opcionales. Fechas futuras, representación de menores/adultos y concordancia del firmante. No se exige inventar detalles desconocidos.
- Elección explícita en preguntas cerradas aplicables, No corresponde solo si lo permite esa definición, límites de texto/número/opciones y coherencia de dependencias. Un valor oculto que contradice la condición produce error: no se borra silenciosamente.
- Versiones de formulario y aceptación coincidentes, aceptación explícita y mecanismo aprobado para el contrato. El servidor conserva texto exacto e inmutable de la versión; no acepta texto jurídico enviado libremente por el cliente.

PostgreSQL enlaza y confirma declaración original, aceptación, versión de anamnesis, consumo y recibo en una operación. Las restricciones diferidas se verifican antes de devolver el resultado. Un error intermedio revierte todo y se sanea dentro de la función, evitando que detalles de filas clínicas lleguen a logs de errores o respuestas. No se actualiza el directorio ni se fusionan pacientes.

Para idempotencia, se comparan clave y SHA-256 del JSONB completo aceptado, sin credencial. El orden de propiedades/espacios de JSON no importa; valores, claves ausentes y null conservan su representación original y no se equiparan por normalización. Un reintento debe reutilizar exactamente el mismo contenido lógico. Las proyecciones clínicas interpretan la ausencia como sin respuesta, nunca como No.

El acuse se recupera antes de evaluar la vigencia actual del QR si el envío ya quedó confirmado, dentro de 24 horas y con clave/contenido coincidentes. Puede reconocer un guardado anterior aunque después se cancele la cita; no autoriza otra escritura ni revela respuestas. Al terminar la ventana devuelve la misma indisponibilidad pública que otros enlaces no utilizables, sin borrar la declaración. El token solo, sin clave y contenido originales, no recupera un acuse.

## Agenda y concurrencia

La nueva revisión semántica de cita aumenta cuando cambia paciente, profesional, gabinete, horario o se pasa a cancelada/no asistió/en atención/finalizada. Confirmar o registrar llegada sin cambiar el contexto no invalida el QR. Un trigger revoca pendientes en la misma transacción del cambio; reactivar o deshacer el cambio no revive el token anterior.

Recepción y regeneración bloquean las mismas filas y vuelven a validar contexto tras obtener los bloqueos. Si el envío confirma primero, la declaración queda conservada y la regeneración recibe conflicto. Si gana la regeneración o cancelación, el envío obsoleto se rechaza completo. El vencimiento se comprueba con reloj del servidor después de esperar; el límite exacto es excluyente (`now >= expiresAt`).

La creación de solicitud y recepción se fechan con el reloj del servidor después de adquirir bloqueos, evitando acortar 30 minutos o 24 horas por usar el inicio de una transacción que estuvo esperando. La edad y fecha de referencia se recalculan al recibir; si cambia la condición de representación durante la espera, la operación exige validación nuevamente.

El circuito antiguo de inicio/cierre continúa pendiente de unificación en tarea 6. Esta entrega no introduce sus nuevas precondiciones clínicas ni resuelve editores. No modifica `clinical_messages`, el odontograma ni sus operaciones de escritura.

## Límites compartidos y bloqueo de producción

P06 se aplica como configuración inicial: máximo 65.536 bytes UTF-8 por cuerpo, 10 intentos de envío/token/minuto y 60/IP/minuto. Se mide el stream real incluso sin Content-Length; no se aceptan cuerpos comprimidos. El límite del cuerpo no puede superar el máximo de almacenamiento aprobado sin cambiar el contrato/esquema.

Los contadores están en `intake_private.rate_buckets`, compartidos mediante transacciones PostgreSQL y ventanas UTC de minuto calendario. Son independientes de la operación de guardado: un envío inválido también consume intento. Si la IP está bloqueada no se crean buckets nuevos por cada token aleatorio. Un 429 incluye Retry-After. Contexto público tiene buckets separados con los mismos límites iniciales; el sondeo autenticado no consume ninguno de ellos.

Variables: `INTAKE_MAX_BODY_BYTES`, `INTAKE_TOKEN_PER_MINUTE`, `INTAKE_IP_PER_MINUTE` e `INTAKE_IP_HASH_SECRET` (mínimo 32 caracteres). Los identificadores de red se almacenan mediante HMAC. En esta entrega solo se admite loopback: todas las conexiones locales comparten ese origen de red y no se confía en X-Forwarded-For enviado por el visitante. Antes de habilitar otro entorno debe definirse un ingress confiable y obtener de él la IP verificada, además del desafío antiabuso pendiente. Los límites de plataforma pueden actuar antes del handler; configurar el límite correspondiente en ese ingress es parte del bloqueo de publicación.

La funcionalidad requiere explícitamente `INTAKE_LOCAL_ENABLED=1` y URLs de aplicación/Supabase en localhost/127.0.0.1/::1. Por defecto está desactivada y falla antes de crear clientes de base de datos si las URLs apuntan fuera de loopback. Las definiciones no aprobadas solo se admiten si están marcadas `fixtureOnly` y la operación interna permite fixtures; la API activa ese permiso exclusivamente detrás del bloqueo local. No es un modo de publicación provisional.

No hay proveedor contratado, desafío implementado ni certificación de protección para producción. P02–P05 y P08 siguen pendientes; P06 queda aprobado solo en sus límites iniciales y conserva pendientes desafío, ingress y ajuste operativo. No publicar con pacientes reales.

## Migración y permisos SQL

Migración nueva: `20261125010749_patient_intake_operations.sql`. Las 27 migraciones del historial remoto y las dos de desarrollo permanecen separadas en el manifest; no se editó la migración de tarea 3 ni se reparó historial remoto.

| RPC | EXECUTE permitido | Comprobaciones |
|---|---|---|
| `intake_manage`, `intake_wait` | Solo authenticated | `auth.uid()` y membresía real activa; clínica y responsable actuales. Sin confiar en user_metadata ni rol suministrado en body |
| `intake_contract`, `intake_receive`, `intake_rate` | Solo service_role del servidor | Credencial hasheada, versiones/contexto, clave/contenido y restricciones; nunca invocables por anon ni por authenticated |

No se concede SELECT/INSERT/UPDATE anónimo de tabla ni escritura autenticada directa. Los recibos privados y buckets están en esquema no expuesto, sin grants directos y con RLS. Las funciones SECURITY DEFINER tienen search_path vacío; su exposición es deliberada y sus permisos se verifican directamente. Las restricciones de contacto, pacientes y datos históricos se conservan; solo se agrega revisión semántica a citas y revocación ligada a sus cambios.

## Cómo repetir las pruebas

```powershell
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --hookTimeout=60000
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run dev:intake:test-http
```

La prueba HTTP requiere Docker. `scripts/test-intake-http.mjs` copia configuración/migraciones/seed a `.local-dev/intake-http`, cambia el project_id a `alquimia_intake_task4`, usa puertos 554xx y reinicia únicamente esa base local después de comprobar la etiqueta. No copia enlaces remotos. Lanza Next en 127.0.0.1:3114 con claves locales obtenidas en memoria y cierra ese proceso al finalizar. La carpeta está excluida de Git. El stack de prueba queda disponible; para detenerlo usar la CLI con `stop --workdir .local-dev/intake-http`, nunca comandos de otro proyecto ni opciones linked.

Las pruebas se distinguen así:

| Nivel | Real o simulado | Cobertura |
|---|---|---|
| Validadores y handlers Vitest | Requests/Responses reales en proceso; Auth y RPC simuladas solo en `http.test.ts` | Tipos, condiciones, JSON estricto, cuerpo UTF-8, origen, bloqueo remoto, errores saneados, headers y ausencia de console logs |
| SQL/PGlite | Migraciones, roles, restricciones y funciones reales sobre PostgreSQL WASM; Auth/Storage emulados | Preparación, regeneración, acuse, rollback, permisos, recepción y contadores. No se presenta como paralelismo real |
| `test-intake-http.mjs` | Next, Auth, JWT/cookies, PostgREST y PostgreSQL reales, usuarios/datos ficticios | Flujo completo de operaciones, dos envíos HTTP simultáneos, acuse descartado/reintentado, roles, otra clínica, desactivación, cuerpos, límites y privacidad |
| Carreras del script HTTP | Conexiones PostgreSQL independientes coordinadas mediante bloqueos reales, en paralelo a HTTP | Cancelación/regeneración contra recepción y vencimiento mientras espera un bloqueo; se comprueba ausencia de filas parciales |
| Fechas de acuse y fallos deliberados | Fixtures privilegiados exclusivamente de prueba | Ventana de 24 horas mediante fechas envejecidas, límite exacto del reloj mediante función usada en SQL, fallo intermedio mediante trigger temporal; no hay parámetros de fallo o reloj del cliente en la API |

La prueba de red crea siete pacientes ficticios distintos: seis pueden realizar diez intentos cada uno desde el mismo origen de red; el séptimo encuentra el límite compartido de 60, incluso cambiando X-Forwarded-For. La espera autenticada sigue respondiendo. Se comprueba stdout y stderr de Next, Auth, PostgREST, gateway y PostgreSQL contra valores clínicos de prueba, credenciales de formulario y claves/tokens de sesión; no se imprimen sus contenidos.

Resultados finales: **544 pruebas aprobadas en 58 archivos**, TypeScript y ESLint correctos. El recorrido HTTP/Auth real aprobó 14 bloques de comprobación, incluida declaración correctiva, concurrencia entre conexiones, siete pacientes tras la misma red, descarte efectivo del body del acuse antes de leerlo, límite de 24 horas con fechas ficticias envejecidas y revisión de logs desde el inicio de cada ejecución. Las fechas envejecidas y el fallo intermedio son mecanismos del fixture, no opciones de la API. El límite temporal exacto también se prueba en SQL con igualdad y diferencias de un microsegundo.

El check de la base SQL aislada verificó una clínica ficticia, 12 pacientes, cero usuarios ajenos al dominio de prueba y cero tablas públicas sin RLS, con 27 migraciones históricas y dos de desarrollo. Los asesores de seguridad se ejecutan con `db advisors --local --type security --level warn --workdir .local-dev/intake-http`: no sustituyen una auditoría de producción ni se ejecutan contra CRMdoc.

## Pendientes de tareas posteriores

Tarea 5–6: evolución dental por sesión, guardado conjunto y comprobación de generación en cada escritura, recuperación operativa de editores y circuito único de inicio/cierre. No están activados por estas rutas. Tareas 7–9: QR visual, espera/reconexión, formulario móvil, borradores en memoria y experiencia de corrección. Tarea 11: recorrido con dispositivos físicos, infraestructura final, permisos y publicación coordinada tras resolver validaciones médicas/jurídicas/retención y protección antiabuso. La siguiente tarea requiere autorización separada.
