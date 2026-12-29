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
