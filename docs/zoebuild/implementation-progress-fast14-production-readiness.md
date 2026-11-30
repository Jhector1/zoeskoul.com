# ZoeBuild FAST14–production-readiness progress

Last updated: 2026-11-29 (America/Chicago)

This is the persistent handoff record for the remaining ZoeBuild acceleration,
consolidation, security, and production-readiness roadmap. A phase is marked
complete only after its stated runtime acceptance evidence exists.

## Current gate

The FAST14B12 follow-up is active on the development VM and authenticated health
passed. Signed-in starter B reused the persistent registered lock and the
dependency layer published by starter A, with a verified read-only Docker
mount. Both saved starter projects rendered in the signed-in browser. Startup
remains slow and intermittent, with one timeout followed by a successful
retry. The prior corrected Runner is retained as the exact rollback image.
Any production deployment requires separate explicit approval.

## FAST14B12 health-timeout diagnosis

### Preserved identities

- FAST14A rollback image: `sha256:c2387a5b2aef80051b0a12ef67c91bec66ee3c8eec65d3dbc8abd0e4f6f03659`
- Original FAST14B12 image: `sha256:c75a5155ab5abdd035b6f203b77fca64aa6578579a5276b1892ace726601cf37`
- Original patch fingerprint: `60b831a0690fc2a7b8122bc529f388ff2111011aee7fd4582f7c49608f965dcf`
- Corrected local candidate image: `sha256:268340f74d6ed70f23e89e460baddfaf503ddc49e708c4f8e330c16c7c42707a`
- Corrected local candidate tag: `zoebuild-dev/runner-fast14b12-permissions:c2387a5b2aef-rxsnhmgp`

### Root cause

The original candidate did not fail its container or network contract. It
started `node --import=tsx dist/server.js`, then failed before binding port
4001. Sanitized startup evidence captured the exact failure:

```text
Error: EACCES: permission denied, open '/app/packages/build-preparation/src/index.ts'
```

All 15 TypeScript files copied by the FAST14A/FAST14B12 patch layers were
`0600 root:root`. The active base image's corresponding files are `0644`.
Because the Runner container deliberately runs as UID 1001, `tsx` could not
read the workspace package source imported at startup. The deployer's previous
health loop suppressed stdout/stderr and removed the failed container during
rollback, hiding this cause.

### Evidence-backed correction

A single local image layer changes only the affected source/test file modes to
`0644`; it retains the candidate label and source patch fingerprint. No source
bytes, runtime configuration, isolation settings, mounts, networks, secrets,
or deployment pins were changed.

An isolated, non-routable candidate startup using the live configuration in
memory produced:

- container process remained running with exit code 0, no OOM, and zero restarts;
- `/healthz`, authenticated `/health`, and authenticated `/metrics` all returned 200;
- Docker health changed from `starting` to `healthy`;
- the Runner logged its listener within approximately 10 seconds;
- the process remained healthy for the full 75-second observation;
- the diagnostic container was removed after evidence capture;
- FAST14A remained active throughout.

The existing VM deployer now captures bounded, sanitized candidate state,
restart count, exit/OOM data, health history, process rows, authenticated probe
results, and the last 250 log lines before rollback removes a candidate. It
also persists the report under the VM user's private
`~/.zoeskoul/diagnostics/runner-deploy/` directory. The prior deployer was
backed up on the VM before the atomic replacement.

### Corrected image and Mac application verification

- Readability check passed for the Runner and build-preparation source trees in
  the exact corrected image.
- 47 targeted Linux tests passed across six suites in the exact corrected image
  as the Runner user. The container used a read-only root filesystem, no network
  and no host mounts. Vitest used its in-memory config loader because the default
  config loader writes under `node_modules`. The workspace tests emitted
  ownership-normalization warnings for the synthetic UID 1000 fixture but all
  four passed as UID 1001.
- The canonical Mac launcher reached HTTP 200 on port 3004, reused the existing
  ingress tunnel, and reported HTTP 200 for Runner-to-Mac authority transport.
- All six native routes returned the expected JSON authorization denials. The
  authority route returned 403 and start, read-access, update, renew-access and
  hmr-ticket returned 401. This verifies route discovery and denial handling.
- The Mac browser loaded ZoeBuild and showed the sign-in control. The two-project
  acceptance needs a signed-in development session.
