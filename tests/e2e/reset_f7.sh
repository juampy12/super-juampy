#!/bin/bash
# Base de regresión sj_test = estructura real de producción + datos sintéticos.
# SIN7A=1 usa la plantilla sin la corrección (para demostrar que la regresión detecta el error).
set -e
E=$(cd "$(dirname "$0")" && pwd)
TPL=sj_tpl7; [ -n "${SIN7A:-}" ] && TPL=sj_tpl7_sin7a
PSQL="psql -h 127.0.0.1 -p 54329 -U postgres -q"
$PSQL -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('sj_test','$TPL') and pid<>pg_backend_pid()" >/dev/null
$PSQL -d postgres -c "drop database if exists sj_test" -c "create database sj_test template $TPL"
$PSQL -d sj_test -v ON_ERROR_STOP=1 -f $E/datos_sinteticos.sql >/dev/null
# Igual que producción: el umbral general de caja (lo crea la 2.2b) y la carga
# inicial de stock como movimiento con delta y SIN qty_delta.
$PSQL -d sj_test -v ON_ERROR_STOP=1 -c "INSERT INTO cash_risk_settings (store_id, medio_threshold, alto_threshold) VALUES (NULL, 500, 2000)" \
  -c "INSERT INTO stock_movements (store_id, product_id, qty, delta, reason, created_at) SELECT store_id, product_id, stock, stock, 'initial_load_100', now() - interval '30 days' FROM product_stocks" >/dev/null
$PSQL -d sj_test -c "NOTIFY pgrst, 'reload schema'"
. "${TEST_ENV:?Definí TEST_ENV con la ruta del .env de pruebas LOCAL}"
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:54321/rest/v1/stores?select=id&limit=1" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY")
  [ "$code" = "200" ] && break; sleep 0.5
done
curl -s -o /dev/null -X POST "http://127.0.0.1:54321/rest/v1/rpc/verify_employee_pin" -H "content-type: application/json" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -d '{"p_code":"x","p_pin":"x"}'
echo "reset f7 OK ($TPL, PostgREST $code)"
