-- Run by setup through psql on stdin, with the password in $PW (never on a command line): set the
-- admin's stored bcrypt hash to ADMIN_PASSWORD. SigNoz's own password rule (upper, lower, digit AND a
-- symbol) refuses Podway's generated hex password, so setup registers the admin with a throwaway
-- password that passes the rule, then sets the hash here. Sign-in only compares the hash.
-- pgcrypto lives in the maintenance database `postgres`, not in SigNoz's own database.
\set ON_ERROR_STOP on
set client_min_messages = warning;
\getenv pw PW
create extension if not exists pgcrypto;
select crypt(:'pw', gen_salt('bf', 10)) as h \gset
\c signoz
update factor_password set password = :'h', temporary = false where user_id = (select id from users where email = 'admin@example.com');
\echo updated=:ROW_COUNT
