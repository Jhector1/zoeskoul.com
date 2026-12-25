# Occupied production gateway review for V15.5

**Pending review and owner authorization.** The two-host plan passed without a production switch. All performance measurements below are from a disposable Linux VM. Customer traffic still goes to the predecessor. The working copy is on main at `bb4fd3b43477ea5051f8de070d1aeaf050078895`, including pre-existing local changes. Integrate reviewed source on main and replan from a clean checkout before activation.

## Revalidated incident

* The active `zoebuild-committed-gateway` ran from `/opt/zoebuild-hosting-cf8405dd941289ae`. The live controller's gateway and HTTP sources match the retained evidence. Four slots, nonblocking acquisition and immediate shutdown on exhaustion were still present. A local barrier held four predecessor requests until a fifth returned EOF without an HTTP status. Releasing the first four yielded four 200s. The production stream path ran a Docker exec Node relay per request.
* The preceding 48 hours of Web tunnel logs contained 482 lines matching EOF and nine matching 502. 88 EOF matches also matched the JS/CSS/M4A/PDF filter. These are log-line counts. They cannot establish the cause of every event.
* Loopback HTTP/1.1 with Host set to `myriam-du-mornee.zoebuild.site` and `demotest.ziledigital.com` returned 200 and text/javascript for `/assets/_-OTrd3GlY.js`, SHA-256 `2a959ef8d883259caf5981990b38ae6c7d93bd6a7d52d78b8248592f11b0a6b3` on both.
* The committed object was `e354551ce66a1930ad99181e1d32b5125678f86bbe06cfd7849b779d59cc816e` with artifact hash `b491e43090e4d58549e11bc6c30bf6282ebb462529d4f504f2cfb6a470a5902a`. All five files below were in dist/client. A bytes=0-31 request to each returned 307 to the same path with `?q=` on both hosts. Following the redirect for one canonical M4A and the PDF yielded 404. The deployed launcher at `5dd9e63ca9029ba8239108305796a7c677faa2ba` omits both types from its static extension map, allowing application routing to handle them. The current source already projects these types from websiteBinaryAssets.ts. The old image remains pinned. This explains a deterministic routing failure independent of saturation.

The public path is `/media/<first 24 SHA-256 hex digits>.<extension>`. Retain these checks only while the committed identity still matches.

| Extension | Bytes | SHA-256 |
|---|---:|---|
| m4a | 1217265 | 6d270d633c4e56deaebb5be1381c8b14212b04de1aa03dc97cd992aa12a8a1b4 |
| m4a | 1212306 | f1bd9f0d0f8428206efe29906eccaba5a4cc96b78a9337b88f2028df648618a1 |
| m4a | 1117845 | fa2c48765a6602a835dca2407660e89af2503ae48e4c6181a67b15e3d5c0a36d |
| m4a | 1127620 | 0c71325d3265b29bac59ba71f4cb86c49586552d84d9b6f4e0e6022418e2bf2b |
| pdf | 4706805 | c35efaeb4214b2a6be7d788f4e405631a86155160801d332c918cda3ed2de4a1 |

## Gateway policy and eligibility

The canonical HTTP server accepts `ZOEBUILD_GATEWAY_WORKERS` values 4, 8, 16 or 32. The default 16 is a compromise between headroom and thread budget. It is not a throughput optimum established by this sample. At 16 the ceiling is 53 admitted connections, including requests still parsing headers. The OS listen backlog is 128. Startup tests file, task and address-space limits plus Linux cgroup v2 task and memory limits. Infra showed four CPUs, 7937 MiB, no unit memory cap, NOFILE 524288 and TasksMax 9475. The customer runtime is limited to 512 MiB, 0.75 CPU and 96 PIDs.

