# Private production runtime admission (V1)

The checked-in `production_hosted_control.py` replaces the previously missing
operator-supplied production runtime dependency. It reuses `pilot.py`, the
ZBHOST1 dependency transport, the existing immutable release materializer and
`FencedState`. It is not a public publishing service yet.

Install the reviewed Python files (including the existing publish-pilot files)
under an operator-controlled root-owned, non-writable code directory. Run the
controller as the dedicated non-root `zoebuild-publish` account on the exact
configured host, with a dedicated rootless Docker daemon using cgroup v2 and
systemd delegation. No other containers may share this daemon for this initial
private acceptance. The daemon and the host resource limits still need live
operator acceptance. The reviewed amd64 image must already be installed by
immutable GHCR digest. The launcher never pulls images itself.

The root-owned `/etc/zoebuild-hosting/runtime.json` is a static infrastructure policy, not a customer-editable configuration. Its parent directories and file
must not be group/world writable, and the file must be readable by the hosting
account. Required keys:

- `hostname`: exact actual hosting machine hostname.
- `image`: immutable `ghcr.io/jhector1/zoeskoul-publish-pilot@sha256:...`.
- `revision`: reviewed 40-character image source revision.
- `publicDomain`: separate approved hosted-app domain, e.g. `example.com` in a
  fixture (the actual domain must be supplied by the operator).
- `maxCandidates`: integer 1–3, an initial host capacity limit, not a customer
  project or plan limit.
Project admissions are now immutable per-project `admission.json` records in the
private runtime root, created by the restricted server-owned `admit-runtime`
command from the exact pending publication and completed database preparation.
The root-owned policy no longer contains a `projects` map. Do not convert or
adopt old fixture roots; an incomplete root requires operator reconciliation.
Host policy continues to bound the reviewed image, public domain and capacity.

Private operator operations (run only on the verified hosting host after the
above configuration and code installation):

- `admit-runtime PROJECT_ID`: accept the exact bounded JSON admission over the
  restricted SSH key after the platform authorization check. The host creates
  the durable fence and immutable admission atomically with respect to other
  admissions; an interrupted initialization is denied until reconciled.
- `python3 -B production_hosted_control.py fenced-ack PROJECT_ID`: read the
  existing durable fence, without provisioning anything.
- `python3 -B production_hosted_control.py prepare-runtime PROJECT_ID`: consume
  the existing `ZBHOST1` frame and attested dependency stream on stdin. The
  exact admitted artifact is materialized, started without networking or host
  credentials, and smoke-tested with its configured HTTPS origin. Success is
  `state: private-runtime-ready`, not an activation acknowledgement. The
  fence remains zero; no route or public grant is written.

A retained candidate restarts through Docker's existing `unless-stopped`
policy. Do not automatically redispatch a lost response or delete an orphan.
Capacity, existing roots, containers and exact identities must reconcile before
any new candidate is admitted. No public listener, unrestricted network-enabled runtime, republishing, or
production `fenced-apply` is enabled. Public activation requires a separate
committed gateway and live ingress acceptance.

### Private continuation over the existing control SSH key

For the production key only, the operator may install an OpenSSH restricted
forced command pointing to the reviewed root-owned controller, e.g.
`restrict,command="/usr/bin/python3 -B /opt/zoebuild-hosting/production_hosted_control.py --ssh"`
followed by the actual public key. Never use a general shell key or copy a
private key into the source. The controller checks the exact original command;
only `admit-runtime`, `fenced-ack`, `prepare-runtime`, `renew-runtime-grant` and
`commit-runtime` followed by the exact project ID are admitted.
The exact server-owned admission initializes a genuinely empty project root. The actual code location, SSH
key, pinned known-hosts file and verified host must be installed before use.

The existing server-owned `dispatchPreparedHostedPrivateRuntime` continuation
requires the exact pending publication and its successful database-free
preparation receipt, the original verified artifact and dependency stream, and
the exact host admission created by the existing publication journal. It claims the existing BuildRun
journal before dispatch and records only the private smoke receipt. The public
Publish route remains disabled. No automatic replay or public routing is authorized by this continuation. It is not a production
publication API and requires an internal caller with the original dependency
export authority.


### Database-backed private first-publication integration

Install the complete reviewed controller module set together, including
`production_database_runtime.py`, `production_runtime_grants.py`,
`hosted_committed_authority.py`, `hosted_control.py`, `hosted_database_relay.mjs`
and the exact hosted relay pinned by `production/CONTROLLER.sha256`
(copied as `standalonePostgresRelay.ts` beside the controller). The currently
enrolled relay is reproduced from the immutable reviewed bytes in
`production/deployment/recovery-evidence/standalonePostgresRelay.7e8560ac.ts`;
Runner-only verification changes do not change this controller archive. Do not
edit this historical input. A future hosted relay upgrade requires a separate
coordinated review of the controller's complete import closure. Keep this entire
code directory root-owned, with no group/world write permission. Include all
existing imported helper modules. The accepted image is reused, not rebuilt.

The dedicated hosting account must have a private mode-0700 `.zb-db-upstream`
directory with its own mode-0600 `postgres.sock`, connected to the independently
verified application PostgreSQL cluster. Production uses its private cluster
transport, not the local Mac SSH tunnel. The raw socket is mounted only into
the trusted sidecar, never the generated application. The sidecar adds 128 MiB
memory, 0.5 CPU and 48 PIDs per database-backed candidate; account for this in
host capacity before admission. The application receives only the read-only
stable relay directory and runtime-only role URL; Docker retains that runtime
credential in its trusted container configuration. No separate credential
file is created. Keep Docker socket access restricted to the hosting account.

The existing independent production worker renews an exact ten-second grant
while the selected operation is pending or its exact deployment is committed.
It requires the immutable host admission, root-owned host policy and restricted SSH key. The Compose
worker has read-only mounts for the operator-provisioned key and pinned host
keys under `/opt/zoeskoul/secrets/`; create neither from untrusted input nor
from repository contents. Actual secret values, file access by the worker UID,
and the verified host identity require operator acceptance. No browser or
frontend heartbeat renews database access. Denied or expired grants close the
relay; restart recovery waits for a fresh grant with the original binding.

`commit-runtime` verifies the retained artifact, exact image, container and
relay under the existing provider lock. The platform CAS then records the
acknowledgement. This is still an internal private continuation: it does NOT
admit public routing, a durable
publication queue, second publication, or production deployment. Do not enable
public readiness flags or remove existing release gates on the strength of
these source tests. Actual production host, SQL grant projection, renewal,
sidecar restart and integrated publication need live acceptance.
