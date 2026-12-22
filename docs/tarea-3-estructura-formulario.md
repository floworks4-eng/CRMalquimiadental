# Estructura local de ficha inicial y solicitudes QR

Fecha local: 24 de noviembre de 2026. Informe de la entrega de tarea 3, desarrollo SQL local exclusivamente. Contrato normativo: [estados y contratos](contratos-formulario-paciente.md). Esta entrega no modificó CRMdoc ni implementó endpoints, pantallas u operaciones públicas. Posteriormente se autorizó la [tarea 4](tarea-4-recepcion-segura.md); los pendientes descritos abajo reflejan el cierre de tarea 3 y deben contrastarse con esa entrega.

## Migración y compatibilidad

Archivo creado mediante la CLI instalada: `supabase/migrations/20261125003653_patient_initial_intake_schema.sql`. El prefijo corresponde al instante UTC generado por la CLI, que todavía era 24 de noviembre en La Paz. No se reescribió ninguna migración histórica.

La migración agrega seis tablas con RLS y un esquema privado de funciones de validación. No carga formularios de producción, preguntas médicas corregidas ni textos jurídicos. Las pruebas usan definiciones sintéticas marcadas como ficticias y sin validez jurídica, exclusivamente dentro de sus bases temporales.

| Objeto físico | Responsabilidad |
|---|---|
| `patient_intake_form_versions` | Definición y aceptación exactas, versión inmutable, hash del texto y constancias de validación. Por defecto no lista para publicación. Una versión modificada requiere otro registro |
| `patient_intake_requests` | Asociación verificada a paciente/cita/profesional/clínica; hash único del token; estado, revisión, reemplazo, corrección, fotografía de cita en UTC, revisión base de paciente y vencimiento de 30 minutos |
| `patient_intake_submissions` | Una declaración por solicitud, original inmutable, identidad declarada, nacimiento/edad contextual, representante, clave/hash de envío y acuse opaco recuperable por 24 horas en la operación futura |
| `patient_intake_acceptances` | Una aceptación obligatoria por declaración, texto/hash/versiones coincidentes, mecanismo, identidad y rol del firmante, fecha del servidor y hash del contenido aceptado |
| `patient_intake_reviews` | Eventos inmutables de aclaración, revisión o reconfirmación, identidad confirmada, resoluciones por campo, autor real y motivo administrativo. Versiones y comparación de versión anterior/paciente |
| `clinical_edit_guards` | Editor por pestaña/sesión, generación, operación, estado y resolución. No contiene borradores clínicos ni contenido dental |

En `patients` se añaden nombres/apellidos separados, CI, estado civil, ocupación, teléfono fijo y revisión monotónica `intake_revision`. Los campos personales nuevos quedan nulos para los registros antiguos: no se adivinan nombres/apellidos desde `full_name`. No cambia `patients_phone_unique`, ni se fusionan identidades, ni se actualiza el paciente al recibir la declaración. Se conservan los grants de las columnas antiguas; no se conceden permisos nuevos sobre las columnas añadidas al cliente autenticado.

`intake_revision` aumenta en cada actualización del paciente, incluso cuando dos escrituras comparten el mismo `updated_at` de una transacción. Los nuevos registros de revisión guardan/comparan esta revisión y el timestamp de referencia; los clientes antiguos siguen usando sus contratos existentes. Las operaciones futuras deben transportar la revisión opaca, sin confiar solo en la hora.

En `anamnesis_versions` se agregan `intake_submission_id` y `declared_answers`, con fuente `patient_intake` y sin `submitted_by` de un profesional ficticio. La declaración conserva evidencia original; `declared_answers` es su representación clínica versionada. Los antecedentes antiguos no reciben versiones ni vínculos inventados. Los arrays/resúmenes heredados mantienen sus valores y defaults por compatibilidad: las futuras lecturas de anamnesis deben usar las respuestas estructuradas y su procedencia; un array vacío heredado nunca permite inferir “sin alergias”. La vista/interfaz actual no se adapta en esta tarea.

Los identificadores de solicitud, declaración, aceptación y anamnesis se enlazan mediante claves foráneas, incluidas asociaciones compuestas por paciente/clínica. Las relaciones circulares obligatorias son diferidas hasta commit: se puede insertar el conjunto dentro de una transacción, pero no confirmar una declaración sin aceptación, anamnesis y consumo. Los ejemplos de inserción de las pruebas son fixtures de bajo nivel, no una operación pública reutilizable.

## Garantías comprobadas en SQL