* Headers have a 10-second deadline and 64 KiB budget. Ordinary requests have a bounded FIFO with 32 waiting and an eight-second queue budget. Application relays have two slots and 16 waiting. Explicit event-stream requests have one slot and one waiting. Two WebSocket slots have two waiting. Four concurrent relay permits cap aggregate children. Unadvertised long HTTP streams occupy the ordinary relay pool. Static work uses independent capacity and two runtime inspection slots.
* Excess load returns 503 with Retry-After 1, zero content length, no-store and connection close. Late failures after headers terminate the transfer. Fixed-key GATEWAY counters cover saturation, queue time, completion latency buckets, status classes and transport/upstream errors without paths, credentials or tenant IDs.
* Only bodyless GET/HEAD requests for allowlisted flat client assets under /assets or content-addressed /media qualify. This follows the launcher's static-before-fetch behavior. **Review assumption** — SHA-prefixed files in the managed public client media namespace are public even on the old launcher. M4A/PDF require the 24-hex prefix to match the verified bytes. Other names, missing files and dynamic/auth routes stay with the application. No general file server, R2 reads, private object URLs, source maps, server directory or environment file delivery was added.
* Cold access uses the existing retained-release verifier, serializing the bounded release read (64 MiB and 1000 files). The LRU holds eight release digest indexes and 1024 verified descriptor identities. Reopen with no-follow directory descriptors, check ownership, permissions, links, size and identity, and hash new identities. ETags incorporate project, fence, object, artifact and file hashes. Recheck the current binding and descriptor during transfer. Renewal of the same binding remains valid. A changed binding cannot reuse the previous grant or ETag. No authorization result or running-container decision persists across later requests. Concurrent callers may share an inspection only if they joined before it started.
* Origin responses use private revalidation with no transformation. The existing edge no-store policy stays intact. Single byte ranges, suffixes, open ends, HEAD, validators, 304, 412 and 416 are covered. Unsupported multipart ranges get a full representation. Cache benefits are server-side. Docker inspection and disk admission checks still cost time.

## Measurements and regression evidence

Ubuntu 26.04.1, four virtual CPUs, 3 GiB RAM, Python 3.14.4, rootless Docker, unpacked candidate controller and real pinned publish image. A temporary synthetic project used real on-disk admissions, signed loopback requests alternating canonical and custom hosts, actual container binding checks and grants renewed every two seconds. Only the configuration location/policy was substituted. A dynamic JSON relay and asset GET, HEAD, conditional and range controls ran before measurement.

Each cell used three synchronized waves of a repeated M4A, PDF, JS, CSS mix (262152, 131081, 40960 and 8704 bytes). The table shows nearest-rank milliseconds, throughput over all three waves, CPU for the Python process including loopback clients and reaped children (100% is one CPU), cumulative Python peak RSS in KiB and peak/total subprocess.run calls. Docker daemon and resident container usage are excluded. All 672 responses matched exact bytes, status and MIME. Zero measured asset requests invoked Docker exec. All child counts returned to zero.

| Workers | Batch | n | req/s | p50 | p95 | p99 | CPU % | RSS KiB | Peak | Calls | Errors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 4 | 8 | 24 | 6.1 | 830 | 1437.9 | 1443.3 | 127.7 | 40008 | 1 | 24 | 0 |
| 4 | 16 | 48 | 6.2 | 1593.9 | 2566.2 | 2576.5 | 149 | 45504 | 2 | 64 | 0 |
| 4 | 32 | 96 | 5.5 | 3756.4 | 5872.9 | 6364.8 | 185.1 | 51448 | 2 | 184 | 0 |
| 8 | 8 | 24 | 6.1 | 1250 | 1334.1 | 1337.7 | 171.5 | 51448 | 2 | 24 | 0 |
| 8 | 16 | 48 | 5.6 | 1776.8 | 2935.6 | 2968.9 | 165 | 51448 | 2 | 56 | 0 |
| 8 | 32 | 96 | 6.2 | 3463.9 | 5396.1 | 5455.7 | 181.4 | 56876 | 2 | 112 | 0 |
| 16 | 8 | 24 | 5.4 | 1293.3 | 1367 | 1729.8 | 172 | 56876 | 2 | 28 | 0 |
| 16 | 16 | 48 | 6.3 | 2289 | 2642.8 | 2659.8 | 161.6 | 56876 | 2 | 36 | 0 |
| 16 | 32 | 96 | 5.6 | 3950.3 | 5901.7 | 6025 | 183.3 | 60808 | 2 | 84 | 0 |
| 32 | 8 | 24 | 3.6 | 1795.4 | 2495.7 | 2507.3 | 171.1 | 60808 | 2 | 32 | 0 |
| 32 | 16 | 48 | 4.8 | 3036.1 | 3464 | 3477.4 | 167.4 | 60808 | 2 | 32 | 0 |
| 32 | 32 | 96 | 5.7 | 5096.3 | 5648.9 | 5675.1 | 161 | 65492 | 2 | 36 | 0 |

