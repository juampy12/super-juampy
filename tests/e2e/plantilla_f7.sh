#!/bin/bash
# Plantilla de la base de regresión con la ESTRUCTURA REAL de producción
# (copia fiel restaurada del respaldo, $ORIGEN: mismos disparadores, restricciones y funciones),
# vaciada de datos. sj_tpl7 = con la corrección 7A; sj_tpl7_sin7a = sin ella.
set -e
R=$(cd "$(dirname "$0")/../.." && pwd)
ORIGEN=${ORIGEN:-sj_respaldo7}  # copia restaurada del respaldo de producción
P="psql -h 127.0.0.1 -p 54329 -U postgres -q -v ON_ERROR_STOP=1"
for db in sj_tpl7_sin7a sj_tpl7; do
  $P -d postgres -c "drop database if exists $db" -c "create database $db template $ORIGEN"
  $P -d $db -c "DO \$\$ DECLARE t text; BEGIN SELECT string_agg(format('public.%I', relname), ', ') INTO t FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p'); EXECUTE 'TRUNCATE ' || t || ' RESTART IDENTITY CASCADE'; END \$\$;"
done
$P -d sj_tpl7 -f $R/sql/2026-12-28_retiro_disparador_stock_fase7a.sql
for f in $R/sql/2026-12-28_balanza_fase7b.sql; do [ -f "$f" ] && $P -d sj_tpl7 -f "$f"; done
echo "plantillas listas"
