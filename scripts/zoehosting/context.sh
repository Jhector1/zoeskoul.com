#!/usr/bin/env bash
# Rehearse the application layer on the host. This does not validate Docker or Linux.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .cache
fixture=$(mktemp -d "$PWD/.cache/hosting-context.XXXXXXXX")
file="$PWD/scripts/ci/hosting-smoke.mjs"
git archive HEAD package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json packages apps/zoebuild/{package.json,tsconfig.json,src/lib,scripts/zoebuild-worker-platform-identity.cjs,scripts/zoebuild-production-services.cjs} apps/payment/{package.json,canonical} apps/zoehosting/{package.json,tsconfig.json,src} | tar --exclude='*.test.*' -xf - -C "$fixture"
cd "$fixture"
export DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder
pnpm install --offline --frozen-lockfile --ignore-scripts --filter @zoeskoul/zoehosting... --filter @zoeskoul/zoebuild... --filter @zoeskoul/payment...
pnpm --filter @zoeskoul/db exec prisma generate
pnpm --filter @zoeskoul/db... --filter @zoeskoul/curriculum-runtime... run --if-present build
unset DATABASE_URL
cd apps/zoehosting
NODE_ENV=production node --input-type=module - < "$file"
