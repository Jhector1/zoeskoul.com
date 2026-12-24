# ZoeBuild preview toolchain canary

Base revision `ef8917eb0e44c305d521dd1930abd505e2995418`. Keep Vite for production. This scope is independent of automatic AI saving. No deployment has been performed.

## Ownership

Runner's `zoeToolchain.ts` is the single authority for compiler selection and fixed argv. The existing runtime policy validates the selected preview command before Docker creation. The trusted production operation registry and TanStack verification Worker both use the same build adapter. Source package scripts, reviewed Vite configuration, the starter and learner image are unchanged. The two Web changes support the Start socket in the existing iframe bridge and test that handshake. Web receives no operator flags or commands.

| Runner environment | Default | Meaning |
|---|---|---|
| ZOEBUILD_PREVIEW_TOOLCHAIN | vite | Global preview compiler, vite or oj |
| ZOEBUILD_BUILD_TOOLCHAIN | vite | Independent production and verification compiler. Selecting oj fails closed with ZOEBUILD_OJ_BUILD_ARTIFACT_UNSUPPORTED |
| ZOEBUILD_OJ_PREVIEW_PROJECTS | unset | Up to 100 comma-separated exact project IDs on OJ even if the global preview choice is Vite. Unset the variable to remove overrides |

Selections are read at Runner startup. Unknown values and malformed canary lists fail validation. The trusted lease records compiler, version and immutable runtime image. Vite uses the exact manifest pin when present and otherwise reports lockfile. Its existing fingerprint already covers the lock and package manifest. OJ adds its version and binary digest. Compiled-candidate reuse binds the compiler policy. Only a dependency layer with identical existing inputs can be reused. Per-workspace compiler files stay private. Active reads, HMR and source updates use the lease's own choice. Reattachment requires a matching fingerprint, and switching returns a controlled restart on source admission. Drain outstanding jobs before replacing a Runner. No new compiler fields are accepted from a client.

The preview timing record and Docker labels report compiler and version. The Worker logs the compiler against its existing run ID. Immutable artifact and publication formats remain unchanged while Vite is the sole eligible production compiler. An incompatible or unidentified OJ image raises ZOEBUILD_OJ_RUNTIME_UNAVAILABLE before creating the workspace. Source rejections, execution failures, capacity refusals and cancellations continue through their own lifecycle stages. No automatic compiler fallback or retry loop exists.

The saved source catalog in `tanstackPreviewPageCatalog.ts` continues to normalize root, dotted, nested, layout and dynamic routes using the saved declarations and explicit parameter hints. Neither compiler supplies navigation authority. OJ's native route metadata is unnecessary for this catalog and stays private. Both transports deny compiler management paths. HMR uses the same private Python WebSocket worker, authenticated editor socket, update fence, queue, timeout and cleanup. Vite keeps its private token. OJ uses the fixed Start loopback path and encapsulates text inside an existing custom frame. The iframe unwraps it only for that same-host Start socket. Browser query strings, arbitrary URLs and client control payloads are never passed to the private socket. The upstream client's reconnect stamps and optional client-ID messages are not forwarded. Test proxy rotation, reconnect and lazy updates before promoting a canary.

## Installation and operation