- The running FAST14A baseline returned 200 for `/healthz`, authenticated
  `/health` and authenticated `/metrics`. The live Runner reported the
  `shared-group-v1` workspace policy. Preview startup and install counters were
  zero, with three existing on-disk dependency layer entries. Keep those entries
  in place and use registered-starter telemetry to distinguish cache hits from
  private reuse.
- All 43 Mac launcher tests passed across targeted runs. Three ingress fixtures
  that failed in the combined run passed in a separate 33-test recovery run.

### Guarded development cutover

The operator supplied VM sudo in the deployer's SSH terminal. The corrected
image became the canonical Runner container and the deployer exited. Docker
showed the candidate healthy with zero restarts and the prior service container
retired. FAST14A remains available by its rollback image tag.

The live candidate returned HTTP 200 for `/healthz`, authenticated `/health`
and authenticated `/metrics`, with the preview lifecycle metric present. The
six native Mac route checks passed again after cutover with JSON authorization
denials in 90–144 ms per route. Candidate lifecycle, dependency install and
layer activity counters were zero at baseline. The existing three on-disk
dependency layer entries remained present.

Live inspection verified UID 1001, the read-only root and admission mount,
no extra capabilities or host port bindings, `no-new-privileges`, CPU/memory/PID
limits, the dedicated rootless executor socket, both networks and the reserved
authority address. An in-memory run through the normal project creation and
lock-preparation code confirmed that two blank starter projects produce
distinct personalized source while both qualify for identical registry-only
`package.json` input. Live Docker cache reuse is still to be measured.

### Live lock-bootstrap attempt

The running FAST14B12 image was still healthy with zero restarts. A standalone
service-authenticated check submitted a synthetic public starter request to
the real dependency-lock bootstrap endpoint. The first request hit the client
deadline and the Runner later recorded a timed-out job at 307,157 ms end to
end, including workspace/container setup. The existing in-container resolver
budget is 240 seconds. Its captured logs had no allowlisted package-manager
error code and Docker reported no OOM. There was no successful lock publication
or second request, so no live reuse was demonstrated.

A nearby VM sample showed a 28.13 one-minute load across six logical CPUs,
70.83% 10-second CPU pressure, 2.05% I/O pressure and no memory pressure. Host
HTTPS to the npm registry returned 200 in 6.10 seconds, including 5.80 seconds
to complete TLS. These are environment observations. The timed-out executor
was on its own network and this sample alone cannot identify the exact cause.
The executor reported zero managed containers after failure. A temporary
container with the pinned runtime and the trusted bootstrap network and resource
profile returned HTTP 200 for the registry ping and starter manifest HEAD
requests in 10.46 and 7.34 seconds, respectively. The probe used no mounts and
its container was removed. Basic registry reachability is working. This test
does not prove that full dependency resolution can finish under the VM load.

A second run began after the one-minute load declined to 15.53 and the
10-second CPU pressure to 48.68%. It kept the server resolver deadline and
isolation policy. The HTTP observer allows time for the server to finish
cleanup and report its result. A live sample of the single bootstrap container
showed 14 of 96 PIDs, 255 MiB of 1 GiB memory in use, and throttling in 162 of
368 CPU periods. VM 10-second CPU pressure was 33.31% at the sample. This shows
runtime CPU contention without PID or memory saturation at that point.

Both sequential requests in the retry returned HTTP 200. The first synthetic
project resolved and stored an 82,075-byte lock in 160,704 ms. The second
synthetic project used a distinct actor, project ID, source version and source
file content. It received identical lock bytes in 318 ms. Runner telemetry
reported `resolved` then `hit`, both with `scope: registered-starter`, and an
on-disk store event. A separate process derived the key from the live runtime
image and validated the persisted 82,075-byte artifact in 41 ms. This is a
disk read independent of the live service's in-memory cache. There were zero
bootstrap containers remaining and the active Runner was healthy with zero
restarts.

### Deployed layer eligibility preflight

The exact live FAST14B12 image computed the same registered dependency-layer
key for two separately approved synthetic fixtures using the existing persisted
lock. The proposed install input held only the canonical manifest and verified
lock. A changed lock, changed Vite configuration, or binary input excluded the
request from the shared lane. This check used a temporary in-memory fixture
signing key and created no workspaces or containers. The expected layer entry
was absent before the first authenticated browser starter run.

