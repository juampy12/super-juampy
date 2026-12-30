# Pruebas de integridad (fase 7)

Se crearon después de que una venta real fallara en producción por dos disparadores
viejos de `stock_movements` que no estaban en la base de pruebas. Desde entonces **la
regresión corre sobre la estructura REAL de producción** (mismos disparadores,
restricciones y funciones), vaciada y cargada con datos sintéticos.

## Qué hay

| Archivo | Qué prueba |
|---|---|
| `db/integridad_stock_ventas.sql` | 16 casos en base: venta, anulación, faltante, ajuste, carga rápida, doble envío; stock = suma de movimientos. Corre en `BEGIN … ROLLBACK`, no deja nada. |
| `e2e/ventas-de-punta-a-punta.mjs` | 43 casos API → base: jornada en 4 cajas de 2 sucursales y cruce de cada venta con stock, movimientos, caja, medios de pago, historial y reportes; balanza (PLU, carga rápida, online/offline); cajas/sucursales inactivas; empleados desactivados. |
| `e2e/plantilla_f7.sh` | Arma las plantillas desde una copia restaurada del respaldo de producción (`ORIGEN`). |
| `e2e/reset_f7.sh` | Recrea `sj_test` desde la plantilla y carga `datos_sinteticos.sql`. `SIN7A=1` usa la plantilla **sin** la corrección: la regresión tiene que fallar. |

## Cómo se corre (solo en el entorno local aislado, nunca contra producción)

```bash
ORIGEN=sj_respaldo7 bash tests/e2e/plantilla_f7.sh      # una vez por respaldo nuevo
TEST_ENV=/ruta/test.env bash tests/e2e/reset_f7.sh
psql -h 127.0.0.1 -p 54329 -U postgres -d sj_test -f tests/db/integridad_stock_ventas.sql
BASE=http://127.0.0.1:3100 node tests/e2e/ventas-de-punta-a-punta.mjs
```

La prueba de base también se puede correr en el editor SQL de Supabase **después de cada
migración, con autorización**: inserta datos de prueba dentro de una transacción y termina en
ROLLBACK, así que no queda nada (solo avanzan contadores de secuencias). Si dice `FALLA`, revertir.

## Regla

Toda migración nueva se prueba primero sobre una plantilla recién sacada del respaldo
vigente de producción, no sobre un esquema armado a mano.

## Fase 8.1 — importes exactos, publicación y PWA

| Archivo | Qué prueba |
|---|---|
| `db/importes_exactos.sql` | 8 casos en base: 7 y 11 galletitas con la 2da al 50% al centavo exacto; un total con un centavo de diferencia se rechaza; 3x2 = $200,00; un UPDATE sin cambios no reescribe el importe; bonificación completa; diferencia offline de un centavo queda para revisión; total = suma de líneas. `BEGIN … ROLLBACK`. |
| `db/alcance_importes_exactos.sql` | 13 casos: `sj.exact_sale_subtotal` solo está activo DURANTE `pos_confirm_sale` (como `service_role`): no queda activo después de una venta, una repetición, un rechazo, una venta inválida ni un error a mitad; una línea cargada por otro camino se recalcula; se restaura el valor previo de quien llama; no pasa a la transacción siguiente de la misma conexión. Incluye un control del mecanismo de reversión de bloques. |
| `money/alcance_concurrente.mjs` | Miles de peticiones concurrentes por PostgREST (authenticator → service_role, pool reutilizado): ventas, repeticiones, rechazos por un centavo y ventas inválidas mezcladas con sondas en otras transacciones de las mismas conexiones; el parámetro nunca aparece activo y las líneas ajenas se recalculan. |
| `money/barrido_catalogo.mjs` | Todos los precios reales × 2da unidad (13 %), nxm (4), porcentaje (13) y cantidades, contra PostgreSQL. `--antes` muestra la fórmula de coma flotante de la fase 8. |
| `money/carritos_api.mjs` | Carritos reproducibles (`N`, `SEED`) por la API real en 4 cajas: promociones, pesables, etiquetas de balanza, efectivo/vuelto/débito/MP/mixto y anulaciones. Cruza cada venta con líneas, pago, stock, cierres de caja y reportes. |
| `e2e/pwa_actualizacion.cjs` | Actualización real de la PWA entre dos builds (publicada → 8.1) con ventas offline pendientes de la versión vieja. |
| `e2e/aceptacion_publicacion.mjs` | Aceptación después de cada etapa (`ESPERA=vieja|transicion|nueva`). |
| `e2e/ensayo_publicacion.sh` | Ensayo completo de publicación y reversión con las dos versiones. |
| `../sql/2026-12-29_fase8_huella_semantica.sql` | Huella de la base que ignora finales de línea CRLF (para verificar reversiones). |
| `../sql/2026-12-29_fase81_chequeo_previo.sql` / `_posterior.sql` | Chequeos solo lectura antes de migrar y antes de reabrir las cajas. |
