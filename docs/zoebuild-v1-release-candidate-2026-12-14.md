# ZoeBuild V1 release-candidate implementation record

Last updated: 2026-12-14 (America/Chicago)

This is the current implementation plan and release handoff for the
`release/zoebuild-v1-candidate-20261212` working tree. Earlier completion and
reliability reports remain historical evidence. This record does not authorize
a production deploy, Cloudflare write, Stripe charge, credential rotation,
customer-data deletion, or Fly.io retirement.

## Outcome and remaining boundary

The repository now has one source path for development preview, generation,
independent application databases, publication, retained release management,
public application transport, billing policy, and coordinated deployment. The
remaining local gaps found in this pass were implemented for database-free
release reclamation/reactivation and custom domains. The working tree also
contains the previously accepted commercial, media, full-stack publication,
streaming/WebSocket, hosting-resource and routine-deployment changes; none were
reset or duplicated.

This is a source-accepted release candidate, not a completed live V1 launch.
Cloudflare/DNS/SaaS configuration, live browser preview acceptance, the existing
pending publication recovery, production schema application, immutable image
builds, and coordinated activation still require external access and separate
authorization. Database-backed retained releases are deliberately not removed:
their runtime credential is held only in the retained container configuration,
and the current contract does not yet prove safe reconstruction after removal.

## Source-grounded inventory

| Area | Canonical implementation reused | Current state |
| --- | --- | --- |
| Saved source and generation | `apps/zoebuild` durable worker/checkpoint, verified source revisions, generation recovery | Implemented; unchanged authority |
| Development preview | Native Runner preview, durable browser grants, admission challenge, HMR, managed media | Implemented; Fly remains rollback/current transport until live migration acceptance |
| Full-stack apps | TanStack runtime bundle, standalone PostgreSQL coordinator, Prisma migration executor, encrypted secrets, private runtime | Implemented for database-free, PostgreSQL, Shopify and hybrid contracts |
| Publication | Hosted publication journal, fenced activation, retained artifacts, private runtime, gateway | Implemented; interrupted operations remain recoverable without source/database recreation |
| Application transport | Fixed/chunked/streaming HTTP, SSE bounds, uploads, bounded WebSockets | Implemented locally; public provider canary still required |
| Hosting capacity | Rootless Docker, exact resource policy, capacity lock, controller packaging/upgrades | Implemented; reviewed budgets are operational, not commercial switches |
| Release lifecycle | Immutable retained release directories and fenced rollback | Added durable static-release reclaim/reactivate recovery states |
| Custom domains | Existing hosted hostname, entitlement and Cloudflare edge/gateway paths | Added one durable domain model/service/UI/provider integration; no parallel routing service |
| Billing and Admin | Immutable catalog revisions, Stripe price bindings, signed webhooks, credit wallet/ledger, resource ledger, capability-policy revisions | Reused; current dirty baseline completes checkout/recovery/UI and database-driven switches |
| Deployment | `zoe-infra/hosts/zoebuild/deploy.sh` and `production/deployment` journals/coordinator | Reused; all local acceptance remains behind this entrypoint |

No obsolete live provider, database or customer-state implementation was
deleted. The Fly preview path remains intentionally retained for rollback.

## Implemented in this pass

### Retained production lifecycle

- Each retained release has an atomic `lifecycle-v1.json` identity and monotonic
  sequence.
- Inactive database-free containers move `running -> reclaiming -> reclaimed`
  only after the activation fence stops selecting them.
- Retained rollback moves `reclaimed -> reactivating -> running`, rebuilds the
  exact container from immutable retained `dist`/`node_modules`, rechecks host
  resources, identity and smoke health, and never regenerates source.
- Exact replay finishes a crash between container removal and the durable final
  state. The global capacity lock serializes allocation, reclaim and wakeup.
- Active releases are never selected by traffic idleness. Database-backed
  releases and their relays are retained because removing the Docker-held
  credential would make exact rollback unrecoverable.

### Custom domains and SSL control plane

- Added `BuildCustomDomain` with durable owner history, unique hostname/project
  binding, provider identity, DNS/SSL status, validation records, operation
  identity/status, removal evidence and reassignment protection.
- Added strict ASCII hostname normalization and reserved platform/test suffix
  rejection; no registration or transfer behavior is implied.
- Added a Cloudflare for SaaS provider adapter with fixed API scope, bounded
  responses/timeouts, exact record parsing, find-before-create recovery,
  separate read/write tokens and an explicit dated activation review marker.
- Added owner-scoped GET/connect/reconcile/remove API behavior and project UI
  showing CNAME, ownership/certificate records, hostname/SSL state, plan denial,
  refresh and removal.
