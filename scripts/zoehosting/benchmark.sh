#!/usr/bin/env bash
# Source snapshot, never a branch, production build or checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
base=65c030be59c40f4c63b11bd0d7a79243e05830af
fixture=$(mktemp -d "$PWD/.cache/hosting-before.XXXXXXXX")
git archive "$base" apps/zoebuild/src/lib apps/zoebuild/package.json apps/zoebuild/scripts/zoebuild-worker-platform-identity.cjs apps/zoebuild/tsconfig.json | tar -xf - -C "$fixture"
ln -s "$PWD/apps/zoebuild/node_modules" "$fixture/apps/zoebuild/node_modules"
ln -s "$PWD/packages" "$fixture/packages"
ln -s "$PWD/apps/payment" "$fixture/apps/payment"
(cd apps/zoehosting && node --import tsx benchmark.ts "$fixture")
