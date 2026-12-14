# ZoeBuild application vs. ZoeBuild runner

- The **ZoeBuild application** is hosted with Zoéskoul Web under `hosts/web/`.
- The **ZoeBuild execution runner** is independently deployed from `hosts/runner/zoebuild/`, using the same runner application image as Learning but a separate rootless Docker executor and workspace.
- Runner-agnostic deployment/cleanup helpers are in `hosts/runner/shared/`.
- `hosts/runner/gateway/` routes the existing Runner domain's `/build/*` endpoints only to the ZoeBuild pool, and `/sessions/*` to Learning.

This directory retains the ZoeBuild ingress-signer source and the canonical coordinated deployment entrypoint. Pool execution policy is configured by the ZoeBuild runner's `.env` and enforced in the runner backend. There is **no separate worker-policy.json** or duplicate runner implementation.

## Canonical production deployment entrypoint

Use this directory's existing `deploy.sh` for coordinated ZoeBuild Web, worker,
private authority, ingress signer, Runner and hosted runtime releases. The
implementation lives in `production/deployment/`; there is no second public
production deploy entrypoint. Run `deploy.sh self-test`, `catalog-status`,
`prepare`, `status`, `logs`, or `resume`. The explicitly approved V1 technical
`deploy` and `cutover-status` commands are documented in
`production/deployment/README.md`. Automatic rollback and customer acceptance
remain blocked pending live validation.
The existing Web and Runner host-specific scripts are retained as scoped tools;
do not invoke their mutating paths to bypass this release gate. ZoeSkoul Web and
Learning deployment entrypoints remain independent and unchanged.

Use `deploy.sh cleanup --dry-run` for the shared image-retention preview.
The target is current plus previous compatible healthy release per image family;
cleanup remains blocked until the coordinated activation journal is implemented.
