# Fast image-only rollout

Use the existing fast operator path to replace only selected, already-built
platform images. It does not run a coordinated activation. It does not consult
Fly, preview, generation, media or publication workloads, close admission,
run a database backup or migration, or change feature switches. The explicit
accepted renderer pin transition below is the only non-image override. Active jobs and
sessions may be interrupted. Use the coordinated release when draining, backups,
application acceptance or a hosting-controller/runtime transition is required.

From the Mac repository on `main`, after the candidate build completes:

```sh
f=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py
python3 -B "$f" --deploy --platform-images --revision <built-commit>
```

`--platform-images` selects all available platform images from the verified build
receipt (Runner, Shared Web, ingress signer and three ZoeBuild application
services). An included hosted runtime candidate is **not activated**. Existing
renewal, receiver, gateway and customer containers are not recreation targets.
Without `--platform-images`, the original application-only receipt and source
scope restrictions remain. `--plan` (default) only inspects target identity and
Compose configuration. `--revision` selects an existing built commit reachable
from local main; the operator may install this tooling without rebuilding images.

For a built release with a new Runner and a separately host-accepted renderer,
append `--renderer-image-id sha256:<accepted-local-id>` to both plan and deploy.
The root-owned renderer acceptance receipt must bind to the current healthy
Runner container, candidate revision, committed renderer source and sandbox
profile, and the exact rootless engine. Both previous and candidate renderer
images must already be present. The pin override is isolated to the Runner;
its image-only overlay and retention journal remain unchanged. The receipt is
revalidated under the host deployment lock before replacement. No automatic
replay after partial activation. Renderer image pruning is not performed by
this transition.

The same implementation handles both scopes. It preserves the exact Compose
inputs, adds only scoped image/pull-policy overrides (and the explicit accepted
renderer pin when requested), reuses images already on
host, and invokes `up -d --no-deps --no-build --pull never --force-recreate` only
for selected services. No image deletion or orphan removal. Basic host, digest,
Compose identity and deployment lock checks prevent replacing the wrong service.
Root-only journals record the previous images and replacement attempts. The
result means image replacement, not healthy application acceptance; health is
reported without waiting for workloads or blocking subsequent services on it.
If a Docker operation fails, the deployment may be partial; inspect the journal
and live service status. No automatic rollback. Test application and publishing
separately after replacement. No new build is necessary solely for this tool.

Run `python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout_test.py`
for local tests.

## Existing-central Accounts-only upgrade (HK3C3E)

After consolidated housekeeper installation and qualification, review the
independent Accounts image upgrade without production mutation:

```sh
f=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py
python3 -B "$f" --plan --revision "$REVIEWED_SHA" \
  --accounts-run-id "$ACCOUNTS_CI_RUN_ID" --accounts-project "$EXISTING_PROJECT"
```

Use the actual existing Compose project from the live Accounts service label.
Only after reviewing the exact CI receipt and `ACCOUNTS_DIRECT_PLAN_SHA`,
repeat with `--deploy` and `--approve-accounts-plan "$REVIEWED_PLAN_SHA"`.
Do not pre-stage: the direct admission transaction reserves and pulls the
candidate. Only independent Accounts source changes and unchanged schema are
accepted. Both actual image schema fingerprints must match. The central
health probe must pass before and after single-service replacement and at
finalization. Requests may be interrupted; no full OAuth/session acceptance,
automatic rollback, migration or first authority activation is provided.
Partial replacement remains fenced. Do not run on production until qualified.

## Fast occupied hosting-controller upgrade (V15.4 reviewed successor)

The retained legacy controller rejects valid large-media artifacts. The canonical
controller is pinned in `CONTROLLER.sha256` and is packaged by `../package-hosting.py`.
The original admission-only adapter is not suitable when committed customer
containers and database relays coexist with an uncommitted admission. This tool
uses the canonical occupied-gateway transition and independent renewal proofs.

Run from the **Mac repository on main**, without local sudo. Supply the exact
previous reviewed V15.4 `update-prepared` receipt hashes on both hosts, the
currently deployed application-only build receipt revision, and each explicitly
reviewed fence-zero, static admission (`PROJECT=OPERATION`). Do not invent or
infer admissions from the live executor. For example:

```sh
f=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py
python3 -B "$f" --plan --revision <live-app-revision> \
  --web-prepared <web-prepared-sha> --infra-prepared <infra-prepared-sha> \
  --admission <project>=<operation>
```

`--plan` authenticates both hosts, transfers only the hash-pinned source package
to temporary private directories, takes both canonical `deployment.lock` locks,
validates the immutable controller and exact stable mixed inventory, independent
renewal coverage, Web app build receipt and live services, and performs the
canonical read-only gateway preflight. It does not stop or recreate services,
install a controller, renew grants, dispatch a publication, or change policy.
`HOSTING_FAST_PLAN_SHA256` is the hash of the exact scope and source bytes, not
an authorization to switch. Review the output before invoking deploy.

Repeat the same command with `--deploy --plan-sha <reviewed-plan-sha>
--accept-forward-recovery` instead of `--plan`. Any stable baseline drift
requires a new review. The Web app, generation worker and private authority
are stopped with their original restart policies journaled (and restored only
on confirmed success or a proven pre-mutation abort). The independent renewer
continues serving the existing grants. The canonical occupied-gateway switch
keeps customer containers and database relays in place and drains the old
listener. The exact same Web containers are then restarted. Expect temporary
ZoeBuild editor/API downtime. There is no app build, Runner replacement,
customer runtime replacement, migration, resource-budget change, or automatic
publication retry.

**Recovery limitation:** the canonical occupied transition is a forward
transaction; the admission-only rollback is not valid for this mixed executor.
`--rollback` explicitly refuses rather than pretending to provide an unsafe
reverse switch. On an ambiguous stop or controller mutation, preserve the two
root-only `HOSTING_FAST_JOURNAL` paths and canonical subjournals. Do not blindly
reopen Web or retry, change the old controller's constants, or delete any
admission, grant, publication history, controller directory or customer runtime.
Use the canonical coordinated recovery review before performing further writes.
A proven pre-controller-mutation failure can reopen the same Web services.

After a verified switch, use the existing publication recovery flow on the same
source revision and test both the new website and retained customer websites.
A successful controller proof is not a publication or browser acceptance test.
Retained database relay containers keep serving only when their `/code` mount
is an earlier immutable `/opt/zoebuild-hosting-<16hex>` directory whose relay
files are byte-identical to the current controller; arbitrary paths or changed
relay bytes remain rejected and require an explicit controller transition.

The exact V15.4 predecessor/successor and reviewed database coverage are
intentionally restricted; this is not a general arbitrary-controller deployer.
`--bundle` may select the previously reviewed bundle instead of packaging.

Run `python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade_test.py`
for operator tests, plus the canonical retained snapshot and gateway suites.
