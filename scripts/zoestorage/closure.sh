#!/usr/bin/env bash
# Offline service dependency and private networking configuration checks.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .cache
out=$(mktemp -d "$PWD/.cache/closure.XXXXXXXX")
export TMPDIR="$out"
# Package only tracked service inputs. Fail if the production closure requires a product.
git archive HEAD package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json \
 packages/{app-config,build-contracts,build-executor-contracts,storage-client,storage-core} apps/zoestorage | tar -xf - -C "$out"
node - <<'JS'
const yaml=require('./node_modules/.pnpm/node_modules/yaml')
const config=yaml.parse(require('fs').readFileSync('zoe-infra/hosts/zoestorage/compose.yaml','utf8'))
const s=config.services.zoestorage
if(s.ports||s.build||!s.read_only||!s.image.includes('@sha256:')||!config.networks.private.external||
    s.networks.join()!=='private'||!s.volumes.every(v=>v.read_only))throw Error('UNSAFE_COMPOSE')
JS
cd "$out"
CI=1 pnpm install --offline --filter @zoeskoul/zoestorage... --prod --ignore-scripts --frozen-lockfile
cd apps/zoestorage
node --import tsx -e 'Promise.all([import("./src/authority.ts"),import("./src/http.ts"),import("./src/objectAuthority.ts"),import("./src/retirementAuthority.ts")])'
echo STORAGE_OFFLINE_IMPORT_PASS
