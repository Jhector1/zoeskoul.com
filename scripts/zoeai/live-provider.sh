#!/bin/sh
# Operator-only. One OpenAI count probe and at most one paid generation.
set -eu
cd "$(dirname "$0")/../.."
test "${ZOEBUILD_REAL_PROVIDER_ACCEPTANCE_RUN:-}" = V12J11A_SINGLE_REAL_REQUEST_APPROVED || exit 2
test "${ZOEBUILD_AI_PROVIDER:-}" = openai && test -n "${OPENAI_API_KEY:-}" || exit 2
test "${ZOEBUILD_AI_MODEL:?}" = "${ZOEBUILD_REAL_PROVIDER_ACCEPTANCE_MODEL:?}" || exit 2
test "${NODE_ENV:-}" != production && test "${ZOEBUILD_AI_CREDITS_ENFORCEMENT:-}" != required || exit 2
test -z "${DATABASE_URL:-}${ZOEAI_DATABASE_URL:-}" || exit 2
# Prices in nano-USD per token, plus a conservative fixed overhead including count.
node <<'JS'
const env=process.env
function cost(name){
  const n=env['ZOEAI_'+name]
  if(!/^[1-9][0-9]{0,17}$/.test(n??'')) throw Error('Positive cost or limit required')
  return BigInt(n)
}
if(!env.ZOEAI_APPROVED_PRICE_VERSION?.trim() || !Number.isFinite(Date.parse(env.ZOEAI_PRICE_EXPIRY)) ||
   Date.parse(env.ZOEAI_PRICE_EXPIRY)<Date.now()+120000) throw Error('Current operator pricing approval required')
if(cost('INPUT_NANO')*512n+cost('OUTPUT_NANO')*256n+cost('OVERHEAD_NANO')>cost('LIMIT_NANO'))
  throw Error('Approved spend limit insufficient')
JS
exec pnpm --filter @zoeskoul/zoebuild exec vitest run src/lib/build/realOpenAiUsageEvidence.acceptance.test.ts --retry=0 --maxWorkers=1
