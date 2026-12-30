-- Roles con los mismos atributos y membresías que producción (consultados en Supabase el 30/12).
CREATE ROLE postgres LOGIN NOSUPERUSER INHERIT CREATEROLE CREATEDB BYPASSRLS;
ALTER ROLE postgres SET search_path = "$user", public, extensions;
CREATE ROLE anon NOLOGIN NOINHERIT;
ALTER ROLE anon INHERIT; ALTER ROLE anon SET statement_timeout = '3s';
CREATE ROLE authenticated NOLOGIN INHERIT; ALTER ROLE authenticated SET statement_timeout = '8s';
CREATE ROLE service_role NOLOGIN INHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'local-only';
ALTER ROLE authenticator SET statement_timeout = '8s'; ALTER ROLE authenticator SET lock_timeout = '8s';
GRANT anon, authenticated, service_role TO authenticator WITH INHERIT FALSE, SET TRUE;
GRANT anon, authenticated, service_role, authenticator TO postgres WITH ADMIN TRUE, INHERIT TRUE, SET TRUE;
GRANT pg_monitor, pg_read_all_data, pg_signal_backend, pg_create_subscription TO postgres WITH ADMIN TRUE;
