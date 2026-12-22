# Respaldo para Leo - 22 de diciembre de 2026

Esta rama es un respaldo de trabajo local para revision, no una integracion final ni autorizacion de uso clinico. El arbol original `CRMalquimiadental-integracion` conserva el merge abierto: HEAD `0b729596fb2e188cf6baca39abdcebef89387173`, MERGE_HEAD `3e239683834f669dd4302a9d719d1c312e664850`. No completar ese merge ni reescribir el respaldo.

## Recuperacion

En un clon con acceso a GitHub:

```bash
git fetch origin respaldo/integracion-formulario-20261222
git switch -c revision-respaldo-leo origin/respaldo/integracion-formulario-20261222
```

El commit de esta rama contiene el estado final de archivos seguidos y no seguidos del arbol aislado, incluidos los archivos del merge abierto. `docs/respaldo-merge-local/indice.patch.gz` y `trabajo.patch.gz` registran respectivamente el indice y los cambios no preparados originales; `estado.txt` lista el estado original. Son evidencia para inspeccionar diferencias entre etapas: no aplicar a ciegas sobre el snapshot, que ya contiene el resultado de trabajo. Las configuraciones privadas, dependencias, bases, contenedores y artefactos ignorados no estan incluidos. `vercel.json` se agrego solo en este respaldo para impedir despliegue Git automatico de esta rama; revisar y retirar esa excepcion antes de integrarla a otra rama.

## Estado y limites

- La rama comun remota observada el 22/12/2026 era `5d132cde0645f54ab48655852062121ca2b49a64`, posterior al MERGE_HEAD local. Comparar antes de integrar; no hacer merge por el solo hecho de recuperar esta rama.
- CRMdoc respondio activo en lectura: 30 migraciones. Las 27 de la linea base coinciden; las tres adicionales son `20261204000000_whatsapp_bot`, `20261208000000_bot_sin_tratamiento` y `20261208010000_panel_agente`. No figura `20261204000001`. La version local `20261204000001_unified_care_start.sql` sigue PROVISIONAL: revisar todos los entornos persistentes y el orden completo antes de aprobar o aplicar; no reparar historiales sin evidencia.
- La compuerta clinica y el formulario local deben continuar apagados por defecto. No activar nuevas funciones en CRMdoc, publicar ni cargar pacientes reales. El formulario y su aceptacion tienen fixtures ficticios y contenido clinico/juridico no aprobado.
- La ultima regresion general local paso 81 archivos/748 pruebas. Se probaron PostgreSQL, Auth, HTTP y Storage reales en stacks ficticios; recorrido completo y editor con dos pestanas reales en Chrome y Firefox. Son pruebas de desarrollo, no validacion clinica ni certificacion de produccion. Ver `docs/validacion-local-tarea-11.md` y `docs/progreso-trabajo-autonomo.md`.
- Siguen pendientes validacion medica y juridica, retencion y antiabuso, dispositivos fisicos, conciliacion de adjuntos huerfanos, revision global de bloqueos y pruebas de entorno definitivo. El arranque frio de `next dev` puede recargar el formulario y no paso; la compilacion local de produccion si paso el recorrido documentado. `scripts/.autonomo-test-intake-http.mjs` contiene reset: no ejecutarlo sobre stacks existentes.
- La version actualmente desplegada y la aptitud de uso clinico no quedaron verificadas por este respaldo. No se debe deducir seguridad del estado activo de CRMdoc ni de la rama comun.
