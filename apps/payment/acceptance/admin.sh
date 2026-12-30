#!/usr/bin/env bash
set -euo pipefail
lab=/private/tmp/zoe22c/lab
test -f "$lab/fixture.json"
bin=$(node -p 'require.resolve("esbuild/bin/esbuild",{paths:[require.resolve("vite",{paths:["./apps/admin"]})]})')
cd apps/admin
"$bin" --bundle --format=esm --jsx=automatic --loader=tsx --alias:@=./src --define:process.env.NODE_ENV='"production"' --outfile="$lab/admin.js" <<'JS'
import {createRoot} from "react-dom/client";
import {BuilderBillingPlansPage} from "./src/features/platform/BuilderBillingPlansPage";
createRoot(document.getElementById("root")).render(<BuilderBillingPlansPage apiOrigin="https://zoeskoul.com"/>);
JS

# Exercise the actual Builder challenge and callback in the Web browser test.
# Leave optional Free presentation unavailable to exercise deferred activation.
cd ../zoebuild
"$bin" --bundle --format=cjs --platform=node --external:@/lib/billing/v1FreeChatPresentation --outfile="$lab/handoff.cjs" <<'JS'
export {GET as start} from "./src/app/api/auth/handoff/start/route";
export {GET as finish} from "./src/app/api/auth/handoff/callback/route";
JS
