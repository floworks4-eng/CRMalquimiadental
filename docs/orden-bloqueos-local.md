# Revisión local del orden de bloqueos

Esta revisión se refiere exclusivamente al árbol de integración y a bases ficticias. No demuestra ausencia global de interbloqueos ni autoriza activar la compuerta. El merge sigue abierto y `20261204000001` es provisional hasta contrastar CRMdoc.

| Operación | Bloqueos relevantes observados en el código |
| --- | --- |
| Editor, guardado, resolución y adjuntos | Compuerta en modo compartido; membresía compartida; paciente, cita, atención y sesión; después editor y, si aplica, reserva del adjunto. |
| Inicio unificado | Compuerta; paciente; cita; membresía compartida; atención/sesión; para cita cotizada, propuesta y tratamiento del plan. |
| Recepción y revisión del formulario | Paciente; cita; solicitud; membresía compartida; después declaración o revisión según operación. |
| Reserva y revisión de seguimiento | Compuerta; paciente; propuesta; membresía compartida. La conciliación del precio también bloquea cita, atención y tratamiento del plan. |
| Cierre financiero | Compuerta; paciente; cita; atención; después los recursos necesarios para recibo, plan, factura e inventario. Los insumos se procesan por identificador y los lotes por vencimiento, recepción e identificador. |
| Rutas antiguas | Con la compuerta apagada, las entradas protegidas toman bloqueo compartido de configuración; la activación espera su transacción. Las guardas rechazan las escrituras tardías cuando está activa. |

Las consultas previas de contexto y las claves foráneas pueden tomar bloqueos adicionales; esta tabla no es una lista exhaustiva de todos los bloqueos internos de PostgreSQL. Las operaciones de membresía aparecen en distinto lugar: `lock_context` la bloquea antes del paciente, mientras revisión/seguimiento lo hacen después. Los bloqueos compartidos son compatibles entre sí, pero no debe deducirse de ello una prueba universal sobre cambios administrativos o cargas externas.

Pruebas ejecutadas con conexiones PostgreSQL independientes y datos ficticios:

- Guardado contra abandono, ambos órdenes; guardado contra cierre; resolución contra cierre; repetición de recibos y rechazo de escritura tardía.
- Reserva de adjunto contra resolución, y finalización contra abandono, en ambos órdenes. El estado pendiente bloquea la resolución; el resultado confirmado se repite sin duplicar.
- Revisión, corrección e inicio; revisión de cotización contra reserva; conciliación contra cierre; y dos reservas del mismo horario.
- Una transacción con membresía compartida y otra con paciente exclusivo, junto con una actualización concurrente de membresía: el escenario instrumentado completó sin interbloqueo. Es una simulación de esos órdenes, no una prueba de todos los caminos.
- La desactivación de la membresía esperó una operación real de registro del editor; después de confirmar la desactivación, el acceso siguiente se rechazó. La membresía se restauró solo en la base temporal.
- Dos pacientes cerraron simultáneamente con un insumo compartido: se consumieron tres unidades disponibles, se registró un faltante de una unidad, se generó una factura por atención y ningún lote quedó negativo.
- La activación de la compuerta esperó escrituras, inicio y cierre antiguos en curso; se observó el bloqueo en `pg_stat_activity` antes de liberar cada transacción.

Pendiente antes de activar: auditar cambios simultáneos de catálogo, plan, inventario y membresías por todas las rutas administrativas; revisar bloqueos por índices, claves foráneas y triggers; ampliar escenarios de carga y cancelación de adjuntos; y repetir en el entorno definitivo cuando exista autorización y se haya comprobado el historial remoto. No tratar estas pruebas como certificación de ausencia de interbloqueos.
