# Tarea 5 — Evolución dental y observaciones por sesión

Entrega local para revisión, 3 de diciembre de 2026. No autoriza tarea 6 ni publicación.

## Alcance y estado

La migración `20261203220032_clinical_observation_batches.sql` agrega operaciones SQL autenticadas para guardar observaciones y evolución dental. El circuito nace **desactivado** (`clinical_private.runtime.enabled=false`); ninguna RPC permite activarlo. Las pruebas lo activan exclusivamente en sus bases ficticias. No se modificaron pantallas, endpoints, acciones antiguas de inicio/cierre ni Supabase compartido.

Se mantienen las 27 entradas del historial remoto en `migration-baseline.json`; esta entrega es la tercera entrada separada en `developmentMigrations`. Las migraciones anteriores no se reescriben.

## Modelo y evidencia

| Objeto | Función |
| --- | --- |
| `clinical_observation_saves` | Recibo inmutable: sesión, paciente, clínica, actor real, editor/generación, clave, hash del comando, nota vinculada, cantidad de cambios, revisión y motivo administrativo. |
| `clinical_messages.observation_save_id` | Vincula la nota original a su guardado. Reutiliza el diario y su protección del texto original; no duplica notas en otra fuente. Las correcciones son entradas nuevas. |
| `clinical_tooth_events` | Evidencia inmutable por pieza: estado anterior y posterior, acción, revisión, sesión, encuentro y profesional que realmente escribió. |
| `clinical_tooth_heads` | Proyección vigente por paciente/pieza, revisión, recibo y señal de conflicto con escrituras antiguas. |
| `clinical_edit_guards` | Control D08 existente: editor opaco, autor, generación y resolución explícita. No contiene borradores clínicos. |
| `clinical_private.*` | Revisiones de sesión y del circuito antiguo, idempotencia del registro/resolución de editores y compuerta de activación. Sin acceso directo del personal. |

Nota, eventos, proyección, recibo y avance de revisión se confirman en **una transacción**. Las referencias diferibles y una comprobación de integridad verifican que el recibo tenga la nota y la cantidad de eventos indicadas. Un fallo revierte también el cambio de estado del editor y los registros de auditoría de la transacción. Los recibos y eventos no admiten actualización ni eliminación por las operaciones disponibles.

Las tablas clínicas nuevas tienen RLS y lectura autenticada según `can_read_clinical(patient_id)`, conservando el acceso clínico existente. Recepción no obtiene estos datos. No se agregan permisos directos de escritura ni acceso anónimo. Las RPC verifican además membresía activa, clínica y profesional responsable actual; la lectura clínica existente no concede escritura.

## Operaciones autenticadas

Todas las funciones están en `public`, con `EXECUTE` únicamente para `authenticated`, autorización interna y `search_path` vacío. Ninguna es una operación pública del paciente.

| RPC | Contrato y resultado |
| --- | --- |
| `clinical_observation_context(session, patient)` | Comprueba acceso de responsable/admin y devuelve revisiones de sesión/circuito antiguo y 52 posiciones FDI con estado y revisión. |
| `clinical_editor_open(session, patient, editor, key, expected_revision, expected_legacy, reason?)` | Registra intención de editar; devuelve guard, generación y revisión base. Registro idempotente por sesión/actor/clave y contenido exacto. |
| `clinical_observations_save(session, patient, guard, generation, expected_revision, expected_legacy, key, note, changes, reason?)` | Guarda lote completo o rechaza todo; devuelve recibo, revisión, identificador de nota y cantidad de cambios. |
| `clinical_observation_receipt(session, patient, guard, key)` | Devuelve `committed` y metadatos del recibo, o `not_committed`. No devuelve texto ni estados dentales. |
| `clinical_editor_status(session, patient)` | Lista editores, autores, generaciones, claves, recibos y resoluciones para recuperar una pestaña desaparecida. Sin texto clínico. |
| `clinical_editor_resolve(session, patient, guard, generation, action, save_key, key, reason, warning_ack)` | Confirma un guardado existente o abandona una intención sin commit; registra resolución idempotente, autor real y motivo, e incrementa generación. |

Solo escribe el odontólogo responsable o el administrador. Para sustituir al responsable, el administrador aporta motivo tanto al abrir editor como al guardar; se conserva su autoría real. Un editor pertenece a su autor: otra persona autorizada puede resolverlo, pero utiliza un editor propio para escribir.

Una nueva escritura exige sesión vinculada a encuentro/cita del mismo paciente y clínica, sesión abierta, encuentro y cita en atención, paciente no archivado/inactivo y ninguna otra sesión abierta del paciente. Las sesiones manuales/históricas abiertas se detectan y bloquean; no se cierran automáticamente. Se comparan revisión de sesión, revisión de escrituras antiguas, revisión de cada pieza y generación del editor antes de aceptar cambios.

