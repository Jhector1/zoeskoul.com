# Runner execution pools (development refactor)

One TypeScript runner image, two independently authenticated-by-platform, rootless execution pools:

- `zoeskoul-learning/`: `/sessions/*`, Judge0, short-lived sandbox execution.
- `zoebuild/`: `/build/*`, React/Vite previews, verified dependency layers and builds.
- `gateway/`: sole public ingress; path-routing through one existing `RUNNER_DOMAIN`.
- `shared/`: common Compose definition, deploy, smoke tests, cleanup and validation.

**No database/source-version migration is performed.** This is a development-environment cutover. Existing runner containers are stopped and recreated; old running previews do not survive. No `docker volume prune` and no Docker-wide `image prune -a` during deploys.

## Managed production boundary

The development commands below are not the production release authority.
HK3C3A refuses legacy pool mutation on the canonical Web/Infra host or a
host with the housekeeper installed, including pinned deployments and the
historical migration script. Read-only checks remain available. Do not copy
these updated entry points into production independently; the Learning pool
requires a qualified release adapter before its old writer is retired. See
`../../production/HOUSEKEEPER.md` for the release-admission scope.

## Required preflight

1. Install patch in *both* `zoe-infra` and the Zoéskoul application repo, then run the app runner tests. Build and publish the runner image that contains `executionPoolGuard.ts` before enabling the two-pool architecture.
2. Make sure the old rootless Learning daemon is healthy.
3. On Ubuntu, provision a second rootless daemon: `./setup-zoebuild-executor.sh --install`. This creates `zoebuild-exec` and its own Docker socket; it does **not** repurpose the Learning Docker daemon.
4. With original `hosts/runner/.env` present, run `python3 prepare-dev-env.py` to create three separate `.env` files (mode `0600`). Review them locally, never upload them. It intentionally does not copy Judge0 DB credentials to ZoeBuild. Both execution pools use the existing shared platform authentication credentials pending a separate platform-client credential split.
5. Disable old maintenance before cutover: `sudo systemctl disable --now zoeskoul-runner-storage-maintenance.timer` (if installed).
6. Stop old development Compose stack before deploying the new gateway (to release ports 80/443): use the *old* `hosts/runner/docker-compose.yml` or the old Compose project (`runner`). Do not run `down -v`.
7. Validate `./deploy.sh --check`, then `./deploy.sh all`. The `all` command creates the shared private ingress network, deploys Learning, ZoeBuild, and gateway in that order.
8. After verification: `./install-maintenance.sh` sets independent Learning hourly and ZoeBuild six-hour scoped rootless cleanup timers.

## Security invariants

- Caddy routes `/build/*` only to ZoeBuild; other requests go to Learning. The runner enforces the same allow-list itself (`executionPoolGuard.ts`).
- Two rootless Docker sockets must have different owners and paths; pools must have different workspaces. Every pool checks isolation and refuses system Docker as an executor.
- Runtime and runner images share source, but rootless daemon image stores, sandbox containers, and workspaces are separate.
- The public Caddy gateway alone binds host ports. Internal runner services have no published ports.
- Neither pool deletes workspaces based on directory mtime: a workspace might still belong to a live session. Existing application-level TTL / workspace quota remains responsible; a future safe host-side workspace sweeper must check authoritative live ownership before deletion.
- Rootless executor cleanup is pool-scoped. ZoeBuild retains its Docker images and verified dependency layer directory; Learning prunes stale stopped containers, dangling images, and build cache.
- `RUNNER_PUBLIC_SMOKE=false` by default so VM-local dev smoke won't misreport a known external TLS/network issue; enable true for release acceptance. Gateway config check remains mandatory.

## Resource caveat

Both pools still share the VM's physical CPU, memory, and storage. With ~3.8 GiB VM RAM, do not raise build/runner concurrency until load tests validate the capacity; the `512m` default per runner is deliberately conservative.

## Operational commands

```
cd /opt/zoeskoul/zoe-infra/hosts/runner
./deploy.sh --check
./deploy.sh all
./smoke-test.sh
./storage-audit.sh
```

No automatic deployment or systemd changes are performed by the patch installer.