- Preparar almacenamiento de solicitud no crea encuentro/sesión ni modifica identidad o estado del paciente.
- El servidor fija fotografía semántica de cita, expiración de 30 minutos y ventana de acuse de 24 horas. Las fotografías se comparan en UTC aunque cambie la zona de una conexión.
- Un solo pendiente por cita y una sola declaración por solicitud. Una fila pendiente vencida debe revocarse explícitamente antes de reemplazarla; no se usa el reloj en un índice parcial.
- Solicitudes revocadas/vencidas o con cita cancelada/reprogramada no admiten declaración. La revocación automática al cambiar agenda todavía corresponde a una operación futura; la comprobación al guardar ya rechaza el contexto obsoleto.
- La transacción completa debe confirmar declaración, aceptación, anamnesis vinculada y consumo; una omisión provoca rollback. Hashes y aceptación exacta se contrastan con sus registros versionados.
- Las preguntas declaradas como tipo `answer` en una definición exigen elección explícita, distinguen Sí/No/No sé y permiten No corresponde solo donde se autorice; no exigen inventar detalles. Las condiciones médicas y validaciones completas de los demás tipos se implementarán contra la definición final en tarea 4.
- Edad calculada al recibir; menores requieren representante con nombres/apellidos/relación; adultos representados requieren motivo. No hay adjuntos obligatorios.
- Declaraciones, aceptaciones, definiciones, revisiones y anamnesis de esta procedencia son inmutables. La revisión no modifica automáticamente el directorio ni los datos de contacto.
- La numeración de anamnesis bloquea el paciente antes de calcular siguiente versión. La revisión bloquea la declaración y rechaza una versión base obsoleta; no aplica “última escritura gana”. Las nuevas inserciones bloquean paciente antes de las claves foráneas para evitar interbloqueos entre dos citas del mismo paciente.
- Un editor registrado sin resolver bloquea cualquier cambio `open` → `closed` de la sesión en base de datos, incluido el circuito antiguo. Sin editores registrados, las sesiones existentes conservan su comportamiento.
- Resolver como abandonado requiere reconocimiento de la advertencia, motivo, autor autorizado y auditoría de metadatos. Incrementa la generación; un registro resuelto no se puede reactivar/modificar. Esto cerca el control de edición; la comprobación de la generación en cada lote de notas/dientes se integrará en tareas 5–6.

## Permisos y auditoría

`anon` no recibe acceso directo a ninguna tabla, vista o función nueva. `authenticated` solo tiene SELECT clínico en declaraciones, aceptaciones y revisiones mediante `can_read_clinical`: recepción y profesionales ajenos no ven respuestas. No hay INSERT/UPDATE/DELETE directo autenticado en las tablas nuevas. Solicitudes, hashes de tokens, definiciones y editores se reservan a operaciones internas futuras.

`service_role` tiene SELECT/INSERT/UPDATE en las tablas nuevas; no DELETE ni TRUNCATE. Sus escrituras siguen sujetas a validación, restricciones e inmutabilidad. Los triggers validan pertenencia y responsable en autorías de preparación, revisión y resolución. Las operaciones futuras deben además validar la sesión real del actor: un rol de servicio sigue siendo una credencial privilegiada, nunca una credencial pública.

Las funciones de validación que necesitan leer filas protegidas están en `intake_private`, sin USAGE ni EXECUTE para anon/autenticados y con `search_path` vacío. No se creó ninguna RPC pública. La función existente de numeración de anamnesis conserva su función histórica con bloqueo adicional.

La auditoría nueva registra referencias, estado, autor y resolución; no copia respuestas, nombres, hashes de token ni texto de aceptación. Los motivos y resoluciones están en sus registros clínicos/control correspondientes, bajo permisos. La auditoría histórica de anamnesis sigue igual para registros antiguos; para nuevas declaraciones se usa el registro de metadatos. No se borró auditoría previa.

## Reconstrucción y actualización local

```powershell
npm.cmd run dev:db:start
npm.cmd run dev:db:reset
npm.cmd run dev:db:check
npm.cmd run dev:db:test-intake
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --hookTimeout=60000 supabase/tests
npm.cmd run typecheck
npm.cmd run lint
```

La base habitual es `alquimia_dev` en `alquimia_formulario_sql_dev`, con la etiqueta exclusiva del proyecto. El script de pruebas reales verifica nombre/etiqueta y crea `alquimia_intake_upgrade_test` en ese mismo contenedor: aplica 27 migraciones antiguas, carga datos ficticios y registros previos, toma una fotografía, aplica la nueva migración y compara datos, sesiones y restricciones de contacto. La base temporal se elimina al finalizar. Si encuentra una base temporal previa, se detiene para no sobrescribirla. No admite argumentos, URLs ni destinos remotos.

