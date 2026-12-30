#!/usr/bin/env bash
set -euo pipefail
umask 077
export NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--require=$PWD/apps/payment/scripts/no-network.cjs NEXT_PUBLIC_WEBSITE_ORIGIN=https://zoeskoul.com NEXT_PUBLIC_ZOEBUILD_ORIGIN=https://build.zoeskoul.com
pnpm --filter @zoeskoul/payment build > /private/tmp/zoe22c/lab/build.log 2>&1
