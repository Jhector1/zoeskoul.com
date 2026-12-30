#!/usr/bin/env bash
set -euo pipefail
export NODE_OPTIONS=--require=$PWD/apps/payment/scripts/no-network.cjs
node packages/provider-contracts/generate-payments.mjs --check
node packages/provider-contracts/portable-acceptance.mjs
python3 apps/payment/scripts/release-audit.py
for app in payment provider-contracts build-materializer platform-server accounts; do
  pnpm --filter "@zoeskoul/$app" typecheck
  if [[ $app != platform-server ]]; then pnpm --filter "@zoeskoul/$app" test; fi
done
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/ai-credits --maxWorkers=3
for app in zoebuild web; do
  pnpm --filter "@zoeskoul/$app" exec tsc --noEmit --pretty false
  pnpm --filter "@zoeskoul/$app" exec vitest run src/app/api/payment src/app/api/billing src/app/api/admin/builder src/app/api/stripe src/app/api/tutoring src/lib/billing src/app/api/auth src/lib/auth src/lib/commerce src/app/api/build/projects --maxWorkers=3
done
