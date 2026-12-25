# Fast application-only rollout

This operator shortcut is separate from `../deployment/`, which remains the canonical coordinated release and activation system. Do not use the shortcut for Runner, signer, renderer, hosted-controller, shared-package, migration, or other infrastructure changes. It does not create canonical activation receipts or reconcile historical coordinated release state.

From the repository on `main`, commit and push the approved application changes. Build the immutable application image using the existing builder:

```sh
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_build.py --revision "$(git rev-parse HEAD)"
```

After `APPLICATION_BUILD=PASS`, deploy:

```sh
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py --deploy
```

`--plan` (the default) checks the receipt and live baseline without pulling or replacing containers. `--revision COMMIT_SHA` selects an earlier built commit that is an ancestor of local HEAD and a forward release relative to production. This is useful if the tool was committed after the application image was built; do not rebuild an already successful eligible application image solely to install the tool. `--repo PATH` explicitly selects the repository.

The script reuses canonical receipt, SSH, migration inventory and application source-scope functions. Only the five exact operator tooling paths are omitted from the fast application change-scope check. A tooling-only diff is not an application release. The remote deployment lock, immutable digest, container baseline, Compose delta, database backup and service health checks remain mandatory. The script retains all existing Compose overlays and adds scoped image overrides. Never remove orphan containers or prune old overlays as part of this procedure.

The fast path is not a substitute for coordinated deployment. If interrupted or blocked, inspect service health and the live revision before retrying; there is no automatic rollback. Run `python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout_test.py` for local scope and path tests. Production acceptance remains an operator responsibility.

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
