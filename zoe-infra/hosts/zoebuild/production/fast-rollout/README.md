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

The script reuses canonical receipt, SSH, migration inventory and application source-scope functions. Only these three exact operator tooling paths are omitted from the fast application change-scope check. A tooling-only diff is not an application release. The remote deployment lock, immutable digest, container baseline, Compose delta, database backup and service health checks remain mandatory. The script retains all existing Compose overlays and adds scoped image overrides. Never remove orphan containers or prune old overlays as part of this procedure.

The fast path is not a substitute for coordinated deployment. If interrupted or blocked, inspect service health and the live revision before retrying; there is no automatic rollback. Run `python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout_test.py` for local scope and path tests. Production acceptance remains an operator responsibility.