### Latest live preview observation

The active FAST14B12 image remained healthy with zero restarts. Authenticated
metrics showed one native startup attempt, zero successes, one failure, one
dependency-layer hit, and no install. The Runner reported 41 loopback probes
over 60,264 ms with no HTTP response and returned 503 at readiness. Its
failure-time Docker inspection and log probe were unavailable. No registered
starter layer marker accompanied the observed hit, so the layer cannot be
classified as the public starter layer from this evidence. No successful
preview was observed. A follow-up query found zero managed containers in the
dedicated executor.

### Authenticated browser starter A

The signed-in Chrome Projects page created `FAST14B12 starter acceptance A`
through the standard **New project** form with the assistant prompt blank. The
real Runner took 162,881 ms end to end to resolve and persist an 82,075-byte
project-scoped lock. It published a registered starter dependency layer before
Vite startup. The editor reached saved source v2 and
reported a terminal preview failure. Its matching Runner request returned 503
after 60,451 ms and 48 loopback probes without an HTTP response. The container
was still running, with no OOM, an empty Docker log and unavailable process
counts at inspection. Registered-layer publication is verified. A second
project's reuse and read-only mount are still open.

The browser bootstrap was project-scoped because the web route includes a
required project-bound approval file. The Runner authenticated the full seal
but then passed the approval file to the strict public-starter input selector.
That selector correctly rejected an unfamiliar root file. The local correction
selects public resolver input after the original sealed request passes the
existing authorization gate. Only that exact approval path is omitted from
the selection, and the shared resolver still receives only the registry manifest.
Correctly signed starter fixtures converge on the same input. Foreign seals
are rejected and altered root configuration stays private. This correction has
not been deployed. The 43 targeted preparation and Runner tests and both
affected TypeScript typechecks passed.

### Follow-up Linux candidate

Built a distinct development image from the verified live FAST14B12 image with
the signed-bootstrap fix and the local preview transport/diagnostics fixes.
The build supplied no network to its compile step, copied the reviewed source
and regression files at mode `0644`, and ran Runner TypeScript compilation on
the development VM. The new image is staged locally. The healthy FAST14B12
image remained active throughout the build.

- Tag: `zoebuild-dev/runner-fast14b12-followup:20261129a`
- Image: `sha256:9334594937e6282d7c694a3663b9b1c7d4e10d16646cd327077c7c804fa5edf1`
- Label: `fast14b12-followup`
- Patch fingerprint: `41ea2e74adcc227bdb24a30a0fbbd709ff925b62f32925883f2fa813e301cc11`
- Rollback image for a follow-up cutover: `sha256:268340f74d6ed70f23e89e460baddfaf503ddc49e708c4f8e330c16c7c42707a`

The user approved the development Runner cutover and authenticated to sudo in
the guarded deployer's SSH session. The deployed follow-up passed exact image
pins, dual-network and reserved authority address checks, and authenticated
health and metrics. Independent VM inspection confirmed the new image active,
healthy with zero restarts, and the previous FAST14B12 rollback image present.
Six native Mac route checks returned their expected JSON authorization denials
after cutover. Tests on the staged
image do not establish Vite readiness or browser reuse. The exact staged image
passed 108 tests across ten suites as UID 1001 with a read-only root, no network
and no host mounts. Inspection confirmed the original layers remain its base
and the runtime configuration fields used by the deployer match the active
image. The active Runner remained healthy with zero restarts after the build
and tests before cutover.

### Authenticated browser starter B after follow-up cutover

The signed-in Chrome flow created `FAST14B12 starter acceptance B` with the
optional prompt blank, after starter A's terminal result. The activated Runner
recorded `persistent-hit` with `scope: registered-starter` and completed the
lock request in 853 ms. It then recorded `registered starter dependency
layer` mode `hit`. The running preview sandbox mounted
`/workspace/node_modules` read-only, and metrics showed zero dependency
installs. This verifies both actual reuse paths on the normal browser flow
across two project identities.

Vite still did not become ready. The first B attempt reported 53 probes in
60,010 ms and no HTTP response. At the deadline the sandbox was running, with
no OOM, an empty runtime log, 758 MiB memory use against a 1,536 MiB limit,
34 of 96 PIDs, and 46 throttled CPU periods out of 605. This was observed
before cleanup. The preview ended and no container remained in the executor.