`supabase/migration-baseline.json` conserva intacto el array `migrations` del historial remoto conocido. El nuevo array explícito `developmentMigrations` contiene solo la migración de tarea 3. El check local verifica ambos sin afirmar que la nueva esté desplegada en CRMdoc.

Las pruebas de PostgreSQL real usan conexiones independientes para numeración, doble envío, revisión con la misma versión base y declaraciones de dos citas distintas del mismo paciente. PGlite reproduce integridad/permisos y actualización de una base antigua; su cola de ejecución no se presenta como prueba de paralelismo real.

Resultados finales: **205 pruebas aprobadas en 12 archivos SQL/PGlite**, incluidas 28 nuevas de ficha inicial. El script PostgreSQL real aprobó siete comprobaciones: actualización sin alterar históricos/contacto; cuatro escritores de anamnesis; doble envío de una solicitud; revisiones con la misma base; declaraciones de citas diferentes del mismo paciente; cierre/resolución de editor; RLS/grants. La base habitual se reconstruyó repetidamente con las 28 migraciones y su check confirmó una clínica ficticia, 12 pacientes, cero usuarios fuera del dominio de prueba y cero tablas públicas sin RLS. TypeScript, ESLint y comprobación de espacios de Git pasaron. No se ejecutaron pruebas de navegador ni build: no hubo cambios de interfaz ni operaciones HTTP en esta tarea.

## Escenarios pendientes por tarea

| Escenarios del contrato | Cubierto aquí | Pendiente |
|---|---|---|
| T01–T05, T11–T15 | Relaciones, unicidad, expiración, revocación, snapshot y rechazo de contexto obsoleto | Tarea 4: emisión segura del token, regeneración atómica, revocar desde agenda, errores públicos indistinguibles y protección contra manipulación HTTP |
| T06–T10, T21 | Una declaración por solicitud, conjunto atómico y versiones concurrentes reales | Tarea 4: recuperar el mismo recibo por clave/contenido, respuesta de red perdida, hash canónico del contrato completo y límites de tamaño antes de parsear |
| T16–T20, T23–T28, T38 | RLS/grants, autorías, revisiones, representación, aceptación y estados explícitos de preguntas cerradas | Tareas 4/6/8: autenticación de cada operación, validación completa por campo/condición, conciliación de identidad, flujo de revisión y definición médica/jurídica final |
| T22, T31–T36 | Metadatos de revisión/reconfirmación y guard de cierre | Tareas 5–6: iniciar solo con última ficha revisada, una sesión abierta por paciente sin cerrar históricos, historial dental por sesión, lote conjunto y cierre financiero idempotente integrado |
| T29–T30, T39, T45 | Tiempos y acuse almacenables; ningún almacenamiento de borradores clínicos | Tareas 7–9/11: reconexión, recarga, dispositivos compartidos, espera y recorrido entre dispositivos |
| T40–T44 | Editor registrado bloquea cierre; abandono explícito auditado y control resuelto inmutable | Tareas 5–6/9: registrar editor antes de habilitar edición, resolver operación incierta consultando recibos y cercar cada escritura clínica por generación; UI de advertencia, reintento y resolución |
| T37 | Ningún acceso nuevo anónimo directo; límites de JSON almacenado | Tarea 4: contadores compartidos, desafío antiabuso, límite del cuerpo HTTP y logs del servidor |

No se implementa la operación “Resolver editor interrumpido” todavía: la base prepara autorización, advertencia aceptada, motivo, estado, generación y auditoría. No se simula una vía de recuperación de borradores que no se almacenan. Las escrituras dentales/diario antiguas aún no transportan editor/generación; esa integración debe hacerse antes de habilitar el nuevo circuito.

D01–D08, P01 y P07 están aprobadas. Siguen pendientes P02–P06 y P08 en los plazos de la sección 12 del contrato. No publicar para pacientes reales mientras falten esas validaciones. No se ejecutaron `db push`, `migration repair`, consultas de mutación ni despliegues sobre Supabase compartido.

Referencias de diseño consultadas: [RLS y privilegios en Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security), [seguridad de funciones](https://supabase.com/docs/guides/database/functions) y [bloqueos en PostgreSQL](https://www.postgresql.org/docs/current/explicit-locking.html). Las pruebas locales anteriores verifican las garantías concretas de esta entrega; no sustituyen la integración HTTP ni una auditoría completa de producción.
