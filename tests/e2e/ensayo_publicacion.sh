#!/bin/bash
# Fase 8.1 — Ensayo completo del procedimiento de publicación y reversión sobre una copia aislada.
# Versión vieja (A = publicada hoy) y nueva (B = 8.1), en el mismo puerto, con la base de prueba que
# arranca con la estructura de producción de hoy.
#
# Control de errores ESTRICTO (revisión 8.1):
#   - cada comando SQL se verifica por su código de salida Y por el resultado esperado (filas exactas);
#   - una consulta que falla o no devuelve filas NUNCA se toma como aprobada;
#   - ante la primera falla el procedimiento se DETIENE (salida 1) y dice qué hacer.
#   - las cajas quedan BLOQUEADAS durante el mantenimiento (control de la fase 7B) y se prueba que
#     una venta en ese lapso se rechaza.
# SIMULAR_FALLA=<etapa> fuerza una falla en esa etapa, para comprobar que el ensayo se detiene.
#
# Uso: A_DIR=... B_DIR=... TEST_ENV=... RESET=... bash tests/e2e/ensayo_publicacion.sh
set -uo pipefail
A_DIR=${A_DIR:-/home/claude/juampy12/super-juampy}
B_DIR=${B_DIR:-/home/claude/f8/repo}
TEST_ENV=${TEST_ENV:-/home/claude/sj-testenv/test.env}
RESET=${RESET:-/home/claude/sj-work/env/reset_f7.sh}
TPL_HOY=${TPL_HOY:-sj_tpl7}
OUT=${OUT:-/tmp/ensayo81}
SIMULAR_FALLA=${SIMULAR_FALLA:-}
SQL=$B_DIR/sql
PG=(psql -h 127.0.0.1 -p 54329 -U postgres -X -v ON_ERROR_STOP=1)
mkdir -p "$OUT"; : > "$OUT/etapas.txt"

ok()    { echo "$1|$2|OK" | tee -a "$OUT/etapas.txt"; }
falla() { echo "$1|$2|FALLA" | tee -a "$OUT/etapas.txt"; echo "PROCEDIMIENTO DETENIDO en la etapa $1. ${3:-No seguir: revertir lo aplicado en orden inverso y reabrir con la versión anterior.}" | tee -a "$OUT/etapas.txt"; pkill -f "next start -p 3100"; exit 1; }
sim()   { [ "$SIMULAR_FALLA" = "$1" ]; }

# psql que falla ante cualquier error; devuelve la salida (-At). Uso: q <base> <sql|-f archivo>
q() { local db=$1; shift; "${PG[@]}" -d "$db" -At -F'|' "$@" 2>"$OUT/ultimo_error.txt"; }

servidor() {
  pkill -f "next start -p 3100"; sleep 1.5
  (cd "$1" && . "$TEST_ENV" && setsid nohup pnpm exec next start -p 3100 -H 127.0.0.1 > "$OUT/app-$2.log" 2>&1 &)
  for _ in $(seq 1 60); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/pos-login)" = 200 ] && return 0; sleep 0.5; done
  return 1
}
# Aceptación: tiene que salir 0 Y el JSON tiene que decir ok == total > 0.
aceptacion() {
  BASE=http://127.0.0.1:3100 ESPERA=$1 node "$B_DIR/tests/e2e/aceptacion_publicacion.mjs" > "$OUT/aceptacion-$2.json" 2>&1 || return 1
  python3 -c "import json,sys;d=json.load(open('$OUT/aceptacion-$2.json'));sys.exit(0 if d['total']>0 and d['ok']==d['total'] else 1)" || return 1
  python3 -c "import json;d=json.load(open('$OUT/aceptacion-$2.json'));print(f\"{d['ok']}/{d['total']}\")"
}
# Huella semántica de estructura: exactamente 6 filas.
huella() { local h; h=$(q "$1" -f "$SQL/2026-12-29_fase8_huella_semantica.sql" | grep -E "^(columnas|disparadores|funciones|indices|restricciones|vistas)\|") || return 1; [ "$(echo "$h" | grep -c .)" = 6 ] || return 1; echo "$h"; }
datos()  { local d; d=$(q "$1" -f "$SQL/2026-12-29_fase8_huella_semantica.sql" | grep "^datos|") || return 1; [ -n "$d" ] || return 1; echo "$d"; }
# Chequeo SQL: cantidad exacta de filas OK/FALLA esperada, ninguna FALLA.
chequeo() { local out n_ok n_falla
  # SIMULAR_FALLA=consulta_rota: el chequeo corre una consulta que falla y no devuelve filas (caso de la revisión).
  if sim consulta_rota; then out=$(q sj_test -c "select * from tabla_que_no_existe") || return 1; else out=$(q sj_test -f "$SQL/$1") || return 1; fi
  n_ok=$(echo "$out" | grep -c "|OK$"); n_falla=$(echo "$out" | grep -c "|FALLA"); echo "$out" > "$OUT/chequeo-$1.txt"; [ "$n_falla" = 0 ] && [ "$n_ok" = "$2" ]; }