El lote admite nota de hasta 12.000 caracteres y hasta 52 cambios, máximo 64.000 bytes para el JSON de cambios. Debe contener nota no vacía o cambios. Una pieza aparece una sola vez; se validan tipos, claves exactas, FDI permanente/temporal, condición del enum existente y superficies únicas M/D/V/L/O/I, hasta seis; notas de pieza hasta 2.000 caracteres. No se inventaron condiciones médicas nuevas.

Ejemplos de cambio:

```json
{"tooth":16,"expectedRevision":0,"action":"set","condition":"caries","surfaces":["M"]}
{"tooth":16,"expectedRevision":1,"action":"clear"}
{"tooth":16,"expectedRevision":2,"action":"set","condition":"sano","surfaces":[]}
```

`clear` crea un evento y un estado vigente explícito `unrecorded`: no declara salud, no elimina evidencia ni permite recuperar una marca previa por ausencia de fila. No acepta condición/superficies/notas, ni siquiera con valor nulo. `set` con `sano` produce `healthy`, sin superficies. Otras condiciones producen `marked`. Una atención posterior agrega eventos nuevos; no modifica los estados copiados en las anteriores.

## Reintentos, desconexión y resolución D08

1. Leer contexto y registrar editor **antes** de permitir cambios. Un ciclo de edición/lote usa un editor UUID nuevo; un guard resuelto no se reactiva.
2. Enviar guard/generación, revisiones y clave estable con el mismo comando. El hash incluye nota, cambios y motivo. El orden de los arrays forma parte del comando: un reintento debe conservarlo.
3. Ante respuesta perdida, recuperar recibo o repetir exactamente el comando. Una clave con contenido o autor distintos se rechaza (`OBS_KEY_CONFLICT`). El reintento idéntico de algo ya guardado puede devolver su recibo aun tras resolver editor/cerrar sesión: reconoce el hecho pasado, sin escribir nuevamente.
4. Tras commit, el guard permanece `saving` hasta `confirm_saved` con su clave de guardado y motivo. Esto representa resolución pendiente, aunque el servidor ya tenga recibo. El cierre sigue bloqueado.
5. Responsable/admin consulta estado, confirma el recibo o solicita `abandon`. El abandono exige advertencia aceptada y motivo; si encuentra commit, devuelve `OBS_ALREADY_COMMITTED` y obliga a confirmarlo. Sin commit, invalida el editor y aumenta generación. No hay timeout que libere editores automáticamente.
6. Guardado y resolución comparten bloqueo: si el guardado gana, no se puede abandonar; si la resolución gana, el guardado tardío recibe `OBS_EDITOR_INVALIDATED`. Una resolución con respuesta perdida se recupera repitiendo exactamente su clave y parámetros. Un fallo/timeout de resolución no se interpreta como éxito.

Los bloqueos del nuevo circuito siguen paciente → cita → encuentro → sesión → editor, con membresía y compuerta bloqueadas durante la transacción. Los cierres existentes ya toman la sesión y el trigger D08 impide cerrarla con cualquier guard no resuelto (`EDITOR_UNRESOLVED`). La carrera real comprueba que, al esperar un guardado, el cierre vuelve a comprobar y se rechaza. No se ha implementado aquí un cierre nuevo ni la selección de sesión activa.

Errores de escritura incluyen `OBS_FORBIDDEN`, `OBS_SESSION_CLOSED`, `OBS_MULTIPLE_SESSIONS`, `OBS_REVISION_CONFLICT`, `OBS_LEGACY_CONFLICT`, `OBS_EDITOR_INVALIDATED` y `OBS_INVALID`. Los errores inesperados del guardado se convierten en `OBS_STORAGE_FAILURE`, sin causa interna ni texto del paciente. Los nuevos registros técnicos de auditoría contienen identificadores/revisiones, sin cuerpo de notas ni instantáneas dentales; la evidencia clínica queda en las tablas clínicas autorizadas. No se ha rediseñado la auditoría histórica de los circuitos anteriores.

## Compatibilidad y dependencias obligatorias de tarea 6

La migración no modifica datos anteriores, restricciones de contacto ni grants antiguos. El contexto nuevo utiliza una base histórica con procedencia `legacy_direct`, `legacy_finding`, `legacy_clear` o `unknown` hasta crear una proyección propia. La ausencia de respuesta/estado nunca se convierte en sano. Si hubo borrado dental directo y ya no existe su fila, adopta conservadoramente `unrecorded` para impedir resurrección de hallazgos antiguos; no inventa una cronología clínica más precisa que la evidencia disponible.