Development runs with a simplified admission fixture reached 23.4 req/s at 32 workers and a 32-request batch. Do not use that number for sizing. The signed disk-backed runs varied with shared machine load. The final matrix shows no clear monotonic speedup from increasing concurrency. At 16 workers the 32-request p99 of 6025 ms merits review before deployment. There is no measured live speedup or end-to-end Cloudflare guarantee.

A second signed run at 16 workers used synthetic M4A and PDF bytes padded to the observed 1217265 and 4706805 lengths, with regenerated hash names. The eight-client run and the combined 16/32 run used separate processes. These 168 responses also had zero errors and zero Docker exec calls. RSS includes concurrent clients buffering full bodies. The 8461 ms tail is end-to-end time, including transfer after admission.

| Batch | n | req/s | p50 ms | p95 ms | p99 ms | CPU % | RSS KiB | Peak | Calls |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 8 | 24 | 3.6 | 1562.3 | 2353.4 | 2377.2 | 164.5 | 97464 | 2 | 32 |
| 16 | 48 | 3.7 | 2135.4 | 4303.5 | 4315.7 | 156.0 | 139632 | 2 | 36 |
| 32 | 96 | 4.2 | 4240.2 | 7509.0 | 8460.6 | 182.7 | 208284 | 2 | 104 |

Regression results overlap and should not be summed.

* Local publish-control suite passed 261/261. Deployment ran 424 with 422 passing and two Linux-only skips. Both skipped cases passed independently on Linux, including real listener handoff and the assembled recovery inventory. The latter uses the canonical private file transfer to avoid Linux's single-argument limit.
* Linux packaged gateway, delivery and hosted HTTP suites passed 52 tests. Coverage includes the historical drop, full admission and timeout 503s, recovery, resource and header limits, matching domain bytes, MIME, range boundaries, validators, tampering, symlinks, grant renewal and revocation, release change, and isolation between two valid projects. A fixture with real Node SSE and WebSocket relays kept both open during a 32-asset burst. This fixture uses an adapter for runtime binding. The benchmark separately exercises the actual Docker binding and pinned image.
* Fast rollout passed 16 tests, edge passed 23, hosting policy passed five tests and verified 22 generated bindings. Package self-test passed the 14-file candidate and retained historical closures. No application UI testing, standalone functional testing, AI browser debugging or autonomous repair was enabled.

To reproduce the primary matrix in a disposable Linux environment with rootless Docker, the pinned runtime image already loaded, and the repository checked out, run from the repository root. Never run this benchmark against a production daemon.

```sh
set -eu
base="$PWD/zoe-infra/hosts/zoebuild"
scratch=$(mktemp -d)
python3 -B "$base/production/package-hosting.py" --output "$scratch/hosting.tar.gz"
tar -xzf "$scratch/hosting.tar.gz" -C "$scratch"
cd "$base/publish-control"
export PYTHONPATH="$scratch/controller:$PWD"
python3 -P -B -m unittest gateway_delivery_test production_gateway_test hosted_application_http_test
python3 -P -B gateway_benchmark.py
```

## Scope and immutable inputs

The occupied inventory is one active static project, one customer container, zero additional dormant admissions and no database rollout. Both forced commands use the same old 0644 entry point. Renewal is independent. The manual V15.5 deployment cannot be inferred from an application build receipt. The earlier mixed database plan does not match this inventory. The operator verifies actual container identities, retained configuration and the current route proof under both deployment locks.

| Retained role | Image under ghcr.io/jhector1/ |
|---|---|
| Web app, worker and private authority | `zoeskoul-zoebuild@sha256:03f4e5d49c360e4902903e2d0bc3dd0fa27996cf3b9449bfc8a069c6fca9cefd` |
| Runner | `zoeskoul-runner@sha256:352c8e7502314a30f66695392bbbc4a8fefdb8ae12dd0790ed4138d466508249` |
| Independent renewer | `zoeskoul-zoebuild@sha256:b2bd24a44046f4d6ca4bfdfa137e21ddf1a239988520d6aa071c84abaa1be35b` |
| Customer runtime | `zoeskoul-publish-pilot@sha256:d4f5c591be7be076680531af230e7f6796020839a2c29aeb5264f34809d85d1d` |