Reviewed the [upstream source](https://github.com/lovablelabs/oj/tree/v0.5.20), [release assets](https://github.com/lovablelabs/oj/releases/tag/v0.5.20) and [upstream preview account](https://lovable.dev/blog/every-preview-runs-on-oj). All measurements below are local. The optional Dockerfile derives from an existing digest-pinned ZoeBuild runtime and checks the Linux x86-64 archive with BuildKit ADD checksum. A build stage checks the extracted executable and version. The final image adds a root-owned 0555 executable at /opt/zoebuild/oj and a digest label. No network install occurs at startup. The label is a compatibility check on a trusted image, not independent attestation of an arbitrary image.

| Item | Pin |
|---|---|
| OJ | 0.5.20 |
| Archive SHA-256 | e8a62066e34e740741882eb9c0fa2255d58b3c7fd04b69634391b9c1fddcfe07 |
| Binary SHA-256 | 39bd9c65e7651aac6dbc96c9c6f08687a178da8bb2f0fb526337ae7d0f973a07 |

Linux amd64 execution and version were verified in Ubuntu 24.04 with libz.so.1, libgcc_s.so.1, libm.so.6, libc.so.6 and ld-linux-x86-64.so.2. Node and pnpm remain required. Docker Desktop was unavailable on this host. The derivative image, production read-only dependency mount, rootless Docker lifecycle and actual authenticated production gateway have not been certified.

### Operator procedure

Use a reviewed, verified clean main revision after independent approval. Retain the current app, Runner and sandbox digests, settings and rollback artifacts. Never use an app-only rollout to replace Runner. Prepare the coordinated app and Runner build through the existing release controller. Use a verified runtime repository digest in ZOEBUILD_RUNTIME, and a separately reviewed ZoeBuild-only staging image tag in OJ_IMAGE. The example builds the derivative locally without pushing it.

```sh
test "$(git branch --show-current)" = main && test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" || exit 1
rev=$(git rev-parse HEAD)
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_build.py --revision "$rev" --with-runner
docker buildx build --platform linux/amd64 --build-arg ZOEBUILD_RUNTIME="${ZOEBUILD_RUNTIME:?}" -f apps/runner/runtime/Dockerfile.oj --load -t "${OJ_IMAGE:?}" .
docker run --rm --network none --read-only --entrypoint /opt/zoebuild/oj "$OJ_IMAGE" --version
docker run --rm --network none --read-only --entrypoint sha256sum "$OJ_IMAGE" /opt/zoebuild/oj
```

Verify the release controller accepts the exact source scope and candidate manifest. The normal release controller does not itself build or certify this extra derivative. Registry publication, approval of the derivative pin and production activation are outstanding operator gates. Do not substitute an unreviewed digest in a release receipt. Deploy the bridge and Runner first with Vite defaults using the coordinated release procedure in `zoe-infra/hosts/zoebuild/production/deployment/README.md`. Before a separately approved isolated canary, drain the dedicated ZoeBuild Runner pool. In its existing `zoe-infra/hosts/runner/zoebuild/.env` use RUNNER_SERVICE_IMAGE_REF and RUNNER_IMAGE_REF with verified service and derivative repository digests. Set both toolchain variables to vite and ZOEBUILD_OJ_PREVIEW_PROJECTS to one approved project ID. Keep all HMR and resource settings unchanged. After configuration approval on the dedicated canary host use the pool's checks and pinned activation.

```sh
bash zoe-infra/hosts/runner/zoebuild/deploy.sh --check
bash zoe-infra/hosts/runner/zoebuild/deploy.sh --pinned
bash zoe-infra/hosts/runner/zoebuild/smoke-test.sh
```

Verify both canary and control startup logs, owner-only access, source version, multi-file updates, deletion, restart and teardown. Build a private candidate and verify the Vite compiler log. Do not publish to test an edit. To restore Vite, record the reason and affected operation IDs, drain new admissions and finish active operations. Remove ZOEBUILD_OJ_PREVIEW_PROJECTS entirely, set ZOEBUILD_PREVIEW_TOOLCHAIN=vite and ZOEBUILD_BUILD_TOOLCHAIN=vite, restore the retained runtime digest and repeat the same approved check, pinned activation and smoke commands. Reopen the saved head through the normal fenced lifecycle. Confirm Vite selection and unchanged source and hosted artifact digests. Leave previously published sites untouched.

## Measurement method

The [raw first run](toolchain-matrix.jsonl) contains all 36 probes. One disposable Ubuntu 24.04 amd64 Lima VM had three virtual CPUs and 4 GiB RAM. Each compiler process tree and probe ran inside its own cgroup v2 scope with MemoryMax 1024 MiB, CPUQuota 100% and TasksMax 96. These are controlled scope limits, not a test of production Docker admission. Node 22.23.1, pnpm 10.33.0, Vite 8.1.5, React 19.2.3, Start 1.169.4 and TypeScript 6.0.3 were shared. The template lacked a committed lock in this fixture. Both tools used copies of one installed tree. The cold copy excludes tool caches. Warm restarts reuse that copy. HTTP readiness polls every 50 ms. Memory includes the cgroup and filesystem cache. The steady sample is one second after readiness checks. CPU covers the entire probe including edits and cleanup. Build timing measures the compiler only, excluding tsc and publication. Times are single observations on a shared host, sensitive to other workloads and ordering.

The six fixtures are the registered starter, a tiny React shell, 100 extra product routes, an in-memory SQLite server function, an 8 MiB binary PDF-path fixture and ten paired data/CSS updates. The static check confirms HTML delivery only. HTTP, health, nested product 42 and byte comparisons are recorded where applicable. The initial About assertion missed React's HTML comment separators. The checked-in harness strips them. A repeat under heavy concurrent host load is excluded from comparative timings.

| Fixture | Tool | Cold / warm HTTP ms | Cold / warm peak MiB | Cold / warm sample MiB | Cold / warm CPU ms | Cold / warm tasks | Build ms | Build peak MiB | Final disk KiB |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| starter | vite | 6200 / 4242 | 287.8 / 181.6 | 280.8 / 181.4 | 6716 / 4514 | 21 / 18 | 4499 | 329.7 | 140608 |
| starter | oj | 5110 / 1104 | 229.2 / 100.5 | 219.0 / 100.4 | 5467 / 1328 | 45 / 23 | 3665 | 162.0 | 152800 |
| react | vite | 624 / 519 | 178.4 / 80.2 | 177.4 / 80.2 | 1075 / 751 | 21 / 18 | 1227 | 175.9 | 139948 |
| react | oj | 1490 / 56 | 141.9 / 17.1 | 113.7 / 17.1 | 1776 / 155 | 21 / 8 | 1048 | 116.1 | 145068 |
| routes | vite | 7520 / 6285 | 292.5 / 202.2 | 285.7 / 202.2 | 7754 / 6495 | 21 / 18 | 8514 | 355.6 | 141960 |
| routes | oj | 3989 / 889 | 328.3 / 100.7 | 297.7 / 100.5 | 4319 / 1163 | 61 / 22 | 4241 | 187.5 | 157196 |
| database | vite | 3821 / 3613 | 282.1 / 185.5 | 275.3 / 185.2 | 4230 / 3818 | 21 / 18 | 3784 | 322.3 | 140604 |
| database | oj | 2606 / 857 | 238.4 / 99.7 | 213.5 / 99.4 | 2890 / 1065 | 44 / 25 | 2971 | 163.6 | 152812 |
| media | vite | 4353 / 3849 | 295.9 / 207.5 | 279.9 / 191.4 | 4770 / 4213 | 21 / 18 | 3111 | 338.5 | 156988 |
| media | oj | 2715 / 799 | 224.2 / 115.6 | 208.3 / 99.7 | 3002 / 1020 | 43 / 22 | 4565 | 170.6 | 169184 |
| updates | vite | 5543 / 6426 | 271.7 / 192.9 | 265.1 / 184.5 | 5870 / 8365 | 21 / 18 | 14203 | 331.7 | 140604 |
| updates | oj | 15338 / 2794 | 234.7 / 215.6 | 212.3 / 96.9 | 16241 / 22217 | 42 / 22 | 14445 | 164.4 | 163020 |

All first-run compilers exited successfully. Each Start build emitted dist/server/server.js and dist/client. The static React shell emitted a different static layout as expected. No first-run scope reported an OOM kill or a surviving child. Ten paired edits had median HTTP visibility of 151 ms for Vite and 1,944 ms for OJ. Vite's memory sample went from 184.5 to 192.9 MiB and OJ's from 96.9 to 199.0 MiB. This short run cannot distinguish cache growth from a leak. The corrected About check succeeded for all 17 Start previews that returned in the second run. Under host contention, three of the second run's 24 previews missed the 35-second deadline (Vite warm routes and warm media, OJ cold updates).

Warm starter memory fell by 81 MiB and its time to HTML fell by about 74%. OJ used more tasks on cold Start runs and more peak memory on the large cold route graph. There is no defensible production capacity increase for the four-core, eight-GiB server from these data. Keep hosted CPU admission, preview memory and process limits unchanged.

### Reproducing the probes

Use an empty private fixture directory outside the repository. Export it as FIXTURE before extracting the source on the checkout. Copy the resulting directory and both scripts to a disposable Linux amd64 VM. The generated command list comes only from the trusted adapters.

```sh
node --import ./apps/runner/node_modules/tsx/dist/loader.mjs --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TANSTACK_START_TEMPLATE_V1 as starter } from "./packages/build-template-registry/src/tanstackStartTemplate.ts";
import { adapters } from "./apps/runner/src/services/build/zoeToolchain.ts";
import { TANSTACK_PREVIEW_HMR_WORKER as worker } from "./apps/runner/src/services/build/tanstackPreviewHmrWorker.ts";
const dir=process.env.FIXTURE;
for (const file of starter.files) {
  const path=join(dir,"starter",file.path);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,file.content);
}
writeFileSync(join(dir,"argv.json"),JSON.stringify(adapters));
writeFileSync(join(dir,"hmr.py"),worker);
JS
```

Inside the VM, use systemd user scopes on cgroup v2, the verified binary installed at /opt/zoebuild/oj, and Node and pnpm on PATH. Run the browser harness from a directory with Playwright 1.59.1 and its Chromium shell and native libraries installed. Browser and installation probes are separate from cold/warm timings.

```sh
cd "$FIXTURE"
pnpm --dir starter install --ignore-scripts
export ZB_ADAPTERS="$PWD/argv.json" ZOEBUILD_PREVIEW_HMR_ENABLED=true __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=p-test.preview.invalid
python3 benchmark-zoebuild-toolchains.py starter > matrix.jsonl
python3 benchmark-zoebuild-toolchains.py starter --capacity > capacity.jsonl
node smoke-zoebuild-toolchains.mjs "$PWD/starter" "$ZB_ADAPTERS" "$PWD/hmr.py" > browser.jsonl
```
