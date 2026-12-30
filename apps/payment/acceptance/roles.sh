#!/usr/bin/env bash
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
export PGHOST=127.0.0.2 PGPORT=5432 PGUSER=labroot PGPASSWORD=$(cat "$lab/pw") PGDATABASE=zoeskoul
test "$(psql -XAt -c 'show data_directory')" = "$lab/data"
python3 - <<'PY' > "$lab/roles.sql"
import secrets,pathlib
p=pathlib.Path('/private/tmp/zoe22c/lab')
s=pathlib.Path('zoe-infra/hosts/zoebuild/production/deployment/coordinated_database.py').read_text()
print('CREATE ROLE zoeskoul_app LOGIN INHERIT;')
print(s.split('SCOPED = """')[1].split('"""')[0])
for role in ['zoeskoul_app','zoeskoul_payment','zoeskoul_payment_operator']:
 pw=secrets.token_hex(32)
 (p/role).write_text(pw)
 print(f"ALTER ROLE {role} PASSWORD '{pw}';")
print('GRANT SELECT,INSERT,UPDATE ON "ZoeBuildGenerationAccountAuthority","ZoeBuildGenerationSessionAuthority" TO zoeskoul_app; GRANT SELECT ON "User","ZoeBuildSupportSession","UserOnboardingProfile","UserOnboardingDepartment" TO zoeskoul_app;')
PY
psql -X -v ON_ERROR_STOP=1 -1 -f "$lab/roles.sql" > "$lab/acl.log"
psql -XAt -c 'select system_identifier from pg_control_system()' > "$lab/system"
psql -X -1 -v ON_ERROR_STOP=1 -f apps/payment/acceptance/product.sql >> "$lab/acl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/audit-roles.sql >> "$lab/acl.log"
PGUSER=zoeskoul_payment_operator PGPASSWORD=$(cat "$lab/zoeskoul_payment_operator") psql -X -v ON_ERROR_STOP=1 <<'SQL'
SELECT payment_transition(d,0,'frozen','live') FROM unnest(ARRAY['platform','merchant']) d;
SELECT payment_transition(d,1,'payment','live') FROM unnest(ARRAY['platform','merchant']) d;
SQL