Web and Runner revision labels both match bb4fd3b. Renewal retains revision `0165a2c5ff5b98ddc73d6904a7d1d52c45bbc38f`. Keep the compose overlay chain, including `/var/lib/zoebuild-deploy/direct-rollouts/oj-canary-589pw56z/toolchain.json` with SHA-256 `39ef6d13002c764266599a6b8511f77a62a79112a45e8746726864392d92b97b`. Vite remains the build and preview default. The experimental OJ project list is included by hash in the proof.

**Release only the controller through the existing operator.** No image build or replacement, database/schema change, customer republish, DNS, domain, Cloudflare, storage, publication history or grant format migration is required. No editor, preview, Save/Discard, AI commit or toolchain feature changes are part of this work. The 14-file controller differs from live in four files. Two are the gateway and HTTP changes. Two are pre-existing working-copy changes to production_database_runtime.py (verification of byte-identical retained relay sources) and production_hosted_control.py (sanitized errors). Review those two explicitly before accepting the combined package. A change to the package requires new pins and a new plan.

| Item | SHA-256 |
|---|---|
| Installed manifest | `cf8405dd941289ae447deba7ab1ef1c5418fa3f03ab37a64b490226598ac05a7` |
| Candidate manifest | `180392f65a801614eb7e951d0eef5b22cef511223528cca61fab621f99cad987` |
| Controller tar.gz | `e3dde6981fcbb996fe27c7ad51bf5c0dc620850106d32dd54d07bd7154f142b9` |
| Operator ZIP | `47536ceca0fbb22544c1305e53fe23b7f8fa3b0cb297be0d2d6e88818d441daa` |
| Observed two-host plan | `cbe55c1b56ebfc974f9069e97e7260e337a381123a8cf8c03ae5960db53bc5a8` |

## Operator sequence

1. Review the diff, the public media assumption, the delivery tail latency and the downtime window. Integrate accepted changes on main. From the clean repository root run the following checks and plan. The revision argument identifies the **retained app**, while the operator and controller come from verified main.

```sh
set -eu
git fetch origin main
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
rev=bb4fd3b43477ea5051f8de070d1aeaf050078895
git merge-base --is-ancestor "$rev" HEAD
op=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py
node scripts/check-zoebuild-hosting-policy.mjs --check
python3 -B zoe-infra/hosts/zoebuild/production/package-hosting.py --self-test
python3 -B "$op" --gateway-v155 --revision "$rev" --plan
```

2. Require HOSTING_FAST_PLAN_ONLY=PASS, PRODUCTION_MUTATION=NO, matching hashes above, the exact predecessor and `/opt/zoebuild-hosting-180392f65a801614` as candidate. Stop on any drift and review the new plan. Plan mode stages a temporary package and takes locks. It does not stop services or switch controllers.
3. **Only after explicit owner authorization of this exact plan**, run the following command from that same reviewed clean main. This command has not been run.

```sh
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py \
  --gateway-v155 --revision bb4fd3b43477ea5051f8de070d1aeaf050078895 \
  --deploy --plan-sha cbe55c1b56ebfc974f9069e97e7260e337a381123a8cf8c03ae5960db53bc5a8 \
  --accept-forward-recovery
```

4. Capture both HOSTING_FAST_JOURNAL paths. Expect editor/API interruption while the app, worker and private authority are fenced. Runner, customer container and independent renewer remain running. The canonical transition installs the pinned directory, uses a temporary reuseport listener, drains the predecessor, selects the final listener and drains the temporary one. Allow up to 660 seconds per drain plus checks. It moves both forced commands, restricts the previous entry point to 0600 and verifies fresh renewal after revocation before reopening the original services.
5. Require HOSTING_FAST_UPGRADE=PASS, CUSTOMER_RUNTIME_REPLACED=NO and APP_IMAGE_CHANGED=NO. Check the final controller receipt, service health, single listener, unchanged customer IDs, renewed grants, Web restart policies, Runner toolchains and canary hash. Recheck the media table and JS via both HTTPS names, including HEAD, GET SHA-256, audio/mp4 or application/pdf, bytes=0-31 with 206, matching Content-Range, and ETag revalidation at the origin. Compare concurrent 8/16/32 refreshes with gateway counters, tunnel EOF and 502 counts. Keep the predecessor and immutable evidence. These post-activation checks are pending.