Two in-sandbox samples 18.4 seconds apart during B's retry showed port 5173
closed on IPv4 and IPv6. The Vite Node process was runnable in both samples and
accumulated 1,911 CPU ticks between them, about one busy core at the Linux
scheduler's 100 Hz tick rate. A Cloudflare `workerd` process had started by the
later sample and was waiting in `ep_poll`. The Runner transport worker was
waiting on its input pipe. The samples show substantial Node work before the
listener. A CPU profile is still needed to attribute it to a specific module.

### Signed-in rendering and warm reattachment

| Saved project and attempt | Runner total | Vite readiness | First SSR |
| --- | ---: | ---: | ---: |
| B first attempt, timeout | 80,960 ms | 60,359 ms | unavailable |
| B successful retry | 35,971 ms | 25,163 ms | 4,590 ms |
| B warm reattachment | 1,157 ms | existing listener | existing SSR |
| A successful reopen | 54,778 ms | 36,819 ms | 7,372 ms |

The signed-in Chrome preview frame showed each project's own level-one
heading, B first and A after reopening from the same editor tab. Both launches
skipped dependency installation. These observations establish authenticated
native rendering and live cross-project dependency reuse. Timings are
server-side phase durations. The warm reattachment timing measures the Runner
request. Post-acceptance metrics recorded zero dependency installs and a
healthy Runner with zero restarts.

B's previous startup failure notice was still visible after the same saved
revision recovered. The local editor now clears that notice on receipt of a
confirmed document for the same project and revision. Other Vite errors keep
their existing behavior. The UI change has targeted local tests and still
needs a browser regression run that reproduces a timeout followed by recovery.
The five targeted lifecycle, browser session, retry, renewal, and saved
revision diagnostic suites passed all 63 tests. The ZoeBuild TypeScript
typecheck passed.

The earlier automatic rollback was verified after the original image failed.
The follow-up's exact rollback image is present. A fresh live rollback drill
for this cutover has not been performed.

## Later phases

Not yet accepted: FAST14B3, FAST14C, FAST14D, FAST14E, FAST15, CLEAN2C/CLEAN3,
CLEAN5, HEALTH2C2, CLEAN6/CLEAN7, and final production-readiness verification.
FAST14B3 is next. A detached profile of the public starter can attribute work
before the Vite listener. The prepared diagnostic was withheld while the
development executor served an active preview. Repeat live timings after a
startup fix and repeat cache acceptance if the fix changes cache identity.
After the browser acceptance run, the six-CPU VM reported a one-minute load
average of 30.57 and 86.04% CPU pressure over ten seconds. Memory and I/O
pressure were much lower in that snapshot. Capture pressure alongside the next
profile to distinguish host contention from startup work.

Preview timeout diagnostics now include a bounded, one-shot Docker resource
sample in the working tree. The sample adds used memory, PID occupancy and CPU
throttling counters to the existing container state and Node process count.
Collection is failure-only, runs alongside existing Docker probes, and is
aborted after 1.5 seconds. Log text, process arguments and raw Docker stats are
excluded. This diagnostic change has not been deployed or used to establish
Vite startup performance. 36 targeted tests passed across startup diagnostics,
lifecycle and handoff suites. A further 43 Runner tests passed across preview
admission, starter dependency eligibility, workspace completion and dependency
reuse. The Runner TypeScript typecheck passed.

The local preview transport now bounds a shared Docker exec handoff, cancels
pending handoffs during teardown, and destroys sockets returned after
cancellation. Native TCP and SSR probes consume the same remaining readiness
budget, including Docker worker acquisition. This closes the source-level
unbounded wait discovered in Docker exec creation and attachment. The live
loopback timeout does not establish that this gap caused the Vite failure.
The transport changes have not been deployed. 94 targeted tests passed across
transport, lifecycle, diagnostics, handoff, dependency reuse and startup route
suites, along with the Runner TypeScript typecheck.

## Safety and scope notes

- No production deployment was performed.
- No database, project data, R2 object, persistent workspace, Docker volume, or
  ZoeLearning execution resource was deleted or changed.
- FAST14A remained healthy through candidate verification and was retained as
  the rollback image after the authorized cutover.
- The repository already contained extensive unrelated modifications; none
  were reset, cleaned, staged, or overwritten during this diagnosis.
