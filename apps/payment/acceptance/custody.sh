#!/usr/bin/env bash
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
export PGHOST=127.0.0.2 PGPORT=5432 PGUSER=labroot PGPASSWORD=$(cat "$lab/pw") PGDATABASE=zoeskoul
test "$(psql -XAt -c 'show data_directory')" = "$lab/data"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/store-custody.sql >> "$lab/acl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/subscription-consent.sql >> "$lab/acl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/recurring.sql >> "$lab/acl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/audit-roles.sql >> "$lab/acl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/audit-custody.sql >> "$lab/acl.log"
