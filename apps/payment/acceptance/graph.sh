#!/usr/bin/env bash
# Use an isolated checkout with the frozen dependency tree preinstalled.
set -euo pipefail
test -z "$(find apps/{payment,accounts,web,zoebuild,admin} packages/db -maxdepth 1 -name '.env*' ! -name '*.example' -print -quit)"
export CI=true NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
export DATABASE_URL=postgresql://localhost:1/build_only
export NEXT_PUBLIC_WEBSITE_ORIGIN=https://zoeskoul.com NEXT_PUBLIC_ZOEBUILD_ORIGIN=https://build.zoeskoul.com
export NODE_OPTIONS="--max-old-space-size=8192 --require=$PWD/apps/payment/scripts/no-network.cjs"
case "${1:?service}" in
  web|accounts) pnpm --filter "@zoeskoul/$1..." build ;;
  admin) pnpm --filter @zoeskoul/admin build ;;
  zoebuild)
    export NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_PUBLIC_ORIGIN=https://runner.zoeskoul.com
    NODE_ENV=development pnpm --filter '@zoeskoul/zoebuild^...' --filter '@zoeskoul/db...' --filter '@zoeskoul/curriculum-registry...' --filter '@zoeskoul/curriculum-runtime...' --fail-if-no-match run --if-present build
    pnpm --filter @zoeskoul/zoebuild build ;;
  payment)
    pnpm --filter @zoeskoul/db build
    pnpm -r --filter @zoeskoul/curriculum-runtime... run build
    pnpm -r --filter @zoeskoul/curriculum-registry... run build
    pnpm --filter @zoeskoul/progress-contracts --filter @zoeskoul/pty-auth --filter @zoeskoul/curriculum-compiler run build
    pnpm --filter @zoeskoul/provider-contracts typecheck
    pnpm --filter @zoeskoul/payment typecheck
    pnpm --filter @zoeskoul/payment build ;;
  *) exit 64 ;;
esac
