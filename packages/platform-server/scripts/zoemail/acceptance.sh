#!/usr/bin/env bash
# One bounded acceptance run. No user DB, storage, identity, mail or provider credentials.
set -euo pipefail
umask 077
if [[ "${1:-}" == final ]]; then exec python3 "$(dirname "$0")/final-acceptance.py"; fi
if [[ "${1:-}" == production ]]; then exec python3 "$(dirname "$0")/final-acceptance.py" --production; fi
pgbin=${ZOEMAIL_PG17_BIN:-$(dirname "$(command -v postgres)")}
[[ "$pgbin" == /* && -x "$pgbin/initdb" && -x "$pgbin/pg_ctl" && "$("$pgbin/postgres" --version)" == "postgres (PostgreSQL) 17."* ]] || { echo 'PG17=BLOCKED'; exit 2; }
export PATH="$pgbin:$PATH"
cd "$(dirname "$0")/../../../.."
for tool in pnpm node pg_ctl postgres pg_dump pg_restore psql initdb createdb openssl python3 redis-server; do
 command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
for binary in "${ZOEMAIL_CHROMIUM:?Chromium executable}" "${LISTMONK_BIN:?Listmonk 6.2.0 executable}" "${ZOEMAIL_CLAMD_BIN:?clamd executable}"; do
 [[ "$binary" == /* && -x "$binary" ]] || { echo "Use absolute executable paths" >&2; exit 1; }
done
for path in .env* apps/zoemail/.env* packages/db/.env*; do
 case "$path" in *.example|*.sample) continue;; esac
 [[ ! -f "$path" ]] || { echo "Use a clean checkout without local environment files" >&2; exit 1; }
done
clean=(env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LC_ALL=C CI=1 NEXT_TELEMETRY_DISABLED=1)
"${clean[@]}" node -e 'if(process.versions.node.split(".")[0]!=="22")throw Error("Requires Node 22")'
"${clean[@]}" "$LISTMONK_BIN" --version 2>&1 | grep -E '6\.2\.0'
"${clean[@]}" python3 packages/db/scripts/bootstrap-fresh-database.py --self-test
case "${1:-run}" in
 check) exit 0;;
 media) exec "${clean[@]}" node scripts/run-isolated-billing-postgres.mjs --fresh-local --managed-binary --pg-bin="$(dirname "$(command -v pg_ctl)")" --port=55433;;
 run) exec "${clean[@]}" ZOEMAIL_BROWSER=1 ZOEMAIL_WITH_STACK=1 ZOEMAIL_CHROMIUM="$ZOEMAIL_CHROMIUM" LISTMONK_BIN="$LISTMONK_BIN" \
 ZOEMAIL_CLAMD_BIN="$ZOEMAIL_CLAMD_BIN" ZOEMAIL_CLAMD_DATABASE="${ZOEMAIL_CLAMD_DATABASE:-}" ZOEMAIL_CLAMD_CERTS="${ZOEMAIL_CLAMD_CERTS:-}" \
 bash packages/platform-server/scripts/zoemail/listmonk-local.sh;;
 *) echo "Expected check, media or run" >&2; exit 2;;
esac