## Failure and forward recovery

* Before any switch, let the coordinator reopen only when it has explicit evidence of a clean pre-mutation abort and the exact original service set. A lost SSH connection is insufficient evidence.
* After controller intent or an ambiguous failure, keep the Web fence, independent renewal and customer runtimes intact. Do not rerun deploy, manually switch authorized keys, remove the old directory, restart listeners blindly or force Web open. The occupied protocol has no automatic rollback.
* Preserve both root-only `/var/lib/zoebuild-deploy/direct-rollouts/fast-hosting-*/journal.json` files. On Infra retain `occupied-redirect-protocol/{original-authorized-keys,plan.json,journal.json}`, `occupied-gateway-transition/{original.service,candidate.service,temporary.service,journal.json}` and any `controller-receipt.json`. Record hashes and the last completed phase. Keep sensitive key files on-host.
* Under both locks compare actual unit definitions, listener PIDs, controller pins and modes, forced-command hash, grant timestamps, active fence and container identities to the journals. For a single-listener interruption use the canonical read-only reuseport reconciliation preflight with the original journal digest. Stop on ambiguous ownership or a mismatched snapshot. Obtain separate review and authorization for the next proven forward step. Finish listener selection and drain before keys, then retire the prior control and prove fresh independent renewal and retained inventory. Reopen only the exact fenced services with original restart policies after proof. For a regression after completion, prepare a newly pinned forward release from verified main.

## File inventory

Paths below are relative to the repository root. A star marks a file already modified or untracked when this work began. The three added recovery files are historical bytes for offline verification only.

```text
scripts/check-zoebuild-hosting-policy.mjs *
scripts/check-zoebuild-hosting-policy.test.mjs *
zoe-infra/hosts/zoebuild/production/CONTROLLER.sha256 *
zoe-infra/hosts/zoebuild/production/GATEWAY-RELEASE.md
zoe-infra/hosts/zoebuild/production/deployment/activation.py *
zoe-infra/hosts/zoebuild/production/deployment/forward_gateway_reconcile_test.py
zoe-infra/hosts/zoebuild/production/deployment/recovery-evidence/CONTROLLER.cf8405dd.sha256
zoe-infra/hosts/zoebuild/production/deployment/recovery-evidence/production_gateway.c603f2b4.py
zoe-infra/hosts/zoebuild/production/deployment/recovery-evidence/publication_http.5afd02df.py
zoe-infra/hosts/zoebuild/production/deployment/release_candidate_review.py
zoe-infra/hosts/zoebuild/production/deployment/release_candidate_review_test.py
zoe-infra/hosts/zoebuild/production/deployment/renewal_coordinator.py
zoe-infra/hosts/zoebuild/production/deployment/renewal_gateway_transition.py
zoe-infra/hosts/zoebuild/production/deployment/renewal_gateway_transition_test.py *
zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py *
zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade_test.py *
zoe-infra/hosts/zoebuild/production/package-hosting.py *
zoe-infra/hosts/zoebuild/publish-control/gateway_benchmark.py
zoe-infra/hosts/zoebuild/publish-control/gateway_delivery_test.py
zoe-infra/hosts/zoebuild/publish-control/production_gateway.py
zoe-infra/hosts/zoebuild/publish-control/publication_http.py
```

Other working-copy changes preceded this work and were left in place. For review these are listed relative to zoe-infra/hosts/zoebuild.

```text
production/deployment/hosting_database_retained_snapshot_test.py
production/deployment/hosting_database_rollout_test.py
production/deployment/hosting_static_rollout.py
production/deployment/hosting_upgrade.py
production/deployment/recovery-evidence/production_database_runtime.5d20f4a1.py
production/deployment/recovery-evidence/production_hosted_control.a02d14c1.py
production/deployment/renewal_control_transition.py
production/fast-rollout/README.md
production/fast-rollout/fast_app_rollout.py
publish-control/production_database_runtime.py
publish-control/production_hosted_control.py
publish-control/production_runtime_test.py
publish-control/publication_image_smoke.py
publish-control/publication_runtime_test.py
```
