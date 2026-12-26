#!/usr/bin/env bash
# Immutable candidate only; no credentials, DB access or externally exposed ports.
set -euo pipefail
: "${ACCOUNTS_IMAGE:?immutable Accounts image required}"
[[ "$ACCOUNTS_IMAGE" =~ ^ghcr\.io/[a-z0-9-]+/zoeskoul-accounts@sha256:[a-f0-9]{64}$ ]] || {
  echo 'ACCOUNTS_CANDIDATE_DIGEST_REQUIRED' >&2; exit 2;
}
docker pull "$ACCOUNTS_IMAGE"
cid="$(docker run --pull never -d --network none --cap-drop ALL --security-opt no-new-privileges --memory 512m --cpus 0.5 --pids-limit 256 \
  -e NODE_ENV=production -e ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=false -e ZOESKOUL_ACCOUNTS_CENTRAL_DEV=false -e ZOESKOUL_ACCOUNTS_CENTRAL_PROD=false \
  -e ZOESKOUL_ACCOUNTS_ORIGIN=https://accounts.zoeskoul.com "$ACCOUNTS_IMAGE")"
trap 'docker rm -f "$cid" >/dev/null' EXIT
# Probe inside the isolated network namespace. Never expose a port to the runner.
ready=0
for attempt in $(seq 1 30); do
  if docker exec "$cid" node -e 'fetch("http://127.0.0.1:3005/api/health",{signal:AbortSignal.timeout(3000)}).then(async r=>{const j=await r.json();if(!r.ok||j.ok!==true||j.service!=="accounts"||j.oauthAuthority!==false||j.mode!=="web-authority-compatibility")process.exit(1)}).catch(()=>process.exit(1))'; then
    ready=1; break
  fi
  sleep 3
done
[[ "$ready" == 1 ]] || { echo 'ACCOUNTS_HEALTH_FAILED' >&2; exit 1; }
docker exec "$cid" node -e '
(async()=>{
  const base="http://127.0.0.1:3005";
  const get=async(path,method="GET")=>fetch(base+path,{method,redirect:"manual",signal:AbortSignal.timeout(5000)});
  for(const locale of ["en","es","fr","ht"]){
    const r=await get("/"+locale+"/authenticate");
    if(r.status!==200||!r.headers.get("cache-control")?.includes("no-store")||!(await r.text()).includes("ZoeSkoul"))throw Error("ACCOUNTS_PAGE_FAILED:"+locale);
  }
  for(const [path,method] of [["/api/auth/central/start","GET"],["/api/auth/central/issue","GET"],["/api/auth/central/logout","POST"],["/api/auth/callback/google","GET"],["/api/auth/callback/keycloak","GET"]]){
    const r=await get(path,method);
    if(r.status!==404||r.headers.has("set-cookie"))throw Error("ACCOUNTS_AUTH_GATE_FAILED:"+path);
  }
  console.log("ACCOUNTS_ISOLATED_CANDIDATE=PASS AUTHORITY_DISABLED=YES");
})().catch(e=>{console.error(e.message);process.exit(1)})'

# Emit only after the exact immutable reference passed every smoke assertion.
printf 'ACCOUNTS_SMOKE_DIGEST=%s\n' "${ACCOUNTS_IMAGE##*@}"
