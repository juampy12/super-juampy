#!/bin/bash
# Variante del entorno aislado con PostgreSQL 17.6 y roles como Supabase (postgres SIN superusuario).
# El superusuario del clúster se llama supabase_admin (como en Supabase) y solo se usa para restaurar plantillas.
B=/home/claude/pg17/package/native/bin; D=/home/claude/sj-testenv/pgdata17
pkill -f postgrest.conf; pkill -f gateway.mjs; pkill -f "http.server 8765"; sleep 1
su postgres -s /bin/bash -c "/usr/lib/postgresql/16/bin/pg_ctl -D /home/claude/sj-testenv/pgdata stop -m fast" >/dev/null 2>&1
su postgres -s /bin/bash -c "$B/pg_ctl -D $D stop -m fast" >/dev/null 2>&1
rm -f $D/postmaster.pid
su postgres -s /bin/bash -c "$B/pg_ctl -D $D -o '-p 54329' -l /home/claude/sj-testenv/pg17.log start" >/dev/null
for i in $(seq 1 30); do pg_isready -h 127.0.0.1 -p 54329 -q && break; sleep 1; done
(setsid /home/claude/sj-testenv/bin/postgrest /home/claude/sj-testenv/postgrest.conf > /home/claude/sj-testenv/postgrest.log 2>&1 &)
(setsid node /home/claude/sj-work/tools/gateway.mjs > /home/claude/sj-testenv/gateway.log 2>&1 &)
(cd /home/claude/sj-work && setsid python3 -m http.server 8765 --bind 127.0.0.1 > /dev/null 2>&1 &)
sleep 1; psql -h 127.0.0.1 -p 54329 -U postgres -d postgres -At -c "select 'PG ' || current_setting('server_version') || ', postgres superusuario=' || rolsuper from pg_roles where rolname = current_user"
