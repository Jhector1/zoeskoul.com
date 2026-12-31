#!/usr/bin/env bash
# Local candidate smoke only. Requires locally available pinned images.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
engine=${ENGINE:-docker}
[[ $engine == docker || $engine == podman ]] || exit 2
command -v "$engine" >/dev/null || { echo "BLOCKED $engine unavailable" >&2; exit 3; }
[[ ${ZOEAI_LOCAL_ENGINE:-} == ISOLATED_LOCAL_ONLY && -z ${CONTAINER_HOST:-} && -z ${DOCKER_HOST:-} ]] || exit 2
if [[ $engine == docker ]]; then
  [[ $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]] || exit 2
fi
[[ ${NODE_BASE_DIGEST:-} =~ ^[a-f0-9]{64}$ && ${POSTGRES_DIGEST:-} =~ ^[a-f0-9]{64}$ ]] || exit 2
[[ -z $(git status --porcelain) ]] || exit 2
sha=$(git rev-parse HEAD)
dir=$(mktemp -d)
lab=zoeai-check-$(openssl rand -hex 8)
pg="postgres@sha256:$POSTGRES_DIGEST"
dbpw=$(openssl rand -hex 24)
key=$(openssl rand -hex 32)
secret=$(openssl rand -hex 32)
printf 'POSTGRES_PASSWORD=%s\n' "$dbpw" >"$dir/db"
printf 'ZOEAI_DATABASE_URL=postgresql://zoeai_runtime:%s@db:5432/postgres\nZOEAI_DATA_KEY=%s\n' "$dbpw" "$key" >"$dir/runtime"
printf 'ZOEAI_BUILD_SECRET=%s\nZOEAI_INTERNAL_URL=http://zoeai:8080\n' "$secret" >"$dir/gateway"
cleanup(){
  for name in gateway interactive generation media research db; do
    "$engine" rm -fv "$lab-$name" >/dev/null 2>&1 || true
  done
  "$engine" network rm "$lab" >/dev/null 2>&1 || true
  rm -f "$dir"/{db,runtime,gateway,schema.sql,baseline.prisma}
  rmdir "$dir"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
"$engine" image inspect "$pg" >/dev/null
"$engine" image inspect "ghcr.io/jhector1/zoeskoul-node-base@sha256:$NODE_BASE_DIGEST" >/dev/null
build(){
 git archive "$sha" | "$engine" build --build-arg NODE_BASE_DIGEST="$NODE_BASE_DIGEST" --build-arg SOURCE_REVISION="$sha" -f apps/zoeai/Dockerfile -t "$lab" -
 "$engine" image inspect --format '{{.Id}}' "$lab"
}
build
image=$("$engine" image inspect --format '{{.Id}}' "$lab")
build
[[ $image == "$("$engine" image inspect --format '{{.Id}}' "$lab")" ]]
git show eedcc4b496d3f31a423621554d9be123f716d485:packages/db/prisma/schema.prisma >"$dir/baseline.prisma"
DATABASE_URL=postgresql://unused@127.0.0.1:1/unused pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema "$dir/baseline.prisma" --script >"$dir/schema.sql"
"$engine" network create --internal "$lab"
"$engine" run -d --name "$lab-db" --network "$lab" --network-alias db --env-file "$dir/db" "$pg"
sql(){ "$engine" exec -i "$lab-db" psql -Xq -U postgres -v ON_ERROR_STOP=1 -v runtime_role=zoeai_runtime; }
for i in {1..90}; do
  if "$engine" exec "$lab-db" pg_isready -U postgres -h 127.0.0.1 >/dev/null; then break; fi
  sleep 1
done
sql <"$dir/schema.sql"
sql <scripts/zoeai/synthetic.sql
for file in packages/db/prisma/migrations/*_zoeai_*/migration.sql; do sql <"$file"; done
printf "CREATE ROLE zoeai_runtime LOGIN PASSWORD '%s';\n" "$dbpw" |sql
sql <scripts/zoeai/grants.sql
{ echo 'SET ROLE zoeai_runtime;'; cat scripts/zoeai/preflight.sql; } |sql
runtime=(--network "$lab" --read-only --tmpfs /tmp:mode=1777,size=64m --memory 2g --cpus 2 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --env-file "$dir/runtime")
start(){
  local name=$1
  shift
  "$engine" run -d --name "$lab-$name" "${runtime[@]}" "$@" "$image"
}
ready(){
  for i in {1..90}; do
    if "$engine" exec "$lab-$1" node -e 'fetch("http://127.0.0.1:8080/health/ready").then(r=>process.exit(r.ok?0:1))' 2>/dev/null; then return; fi
    sleep 1
  done
  return 1
}
start gateway --env-file "$dir/gateway" --network-alias zoeai -e ZOEAI_ROLE=gateway -e ZOEAI_BIND=0.0.0.0
start generation -e ZOEAI_ROLE=worker -e ZOEAI_LANES=application-generation
start research -e ZOEAI_ROLE=worker -e ZOEAI_LANES=research
start media -e ZOEAI_ROLE=worker -e ZOEAI_LANES=media-generation
start interactive -e ZOEAI_ROLE=worker -e ZOEAI_LANES=interactive,live-edit
for name in gateway generation media research interactive; do ready "$name"; done
stop(){
  "$engine" stop -t 330 "$lab-$1"
  [[ $("$engine" inspect --format '{{.State.ExitCode}}' "$lab-$1") == 0 ]]
}
stop interactive
probe(){
 "$engine" run --rm -i "${runtime[@]}" --env-file "$dir/gateway" -e MODE="$1" "$image" node --import tsx --input-type=module <scripts/zoeai/container-probe.mjs
}
probe submit
"$engine" start "$lab-interactive"
ready interactive
probe stream
for name in gateway interactive generation media research; do stop "$name"; done
echo "Container smoke passed for $sha and $image"