- Provider deletion or missing state cannot remain route-ready. A removed row
  retains its owner, preventing a different tenant from silently claiming it.
- The production route snapshot includes a domain only when provider and SSL
  are active, the operation succeeded, the project release is committed, and
  the owner still has the `custom_domain` capability.
- The edge and private gateway preserve the original HTTPS customer origin,
  recheck the current grant, reject cross-tenant/unknown/reserved hosts, and
  continue enforcing Secure host-only response cookies.

## Migration and configuration requirements

Apply the additive migration through the existing migration authority before
deploying application/controller code:

`20261215010000_zoebuild_custom_domain_lifecycle`

It creates no provider resource and performs no backfill or destructive table
change. Rehearse it against the isolated clone and verify the migration ledger
before application activation. The route-grant query intentionally refuses to
emit new snapshots unless this migration is recorded as applied.

Custom-domain provider activation requires all of these, supplied only to the
ZoeBuild application role:

- `ZOEBUILD_CUSTOM_DOMAINS_ENABLED=1`
- `ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW=cloudflare-saas-2026-12-14`
- `CLOUDFLARE_ZONE_ID=<32 lowercase hex>`
- `ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET=connect.zoebuild.site`
- `CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN=<read-only scoped token>`
- `CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN=<distinct write-scoped token>`

The Worker additionally requires the reviewed
`CUSTOM_HOSTNAME_MODE=cloudflare-saas-v1`. It remains `disabled` in
`wrangler.candidate.json`. Existing preview/edge secrets are not reused.

Reviewed hosting budget remains:

- memory: 2,048 MiB
- CPU: 3,000 millicores
- PIDs: 512
- required memory headroom: 3,072 MiB
- required disk headroom: 10,240 MiB
- required free inodes: 100,000

## Rebuild scope

- Rebuild the ZoeBuild application/service image because application routes,
  UI, provider logic, generated Prisma client and route-grant query changed.
- Install a newly content-addressed hosting controller bundle because gateway,
  route-grant and runtime lifecycle sources changed. The runtime application
  image itself is unchanged by these controller-only edits.
- Deploy a new version of the Cloudflare Worker only after provider activation
  review; retain its prior version ID for rollback.
- Rebuild the ingress signer image for the consolidated working tree because
  pre-existing accepted signer changes are present.
- No ZoeBuild Runner service or Runner execution-image rebuild is required by
  the changes in this pass. Use the broader release manifest if other accepted
  Runner changes are included later.

## Security review findings

- Owner/project scope, committed deployment, current entitlement and provider
  readiness are independent gates; none substitutes for another.
- Read and mutation provider credentials must be distinct and are never logged
  or returned to the browser.
- Domain claims are durable and tenant-bound. Provider operations are
  recoverable by exact lookup before create; status reconciliation is bounded.
- The Worker is not domain authority. Arbitrary external Hosts reach no project
  unless the current committed grant contains that exact hostname.
- Customer origin is preserved for application CSRF/auth decisions. Cookies
  with `Domain` or without `Secure` are rejected at the production gateway.
- Container reclaim/wakeup uses exact names, labels, image identity, immutable
  mounts and the existing fence/capacity locks. No broad prune is introduced.
- No production credential, payment, database write, Cloudflare write or live
  customer operation was performed for this record.

## External prerequisites and blockers

1. Apply/rehearse the migration and build immutable application/controller
   artifacts from the final reviewed revision.
2. Re-run read-only provider inventory. The latest supplied inventory reported
   no `publish-origin.zoebuild.site`, `preview-origin.zoeskoul.com`,
   `connect.zoebuild.site`, wildcard Worker route or SaaS custom hostname.
3. Confirm Cloudflare for SaaS plan/payment eligibility, create the fallback
   origin/DNS/route through a separately approved provider change, and use
   narrow read/write tokens.
4. Complete real Worker/Tunnel HTTPS, upload, streaming, WebSocket, hostname,
   certificate and rollback canaries before enabling routing.
5. The exact `zoebuild.site` PRIVATE PSL rule was absent in the last preflight.
   Complete real-browser cookie/site isolation and HMR acceptance before moving
   previews or retiring Fly.io.
6. Recover existing publication operation
   `9af059d7-2a31-4a35-80da-cf78918fa47c` for project
   `cmxnt4kdu00010xmcpynjvq7u` using its existing preparation/admission evidence.
   Do not recreate its database, clear its journal or start a new operation.
7. Run Stripe provider/live-catalog verification separately. Local tests must
   remain test mode or fixtures; no real charge is authorized.

## Canonical preparation and activation outline

