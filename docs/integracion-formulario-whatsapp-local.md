# Integración local de formulario y WhatsApp

Integración provisional, sin commit de merge ni publicación. El respaldo original permanece en `0b729596fb2e188cf6baca39abdcebef89387173`. La base común examinada es `3e239683834f669dd4302a9d719d1c312e664850`.

## Colisión y alcance

La versión `20261204000000` identificaba tanto `whatsapp_bot` como `unified_care_start`. La migración clínica se probó, según los informes de esta rama, en bases locales ficticias; no se ha demostrado su historial en todos los entornos. El contenedor local clínico previo está detenido y utilizaba almacenamiento temporal. La base HTTP local existente registra 27 migraciones históricas y las dos de recepción, sin ninguna de las versiones en conflicto. CRMdoc estaba inactivo y su historial no pudo verificarse.

**La versión `20261204000001` es provisional y no está autorizada para despliegue ni merge hasta verificar los historiales remotos.** Solo en esta integración se conserva `20261204000000_whatsapp_bot.sql` y se cambia el nombre de la clínica a `20261204000001_unified_care_start.sql`, entre el bot y `20261204010000_start_review_provenance.sql`. El baseline de desarrollo incluye también las tres migraciones del bot. La versión original se conserva en el commit de respaldo. No se ha reparado ni alterado ningún historial existente; antes del merge o despliegue hay que comparar CRMdoc y cualquier otro entorno persistente. Si alguno registró la clínica con la versión anterior, diseñar una reconciliación explícita para ese entorno antes de aplicar migraciones.

## Verificación local

En un contenedor PostgreSQL 17.6 nuevo, sin puerto publicado y con almacenamiento temporal, se reconstruyeron 39 migraciones con historial de versiones único y se comprobó `clinical_private.runtime.enabled=false`. Una segunda base nueva se actualizó desde las 29 migraciones anteriores con datos ficticios; se verificó la conservación del número de pacientes ficticios y de las 39 versiones, con compuerta desactivada. Esto no compara exhaustivamente todos los registros históricos.

Las copias de los cuatro scripts de carreras apuntaron exclusivamente al contenedor nuevo: pasaron recepción, actualización con registros y permisos previos, idempotencia, revisiones simultáneas, editores, pérdida de respuesta, inicio y corrección concurrentes, cierre y rollback de caja e inventario. Estas pruebas usan identidades simuladas por SQL y activan la compuerta exclusivamente en sus bases de prueba efímeras.

Se probó el proxy combinado con las rutas públicas exactas de formulario, el bot y las rutas privadas; las pruebas de proxy, recepción y API del bot pasaron. La autenticación del bot sigue en su handler y la recepción sigue restringida a loopback y desactivada por defecto. El stack HTTP anterior y los contenedores existentes no se han reiniciado ni borrado.

La regresión seleccionada posterior al cambio aprobó 125 pruebas en 10 archivos. La prueba HTTP completa aprobó sus 14 bloques en un stack nuevo `alquimia_integ_261219`, con Auth, PostgREST, PostgreSQL y Next reales y datos ficticios. Cubre envío doble, acuse perdido, permisos, validación, cancelación/regeneración, corrección, carreras, vencimiento, rollback, límites y privacidad de logs. Se verificaron 39 migraciones y compuerta `false` en esa base. El primer intento con Turbopack no encontró Next debido al enlace de dependencias fuera del worktree; se repitió con webpack solo en la copia temporal de prueba, sin cambiar la configuración del proyecto. Esta prueba HTTP no cubre la experiencia clínica en dos pestañas ni completa la tarea 6.

Pendiente: verificar el historial real de CRMdoc y demás entornos persistentes, resolver cualquier diferencia antes del merge, y completar la tarea 6 y sus pruebas de navegador antes de activar el circuito clínico.
