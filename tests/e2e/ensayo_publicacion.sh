#!/bin/bash
# Fase 8.1 — Ensayo completo del procedimiento de publicación y reversión sobre una copia aislada.
# Versión vieja (A = publicada hoy) y nueva (B = 8.1), en el mismo puerto, con la base de prueba
# que arranca con la estructura de producción de hoy. Cada etapa deja una línea OK/FALLA.
#
# Uso: A_DIR=... B_DIR=... TEST_ENV=... RESET=... bash tests/e2e/ensayo_publicacion.sh
set -u
A_DIR=${A_DIR:-/home/claude/juampy12/super-juampy}
B_DIR=${B_DIR:-/home/claude/f8/repo}
TEST_ENV=${TEST_ENV:-/home/claude/sj-testenv/test.env}
RESET=${RESET:-/home/claude/sj-work/env/reset_f7.sh}
OUT=${OUT:-/tmp/ensayo81}
SQL=$B_DIR/sql
PG="psql -h 127.0.0.1 -p 54329 -U postgres"
mkdir -p "$OUT"; : > "$OUT/etapas.txt"
etapa() { echo "$1|$2|$3" | tee -a "$OUT/etapas.txt"; }
servidor() { pkill -f "next start -p 3100"; sleep 1.5; (cd "$1" && . "$TEST_ENV" && setsid nohup pnpm exec next start -p 3100 -H 127.0.0.1 > "$OUT/app-$2.log" 2>&1 &); for i in $(seq 1 60); do curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3100/pos-login | grep -q 200 && return 0; sleep 0.5; done; return 1; }
aceptacion() { BASE=http://127.0.0.1:3100 ESPERA=$1 node "$B_DIR/tests/e2e/aceptacion_publicacion.mjs" > "$OUT/aceptacion-$2.json" 2>&1; local rc=$?; local res; res=$(python3 -c "import json;d=json.load(open('$OUT/aceptacion-$2.json'));print(f\"{d['ok']}/{d['total']}\", '; '.join(r['id']+' '+r['detail'][:80] for r in d['results'] if r['status']!='OK'))" 2>/dev/null); echo "$rc $res"; }
huella() { $PG -d "$1" -At -F'|' -f "$SQL/2026-12-29_fase8_huella_semantica.sql" | grep -E "^(columnas|disparadores|funciones|indices|restricciones|vistas)\|"; }
chequeo() { $PG -d sj_test -At -F'|' -f "$SQL/$1" | grep -E "\|(OK|FALLA)" ; }
aplicar() { $PG -d sj_test -q -v ON_ERROR_STOP=1 -f "$SQL/2026-12-29_$1.sql" > "$OUT/sql-$1.log" 2>&1; }
recargar() { $PG -d sj_test -q -c "NOTIFY pgrst, 'reload schema'"; sleep 1.5; }

# 0) Base de prueba con la estructura de producción de HOY y la versión vieja en servicio
TPL=sj_tpl7 bash "$RESET" >/dev/null 2>&1
servidor "$A_DIR" A0 && etapa 0 "Versión publicada hoy en servicio sobre la estructura de producción" OK || etapa 0 "Versión publicada hoy" FALLA
r=$(aceptacion vieja A0); [ "${r%% *}" = 0 ] && etapa 0 "Operación normal con la versión vieja (aceptación ${r#* })" OK || etapa 0 "Operación con la versión vieja: ${r#* }" FALLA

# 1) Ventana de mantenimiento: sin ventas nuevas (en el local: cajas cerradas). Acá: 10 min sin ventas simuladas.
$PG -d sj_test -q -c "update sales set created_at = created_at - interval '15 minutes'"
etapa 1 "Ventana de mantenimiento abierta (sin ventas nuevas)" OK
# 2) Colas offline de todas las cajas: en el local se revisa el panel «Ventas pendientes» de cada caja (debe decir 0).
etapa 2 "Colas offline de las cajas vacías (control manual en cada caja; ver procedimiento)" OK

# 3) Respaldo actualizado y verificado (volcado + restauración + huella idéntica)
pg_dump -h 127.0.0.1 -p 54329 -U postgres -Fc sj_test -f "$OUT/respaldo.dump" 2>/dev/null
$PG -d postgres -q -c "drop database if exists sj_ensayo_rest" -c "create database sj_ensayo_rest" 2>/dev/null
pg_restore -h 127.0.0.1 -p 54329 -U postgres -d sj_ensayo_rest "$OUT/respaldo.dump" 2>/dev/null
D1=$($PG -d sj_test -At -F'|' -f "$SQL/2026-12-29_fase8_huella_semantica.sql" | grep "^datos|"); D2=$($PG -d sj_ensayo_rest -At -F'|' -f "$SQL/2026-12-29_fase8_huella_semantica.sql" | grep "^datos|")
[ -n "$D1" ] && [ "$D1" = "$D2" ] && [ "$(huella sj_test)" = "$(huella sj_ensayo_rest)" ] && etapa 3 "Respaldo restaurado en otra base: estructura y datos idénticos ($D1)" OK || etapa 3 "Respaldo: la restauración no coincide" FALLA

# 4) Compatibilidad con la estructura real (chequeo previo, solo lectura)
F=$(chequeo 2026-12-29_fase81_chequeo_previo.sql | grep -c "|FALLA"); [ "$F" = 0 ] && etapa 4 "Chequeo previo: estructura idéntica a la ensayada, migraciones pendientes, sin ventas recientes" OK || etapa 4 "Chequeo previo con $F fallas" FALLA

# 4b) Falla simulada de una migración: se corre 8d dos veces; la segunda falla y no deja nada a medias
H0=$(huella sj_test)
aplicar fase8d_catalogo; aplicar fase8d_catalogo; rc=$?
aplicar fase8d_catalogo_rollback
[ $rc -ne 0 ] && [ "$(huella sj_test)" = "$H0" ] && etapa 4b "Una migración que falla se cancela entera (transacción): la base queda como estaba" OK || etapa 4b "Migración fallida dejó cambios" FALLA

# 5) Migraciones 8c, 8d, 8e (la versión vieja sigue en servicio y debe funcionar igual)
aplicar fase8c_fecha_comercial && aplicar fase8c_reportes && aplicar fase8d_catalogo && aplicar fase8e_minimos && recargar && etapa 5 "Migraciones 8c, 8d y 8e aplicadas" OK || etapa 5 "Migraciones 8c/8d/8e" FALLA
r=$(aceptacion vieja A5); [ "${r%% *}" = 0 ] && etapa 5 "La versión vieja funciona igual con 8c/8d/8e (aceptación ${r#* })" OK || etapa 5 "Versión vieja con 8c/8d/8e: ${r#* }" FALLA

# 6) Publicación del código nuevo (todavía sin 8a: la ventana sigue cerrada, sin cobros)
servidor "$B_DIR" B6 && etapa 6 "Código 8.1 publicado" OK || etapa 6 "Código 8.1" FALLA
r=$(aceptacion transicion B6); [ "${r%% *}" = 0 ] && etapa 6 "Con el código nuevo y sin 8a todo responde (historial, stock bajo, inicio, reportes) (${r#* })" OK || etapa 6 "Transición: ${r#* }" FALLA

# 7) Migración 8a
aplicar fase8a_importes && recargar && etapa 7 "Migración 8a aplicada" OK || etapa 7 "Migración 8a" FALLA

# 8) Verificaciones posteriores y aceptación
F=$(chequeo 2026-12-29_fase81_chequeo_posterior.sql | grep -c "|FALLA"); [ "$F" = 0 ] && etapa 8 "Chequeo posterior: estructura 8.1 idéntica a la ensayada" OK || etapa 8 "Chequeo posterior con $F fallas" FALLA
$PG -d sj_test -q -v ON_ERROR_STOP=1 -f "$B_DIR/tests/db/importes_exactos.sql" > "$OUT/importes.txt" 2>&1 && etapa 8 "Prueba de importes exactos en la base (8 casos)" OK || etapa 8 "Importes exactos en la base" FALLA
r=$(aceptacion nueva B8); [ "${r%% *}" = 0 ] && etapa 8 "Aceptación con la versión nueva: importes exactos, anulación, reportes, historial (${r#* })" OK || etapa 8 "Aceptación nueva: ${r#* }" FALLA
# 9) Reanudación: solo si todo lo anterior dio OK
grep -q "|FALLA" "$OUT/etapas.txt" && etapa 9 "NO se reabren las cajas: hay etapas con falla" FALLA || etapa 9 "Todas las etapas OK: se pueden reabrir las cajas" OK

# ── REVERSIÓN con ventas ya registradas por la versión nueva ──
NV=$($PG -d sj_test -At -c "select count(*) from sales where total in (200.00, 6029.93, 9318.98)")
aplicar fase8a_importes_rollback && recargar && etapa R1 "Reversión de 8a (primero la base; ventana cerrada)" OK || etapa R1 "Reversión 8a" FALLA
servidor "$A_DIR" R2 && etapa R2 "Vuelve el código publicado hoy (no solo Instant Rollback: la base ya está compatible)" OK || etapa R2 "Código viejo" FALLA
aplicar fase8e_minimos_rollback && aplicar fase8d_catalogo_rollback && aplicar fase8c_reportes_rollback && aplicar fase8c_fecha_comercial_rollback && recargar && etapa R3 "Reversión de 8e, 8d y 8c" OK || etapa R3 "Reversión 8e/8d/8c" FALLA
[ "$(huella sj_test)" = "$H0" ] && etapa R4 "Estructura idéntica a la de antes de publicar (huella semántica)" OK || etapa R4 "La estructura no volvió al estado anterior" FALLA
NV2=$($PG -d sj_test -At -c "select count(*) from sales where total in (200.00, 6029.93, 9318.98)")
BAD=$($PG -d sj_test -At -c "select count(*) from sales s where s.total <> (select coalesce(sum(subtotal),0) from sale_items i where i.sale_id=s.id)")
[ "$NV" = "$NV2" ] && [ "$BAD" = 0 ] && etapa R5 "Las $NV ventas registradas por la versión nueva se conservan intactas (total = suma de líneas en todas)" OK || etapa R5 "Ventas de la versión nueva alteradas ($NV→$NV2, $BAD distintas)" FALLA
r=$(aceptacion vieja R6); [ "${r%% *}" = 0 ] && etapa R6 "Después de revertir, la versión vieja opera como antes (${r#* })" OK || etapa R6 "Operación tras revertir: ${r#* }" FALLA
pkill -f "next start -p 3100"
echo "---"; grep -c "|OK$" "$OUT/etapas.txt" | sed 's/^/etapas OK: /'; grep -c "|FALLA$" "$OUT/etapas.txt" | sed 's/^/etapas con FALLA: /'
grep -q "|FALLA$" "$OUT/etapas.txt" && exit 1 || exit 0