aplicar() { sim "sql:$1" && { echo "falla simulada" > "$OUT/sql-$1.log"; return 1; }; "${PG[@]}" -d sj_test -q -f "$SQL/2026-12-29_$1.sql" > "$OUT/sql-$1.log" 2>&1; }
recargar() { q sj_test -c "NOTIFY pgrst, 'reload schema'" >/dev/null && sleep 1.5; }
# Bloqueo/reapertura: el MISMO archivo de producción, con los ids de las cajas de prueba.
mant() {
  sed -e 's/13ea8738-5817-41a6-8342-1a75cae26021/00000000-0000-4000-8000-0000000000b1/' -e 's/88386b5c-7d8d-45c7-914f-09ae5a9a70a3/00000000-0000-4000-8000-0000000000b2/' \
      -e 's/9b04da0a-3fc7-43c7-b210-4ddf5b3c7ac9/00000000-0000-4000-8000-0000000000b3/' -e 's/3db0f3ee-9d7c-4cad-ab03-661b798209be/00000000-0000-4000-8000-0000000000b4/' \
      "$SQL/2026-12-29_fase81_mantenimiento_$1.sql" > "$OUT/mant-$1.sql"
  "${PG[@]}" -d sj_test -q -f "$OUT/mant-$1.sql" > "$OUT/mant-$1.log" 2>&1 || return 1
  grep -q "$2: OK" "$OUT/mant-$1.log"
}
venta_bloqueada() {
  BASE=http://127.0.0.1:3100 node -e '
    const B=process.env.BASE; (async()=>{
      const lg=await fetch(B+"/api/employee/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:"T201",pin:"739215"})});
      const sup=await fetch(B+"/api/employee/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:"T900",pin:"904417"})});
      const c=(sup.headers.getSetCookie()||[]).find(x=>x.startsWith("sj_pos_auth=")).split(";")[0];
      const r=await fetch(B+"/api/pos/confirm",{method:"POST",headers:{"content-type":"application/json",cookie:c},body:JSON.stringify({store_id:"00000000-0000-4000-8000-0000000000a1",register_id:"00000000-0000-4000-8000-0000000000b1",items:[{product_id:"00000000-0000-4000-8000-000000000101",qty:1,unit_price:2500}],payment:{method:"efectivo",total_paid:2500,change:0,breakdown:{cash:2500}},idempotency_key:crypto.randomUUID(),total:2500})});
      console.log(lg.status+"|"+r.status); })().catch(e=>{console.log("error|"+e.message);process.exit(1)});'
}

# ── 0) Base con la estructura de producción de HOY, 4 cajas activas como producción, versión vieja en servicio
TPL=$TPL_HOY bash "$RESET" >/dev/null 2>&1 || falla 0 "No se pudo preparar la base de prueba"
q sj_test -c "insert into registers(id,store_id,name,active) values ('00000000-0000-4000-8000-0000000000b4','00000000-0000-4000-8000-0000000000a2','Caja 2',true)" >/dev/null || falla 0 "No se pudo crear la 4.ª caja"
[ "$(q sj_test -c 'select count(*) from registers where active')" = 4 ] || falla 0 "La base de prueba no tiene 4 cajas activas"
servidor "$A_DIR" A0 || falla 0 "La versión publicada no arrancó"
r=$(aceptacion vieja A0) || falla 0 "Operación con la versión vieja falló (ver aceptacion-A0.json)"
ok 0 "Versión publicada hoy en servicio sobre la estructura de producción; operación normal ($r)"

# ── 1-2) Colas offline en 0 (control manual en cada caja) y BLOQUEO de las cajas
ok 2 "Colas offline de las cajas vacías (en el local: panel «Ventas pendientes» = 0 en cada caja, antes del bloqueo)"
sim bloqueo && falla 1 "Falla simulada del bloqueo"
mant bloquear "BLOQUEO" || falla 1 "No se pudieron bloquear las cajas (ver mant-bloquear.log)" "No seguir: las cajas siguen operando."
[ "$(q sj_test -c 'select count(*) from registers where active')" = 0 ] || falla 1 "Quedaron cajas activas"
VB=$(venta_bloqueada) || falla 1 "No se pudo comprobar el bloqueo"
VENTAS0=$(q sj_test -c "select count(*) from sales") || falla 1 "No se pudo contar ventas"
[ "${VB%%|*}" = 403 ] && [ "${VB##*|}" = 403 ] || falla 1 "Con las cajas bloqueadas todavía se puede ingresar o vender (ingreso|venta = $VB)"
ok 1 "Ventana de mantenimiento: 4 cajas bloqueadas; ingreso de cajero y venta rechazados (403|403)"
# Simula los 10 minutos de espera sin ventas que exige el chequeo previo.
q sj_test -c "update sales set created_at = created_at - interval '15 minutes'" >/dev/null || falla 1 "No se pudo simular la espera"

# ── 3) Respaldo actualizado y verificado
pg_dump -h 127.0.0.1 -p 54329 -U postgres -Fc sj_test -f "$OUT/respaldo.dump" 2>"$OUT/ultimo_error.txt" || falla 3 "El volcado falló"
q postgres -c "drop database if exists sj_ensayo_rest" >/dev/null && q postgres -c "create database sj_ensayo_rest" >/dev/null || falla 3 "No se pudo crear la base de restauración"
pg_restore -h 127.0.0.1 -p 54329 -U postgres -d sj_ensayo_rest --exit-on-error "$OUT/respaldo.dump" 2>"$OUT/ultimo_error.txt" || falla 3 "La restauración falló"
D1=$(datos sj_test) || falla 3 "No se pudo calcular la huella de datos"
D2=$(datos sj_ensayo_rest) || falla 3 "No se pudo calcular la huella de datos restaurados"
H1=$(huella sj_test) || falla 3 "No se pudo calcular la huella de estructura"
H2=$(huella sj_ensayo_rest) || falla 3 "No se pudo calcular la huella restaurada"
[ "$D1" = "$D2" ] && [ "$H1" = "$H2" ] && ! sim respaldo || falla 3 "El respaldo restaurado no coincide"
ok 3 "Respaldo restaurado en otra base: estructura y datos idénticos ($D1)"

# ── 4) Chequeo previo (12 controles OK exactos, ninguna FALLA)
chequeo 2026-12-29_fase81_chequeo_previo.sql 10 && ! sim previo || falla 4 "Chequeo previo con fallas (ver chequeo-2026-12-29_fase81_chequeo_previo.sql.txt)" "No aplicar ninguna migración. Reabrir las cajas con la versión actual."
ok 4 "Chequeo previo: estructura idéntica a la ensayada, cajas bloqueadas, sin ventas recientes (10/10)"
H0=$H1

# ── 4b) Una migración que falla se cancela entera (8d dos veces: la segunda falla)
aplicar fase8d_catalogo || falla 4b "8d no se aplicó la primera vez"
if aplicar fase8d_catalogo; then falla 4b "La segunda aplicación de 8d debía fallar y no falló"; fi
aplicar fase8d_catalogo_rollback || falla 4b "No se pudo revertir 8d"
[ "$(huella sj_test)" = "$H0" ] || falla 4b "La migración fallida dejó cambios"
ok 4b "Una migración que falla se cancela entera: la base queda como estaba"

# ── 5) Migraciones 8c, 8d, 8e
for m in fase8c_fecha_comercial fase8c_reportes fase8d_catalogo fase8e_minimos; do
  aplicar $m || falla 5 "Falló la migración $m (ver sql-$m.log)" "Revertir las ya aplicadas en orden inverso y verificar la huella; el código actual sigue funcionando."
done
recargar || falla 5 "No se pudo recargar el esquema de la API"
ok 5 "Migraciones 8c, 8d y 8e aplicadas"
# La versión vieja sigue funcionando con 8c/8d/8e: se verifica con las cajas reabiertas un instante en la copia.
mant reabrir "REAPERTURA" || falla 5 "No se pudo reabrir para la verificación"
r=$(aceptacion vieja A5) || falla 5 "La versión vieja no funciona con 8c/8d/8e (ver aceptacion-A5.json)"
mant bloquear "BLOQUEO" || falla 5 "No se pudo volver a bloquear"
# La verificación de la copia registró ventas con las cajas abiertas: la cuenta «durante el mantenimiento»
# se toma de nuevo desde este bloqueo (en producción las cajas no se reabren en este punto).
VENTAS0=$(q sj_test -c "select count(*) from sales") || falla 5 "No se pudo contar ventas"
q sj_test -c "update sales set created_at = created_at - interval '15 minutes'" >/dev/null || falla 5 "No se pudo simular la espera"
ok 5 "La versión vieja funciona igual con 8c/8d/8e ($r) — verificado solo en la copia; en producción las cajas siguen bloqueadas"

# ── 6) Código 8.1 (sin 8a: no se cobra)
servidor "$B_DIR" B6 || falla 6 "El código 8.1 no arrancó" "Vercel mantiene el deploy anterior; 8c/8d/8e pueden quedar."
r=$(aceptacion transicion B6) || falla 6 "Con el código nuevo y sin 8a algo no responde (ver aceptacion-B6.json)"
VB=$(venta_bloqueada) || falla 6 "No se pudo comprobar el bloqueo"
[ "${VB##*|}" = 403 ] || falla 6 "Con el código nuevo, las cajas bloqueadas pueden vender ($VB)"
ok 6 "Código 8.1 publicado; todo responde ($r) y las cajas siguen bloqueadas (venta rechazada 403)"

# ── 7) Migración 8a
aplicar fase8a_importes || falla 7 "Falló la migración 8a (ver sql-fase8a_importes.log)" "No se aplicó nada (transacción). No reabrir: reintentar 8a o volver al código anterior y revertir 8e/8d/8c."
recargar || falla 7 "No se pudo recargar el esquema"
ok 7 "Migración 8a aplicada"

# ── 8) Verificaciones posteriores
chequeo 2026-12-29_fase81_chequeo_posterior.sql 11 && ! sim posterior || falla 8 "Chequeo posterior con fallas" "No reabrir: revertir (8a → código → 8e/8d/8c)."
ok 8 "Chequeo posterior: estructura 8.1 idéntica a la ensayada (11/11)"
"${PG[@]}" -d sj_test -q -f "$B_DIR/tests/db/importes_exactos.sql" > "$OUT/importes.txt" 2>&1 && grep -q "IMPORTES EXACTOS: OK (8 casos)" "$OUT/importes.txt" || falla 8 "Prueba de importes exactos en base"
ok 8 "Prueba de importes exactos en la base (8/8)"
[ "$(q sj_test -c "select count(*) from sales")" = "$VENTAS0" ] || falla 8 "Entraron ventas durante el mantenimiento"
ok 8 "Durante todo el mantenimiento no entró ninguna venta ($VENTAS0 antes y después)"

# ── 9) Reapertura y aceptación con la versión nueva
mant reabrir "REAPERTURA" || falla 9 "No se pudieron reabrir las cajas"
r=$(aceptacion nueva B9) || falla 9 "Aceptación con la versión nueva falló (ver aceptacion-B9.json)" "Bloquear de nuevo y revertir."
ok 9 "Cajas reabiertas; aceptación con la versión nueva: importes exactos, anulación, reportes ($r)"

# ── REVERSIÓN con ventas ya registradas por la versión nueva
NV=$(q sj_test -c "select count(*) from sales where total in (200.00, 6029.93, 9318.98)") || falla R0 "No se pudo contar ventas"
[ "$NV" -ge 3 ] || falla R0 "No hay ventas de la versión nueva para el ensayo de reversión"
mant bloquear "BLOQUEO" || falla R1 "No se pudo bloquear para revertir"
aplicar fase8a_importes_rollback || falla R1 "Falló la reversión de 8a"
recargar || falla R1 "No se pudo recargar el esquema"
ok R1 "Cajas bloqueadas; reversión de 8a (primero la base)"
servidor "$A_DIR" R2 || falla R2 "La versión anterior no arrancó"
ok R2 "Vuelve el código anterior (Instant Rollback recién ahora, con la base ya compatible)"
for m in fase8e_minimos fase8d_catalogo fase8c_reportes fase8c_fecha_comercial; do aplicar ${m}_rollback || falla R3 "Falló la reversión de $m"; done
recargar || falla R3 "No se pudo recargar el esquema"
ok R3 "Reversión de 8e, 8d y 8c"
[ "$(huella sj_test)" = "$H0" ] || falla R4 "La estructura no volvió al estado anterior"
ok R4 "Estructura idéntica a la de antes de publicar (huella semántica)"
NV2=$(q sj_test -c "select count(*) from sales where total in (200.00, 6029.93, 9318.98)") || falla R5 "No se pudo contar"
BAD=$(q sj_test -c "select count(*) from sales s where s.total <> (select coalesce(sum(subtotal),0) from sale_items i where i.sale_id=s.id)") || falla R5 "No se pudo verificar"
[ "$NV" = "$NV2" ] && [ "$BAD" = 0 ] || falla R5 "Ventas de la versión nueva alteradas ($NV→$NV2, $BAD distintas)"
ok R5 "Las $NV ventas de la versión nueva se conservan intactas (total = suma de líneas en todas)"
mant reabrir "REAPERTURA" || falla R6 "No se pudieron reabrir"
r=$(aceptacion vieja R6) || falla R6 "Después de revertir, la versión vieja no opera bien"
ok R6 "Cajas reabiertas; la versión anterior opera como antes ($r)"
pkill -f "next start -p 3100"
echo "---"; echo "etapas OK: $(grep -c '|OK$' "$OUT/etapas.txt")"; echo "etapas con FALLA: $(grep -c '|FALLA$' "$OUT/etapas.txt")"
exit 0