All commands are routed through the existing entrypoint. Exact plan/image/hash
arguments must come from the reviewed release receipts:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh self-test
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-resource-preflight \
  --budget-file /path/to/reviewed-budget.json
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-edge-preflight --provider
bash zoe-infra/hosts/zoebuild/deploy.sh baseline-status \
  zoe-infra/hosts/zoebuild/production/deployment/release-v1.json

# After immutable images, migration plan, hosting plan and source revision are reviewed:
bash zoe-infra/hosts/zoebuild/deploy.sh update-stage "$BASELINE_MANIFEST" \
  --release-sha "$RELEASE_SHA" --app-image "$APP_IMAGE" \
  --migration-plan "$MIGRATION_PLAN" --hosting-plan "$HOSTING_PLAN"
```

Preparation/staging is not activation. Use the matching `update-prepare`,
`update-bind`, status and activation commands documented by
`production/deployment/README.md`, always with the identical content-addressed
inputs and explicit maintenance/no-auto-rollback flags. Do not use host-specific
scripts to bypass this coordinator. Cloudflare writes remain a separate
explicitly authorized step because canonical provider mutation tooling is not
yet present in `deploy.sh`.

## Rollback procedure

1. Stop new admission with the existing coordinator and let fenced operations
   settle; do not delete releases, databases, media, checkpoints or journals.
2. If failure occurs before schema publication/customer writes, use the exact
   recorded application/controller rollback plan. If migration or writes make
   compatibility uncertain, keep services fenced and perform forward recovery.
3. Restore the prior immutable application/service image and the retained
   controller/config only through the coordinator's recorded rollback/status
   commands. Never use `docker prune` or broad file removal.
4. Restore the prior Cloudflare Worker deployment/version and retained DNS route
   only through a separately approved provider rollback. Verify propagation;
   already-open connections may briefly retain the newer version.
5. Re-run readiness, committed canonical-host routing, one database-backed app,
   custom-host negative tests and preview/HMR acceptance before reopening.

## End-to-end live acceptance checklist

- [ ] Exact revision, migration bytes, image digests, controller bundle and
      configuration hashes match reviewed receipts.
- [ ] Isolated migration rehearsal and live pre-migration ledger/identity checks
      pass; migration applies once.
- [ ] Hosting controller upgrade preserves every admission, retained release,
      database relay, grant directory and immutable mount.
- [ ] Existing pending portfolio operation reconciles to the original operation
      and committed public URL without database/source recreation.
- [ ] Canonical site supports auth, API/database reads+writes, upload, streaming,
      SSE, WebSocket, update, unpublish and retained rollback.
- [ ] Custom domain shows ownership/DNS instructions, reaches active hostname
      and SSL states, serves the exact tenant, rejects foreign Hosts, and can be
      removed without reassignment or stale routing.
- [ ] Preview admission, cookie isolation, HMR reconnect, source recovery and
      two-tenant negatives pass in real browsers before Fly retirement.
- [ ] Free allowance, paid subscribe/upgrade/downgrade/cancel, test-mode credit
      purchase/webhook idempotency, balance/history, storage and Admin policy
      revision/audit behavior pass against reviewed provider fixtures.
- [ ] Health, drift, logs and durable journals are accepted; rollback is proven
      before admission reopens.

## Local verification record

The final handoff must include fresh output for ZoeBuild typecheck/full Vitest,
database build, hosting-resource, Cloudflare-edge and deployment self-tests,
and `git diff --check`. Loopback integration tests may need the authorized host
network boundary; that fact must be reported, not converted into a skip.

## Manual continuation: authenticated publication origin

The operator's live enrollment and negative HTTPS acceptance confirmed the
existing production Tunnel configuration version 1, reserved origin CNAME,
private Web-to-Infra transport and expected 404. The new source replaces the
unpublished same-zone DNS override candidate with a fixed-origin, HMAC-bound
original hostname and an exact-host synthetic canary. The production gateway
still requires current committed route grants. Grant renewals can now add or
remove custom hostnames without changing immutable owner/release/fence identity.
The canonical `deploy.sh` supports local key generation, admission-only key
staging, direct authenticated HTTPS proof and canary config/probe rendering;
see the host README. The candidate remains disabled. No provider write or live
controller activation is authorized by source acceptance. Before first live
publication, refresh the admission snapshot and resource headroom, rehearse the
custom-domain platform migration on an isolated DB, use the existing reviewed
routine application/controller update and worker-only runtime dependency export,
then verify the signed origin and exact Worker canary. Retain the existing
portfolio admission and database. Worker provider activation/rollback, occupied
controller replacement, database-backed reclamation, full custom-domain
reconciliation and actual paid commercial flows remain separately unaccepted.