Las escrituras antiguas en `patient_tooth_states`/`tooth_findings` aumentan una revisión de compatibilidad. Si ya había proyección nueva para esa pieza, señalan `legacy_conflict` y aumentan su revisión, sin alterar la instantánea nueva. Otro guardado contra esa pieza queda bloqueado; no se adopta ni sobrescribe automáticamente lo antiguo. Las notas del circuito anterior también avanzan la revisión de sesión.

**No se puede garantizar todavía la regla global de escritura única por sesión.** Antes de activar el circuito se debe:

- Retirar/unificar las escrituras antiguas directas, sus RPC y sus permisos amplios del diario. Estas rutas todavía no exigen guard/generación; los observadores de compatibilidad detectan cambios, pero no sustituyen su retirada.
- Hacer que las lecturas de ficha, consulta y odontograma utilicen la proyección nueva y sus estados `unrecorded`, sin combinar después hallazgos antiguos que revivan marcas quitadas. Esta entrega no hace doble escritura en las tablas antiguas.
- Unificar orden de bloqueos de los caminos antiguos de inicio/cierre/edición. Algunos toman encuentro/sesión antes de paciente; mezclarlos con el circuito nuevo puede producir deadlock y rollback. Los tests de esta entrega no prueban todas las mezclas posibles con el flujo antiguo.
- Integrar registro de editor antes de cambios, recibos, resolución y selección de sesión en los consumidores. Detectar/resolver sesiones manuales abiertas y conflictos de compatibilidad mediante decisión explícita. No hay RPC de reconciliación dental automática en esta entrega.
- Coordinar inicio de sesión único por paciente, revisión de ficha y cierre idempotente con caja/inventario. No se habilita atención sin cita ni se modifica el momento de `new` → `active` desde estas operaciones.

La recuperación interna de editores está implementada a nivel SQL; su interfaz y la integración en las escrituras/cierres corresponden a las tareas siguientes. Mantener `enabled=false` hasta completar y probar esos puntos. No hay borradores clínicos persistentes ni endpoints o pantallas nuevas en tarea 5.

## Verificación reproducible

```bash
npm run dev:db:start
npm run dev:db:reset
npm run dev:db:check
npm run dev:db:test-observations
npx vitest run --maxWorkers=1 --hookTimeout=60000
npm run typecheck
npm run lint
```

`supabase/tests/clinical-observations.test.ts` contiene 18 pruebas en PGlite: dos sesiones sobre una pieza, inmutabilidad, quitar/sano, borrado antiguo sin resurrección, revisiones en competencia, idempotencia, recibos, rollback de validación/almacenamiento, resolución y auditoría, cierre pendiente/cerrado, paciente/profesional equivocados, admin con motivo real, tipos/campos inválidos, sesiones manuales, membresía desactivada/otra clínica, RLS y grants.

`scripts/test-clinical-observations-postgres.mjs` usa PostgreSQL real en el contenedor etiquetado `alquimia_formulario_sql_dev`, con base temporal fija `alquimia_observations_test`; rechaza destinos/argumentos externos y una base de prueba preexistente. Reconstruye migraciones anteriores con datos ficticios, verifica actualización conservando filas/grants, aplica tarea 5 y ejecuta conexiones simultáneas con barreras. Comprueba doble envío, editores competidores, ambas prioridades guardar/abandonar, cierre/guardado concurrentes, recuperación de respuesta perdida, sesiones sucesivas, rollback inyectado, errores/auditoría sin notas y permisos. Elimina solo su base temporal al terminar. La base `alquimia_dev` mantiene el circuito desactivado.

Estas pruebas usan el contrato SQL simulado de Auth/Storage y claims JWT de fixtures, también cuando PostgreSQL es real. **No son pruebas HTTP ni una nueva validación de GoTrue/PostgREST.** No se probaron navegador, pantallas ni dispositivos; no existen cambios de interfaz en esta entrega.

Resultados del 03/12/2026:

- Regresión completa: **562 pruebas en 59 archivos**, aprobadas; incluye 18 específicas de esta entrega.
- Script PostgreSQL real: aprobado en reconstrucción/actualización y todas las carreras indicadas; base temporal eliminada al terminar.
- Reconstrucción repetida y `dev:db:check`: correctos; 27 migraciones remotas de referencia + 3 locales de desarrollo, una clínica ficticia, 12 pacientes, cero usuarios inesperados y cero tablas públicas sin RLS. Compuerta verificada en `false` en la base de desarrollo.
- TypeScript y ESLint: aprobados.
- Se intentó `supabase db advisors` con destino explícito `127.0.0.1:55322/alquimia_dev`. No se completó: el contenedor SQL no ofrece TLS y su `pg_hba.conf` rechaza acceso desde el puente Docker incluso con TLS desactivado. No se amplió su acceso de red. Los controles directos SQL de RLS/grants/autorización sí se ejecutaron por socket interno, pero **no equivalen al informe completo de advisors**. Este análisis queda pendiente en un entorno local compatible antes de activar/desplegar.