## Learning routine-release admission (HK3C3I)

The Learning Runner now requires a root-owned operator marker in production
(`NODE_ENV=production`, `RUNNER_EXECUTION_POOL=zoeskoul-learning`). The Learning
Compose service alone mounts `/etc/zoe-housekeeper/learning-runner-admission`
read-only at `/run/learning-release-admission`. The directory must be owned by
UID 0, mode 0755; its empty `open` file must be owned by UID 0, mode 0644,
with one link. A missing file in a valid directory is deliberate closure;
missing or invalid directory, invalid file or inaccessible state denies starts
but is not evidence of deliberate closure. Neither a request nor a forwarded
header may change the marker. Do not mount it in student executors.

For an **unmanaged development host only**, provision the new directory and
marker before the existing development deployment. Do not overwrite an existing
marker, change its ownership to a learner, or reopen a deliberately closed
fence. A first installation on a managed production host requires a separately
qualified transition: the old running image does not implement this fence, and
its Compose configuration does not include the mount. Do not install or open
this marker on production using the development deployment instructions.

Normal and signed-admin starts, including the per-owner start queue and
mutating IDE ownership claims, share one admission boundary. Closure does not
cancel, reclaim or time out an already-admitted session. Existing input,
streaming, heartbeat and cancellation remain available; Judge0 is independent.
Admission exceptions for new standard/admin starts return HTTP 503.

The existing authenticated `/health` route additionally exposes
`learningRelease` only to the actual loopback socket with actor
`operator:learning-deployment-v1` (normal service authentication still applies).
It includes explicit marker state, queued/in-flight starts, active session
count, pending session slots and retained session records. `sessionRegistryIdle`
is true only for deliberate closure with all those counts zero. This is not
an authorization to restart: the native release controller must additionally
prove exact mounted configuration, rootless execution resources, outstanding
cleanup, operator state, retained services, revision and image admission.

Offline policy test (Node 22+, no Docker access):

```
node --experimental-strip-types --test apps/runner/scripts/learning-release-admission.test.mjs
```

### HK3C3J: routine Learning activation boundary

The authenticated loopback-only health response now also includes
`learningReleaseWork`: scheduled/in-flight cleanup, session teardown,
underlying verifier Docker operations, verifier uncertainty, admin-lab switch
and detached unified reservation configuration. Administrative filesystem
verification and enabling admin labs use the same admission permit. A timed-out
verifier can still have a live Docker request; its uncertainty is sticky for
this process and blocks routine deployment. Never clear it by restarting.

`production/deployment/learning_release.py` (under the ZoeBuild host tooling
for historical reasons) is a host-local routine release library. Its caller
must own the canonical deployment lock and verify CI provenance, source
compatibility and the exact reviewed plan before activation. It supports only
an existing single Learning Runner with the **HK3C3J** runtime proof and the
already-mounted HK3C3I gate. It reserves the canonical release slots, pulls the
approved rootful image, closes only the validated operator marker, and waits
for zero sessions, permits, cleanups, teardowns and verifier activity.

The read-only drain also independently checks the live mount identities,
dedicated rootless Docker daemon, all containers (including stopped), all
volumes, custom networks and workspace contents. Unknown resources, uncertain
verifier operations, configured detached unified reservations, an enabled admin
switch or unreachable evidence block restart. Only known empty metadata
folders are permitted. No force-stop, reaper, prune or data removal is used to
obtain a proof. The first transition to this protocol is NOT implemented here.

Only the Runner service image/pull policy may change in the full rendered
Learning Compose project. Judge0 API/worker/DB/Redis, gateway and Build Runner
must retain their exact running identities. Build and Learning rootless daemon
identities must differ. Before reopening, the exact candidate must be running,
closed and idle with its approved persistent overlay. A durable open intent
binds the candidate identity; a lost response can finish without recreating it
or closing a gate after new sessions have started. Failures keep the release
reservation; no blind rollback or manual marker reopening is supported.

Operator CI/approval transport and the initial fence-aware migration remain
separate prerequisites. Do not install or invoke this library on production
from this source checkpoint. The dedicated daemon and retained service names
must also be confirmed in staging; unsupported topologies fail closed.
