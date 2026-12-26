# ZoeBuild App placement — Web host, not runner

## Physical split

- **Web host (Contabo):** Zoéskoul Web + ZoeBuild App + ZoeBuild ingress signer,
  existing Zoéskoul auth and database. ZoeBuild is an **opt-in Compose overlay**:
  `docker-compose.zoebuild.yml` rather than editing the existing Web deployment.
- **Runner host (VirtualBox staging / runner VPS):** Learning Runner, Judge0,
  and existing runner-managed website builds and Vite previews. No ZoeBuild App
  or ingress-signer container should be started on this host.

## First use — no automatic deployment

1. Ensure the WEB HOST has checked out `zoe-infra/hosts/web` in its sparse checkout.
   Do not change the Runner checkout or its locally modified Caddyfile.
2. Copy `.env.zoebuild.example` to `.env.zoebuild` and
   `.env.zoebuild.app.example` to `.env.zoebuild.app`, both mode 0600.
   Use real independent secrets; both Compose and Caddy must share ONLY the
   edge-auth secret, while only signer and App share the HMAC signing key.
3. In `.env.zoebuild.app`, point to the **existing Zoéskoul Web PostgreSQL
   database on `zoeskoul-postgres17:5432`**, using compatible schema and existing shared
   auth/session configuration; do not create a second auth implementation.
   Verify private runner API connectivity and all provider credentials separately.
4. Confirm the **real** edge Caddy is on the Compose external `public` network;
   copy and import `Caddyfile.zoebuild.fragment` ONLY after verifying header
   stripping, edge-only reachability, domain and client-IP trusted proxy chain.
   Load the edge secret into Caddy through its own approved secret environment.
   No automatic Caddy change is made by `deploy-zoebuild.sh`.
5. Confirm schema migration status read-only before authorizing a deployment.
   The application deploy script does NOT run migrations or enable Shopify.
6. Set all three `.env.zoebuild` confirmation flags to `yes` only after actual
   verification; `--check` is still required and does not replace inspection.
7. `./deploy-zoebuild.sh --check` performs read-only preflight checks. The
   former web-only activation is now blocked because it would omit the independent
   generation worker and private authority. No environment flag bypasses this.
   Do not use a direct Compose `up` as a workaround.

Neither `./deploy.sh` (existing Web deploy) nor the Runner's deploy script is
modified. Existing Web Caddy/Runner networking, Judge0 and containers are not
restarted by ZoeBuild's overlay deployment.

## GitHub publication

The existing manual `build-zoebuild-image.yml` workflow builds the two
images from Git SHA. This deployment defaults to the latest **successful
manual main-branch workflow**, not newest Git commit or a mutable `prod` tag.
Publishing images is separate from deployment. `--check` does not pull images.

## Disable-by-default gates

`ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED=false`,
`ZOEBUILD_SHOPIFY_ACCEPTANCE_RUNTIME_GATE=''`, and
`ZOEBUILD_PUBLISH_ENABLED=false` are hardcoded at Compose service boundary.
Shopify is not production accepted: real store/test checkout and database
migration application remain unverified.

No new VPS or separate rootless Docker worker is introduced by this patch.

## Admin workspace support sessions (permanent production gate)

Administrator workspace support is permanently enabled in production with
`ZOEBUILD_ADMIN_SUPPORT_ENABLED=1` in the existing Web `.env`. Keep this flag at
`1`; it survives ordinary deploy, rollback, `docker compose` recreate and
reconcile because it is read from the operator-provisioned env file, never from
a deployment-generated artifact. It is a Web-side gate only: the ZoeBuild app
does not read it. Actual session entry still requires the administrator's user
ID in the comma-separated `ZOEBUILD_SUPPORT_ADMIN_IDS` allowlist on the ZoeBuild
app (`zoe-infra/hosts/web/.env.zoebuild.app`); an empty allowlist means no
administrator can enter, even with the Web gate on.

Support sessions default to **120 minutes** and administrators may extend an
active session by another 120 minutes repeatedly. The duration and extension are
server-owned values read from the versioned `builder_operational` platform
capability policy (`PlatformCapabilityPolicyRevision`/`Head`), not from client
input or a mutable setting. Absence of a published revision falls back to the
built-in 120-minute defaults. Every exchange, read, extension and revocation is
audited to `ZoeBuildSupportAudit`, and each extension revalidates the
administrator role and the still-active session server-side. No credential or
allowlist is committed; populate these values through the existing operator
procedure.

## Native editor release selection and Admin flag monitoring

For a native-HMR build, dispatch `build-zoebuild-image.yml` with `native_hmr=true` on the exact reviewed main SHA. Check the app digest (tag `<sha>-native-hmr`), signer digest (tag `<sha>`), and Runner digest (tag `sha-<sha>`) against the workflow receipt before any activation. The opt-in deployer accepts `--check --native-hmr <sha>`; it never chooses the native variant implicitly. The signer stays on the matching unsuffixed SHA. This corrects image selection only; the existing tag-based deployer still needs an explicit digest/rollback acceptance gate before production activation.

Admin `/zoebuild/feature-flags` reads Web's existing authenticated Admin API. Web requests the app on the private Compose network; the app queries the dedicated Runner's existing authenticated health endpoint. Install an independently generated, matching 64-lowercase-hex-character `ZOEBUILD_ADMIN_MONITOR_SECRET` in the existing Web `.env` and ZoeBuild `.env.zoebuild.app` on the Web host (local development uses shared private env). Do not reuse the Runner, ingress, auth or source-authority secret. Never print or commit the secret. Replace the two application containers through their approved deployment workflows; Admin needs a rebuilt Vite bundle. No credential is installed by this source patch. The signer strips the monitor header and denies the exact monitor route. Missing/unreachable services and workflow/per-lease settings are displayed as unknown, not disabled. Production public build values and the native-HMR build argument come from a root-owned read-only image receipt; missing/invalid receipts are unknown. Actual browser runtime still needs acceptance.

This monitor does not mutate flags, enable pilots, query arbitrary environment variables, grant Docker access, or change existing Learning behavior. The local catalog raster and AI media policies remain deliberately scoped. Hosted publication, paid media, and general managed media write acceptance are separate release gates.

Production Health Center now uses the same private monitor for ZoeBuild only. It reports fresh configuration and partial authenticated connectivity, not actual preview, database migration, R2, host capacity or publishing readiness. Platform and Learning production observations remain unconfigured. Deploy preflight requires the canonical DB17 guard; native-HMR deployment additionally requires an independently generated matching Web/ZoeBuild monitor secret. No new migrations or production flag activation are performed here.

## V1 candidate worker image preflight (no activation)

After a reviewed native-HMR image is built, and the matching repository digest is
locally available on the **Web host**, an operator can run:

```sh
./deploy-zoebuild.sh --check --native-hmr <reviewed-commit-sha> --worker-image-check sha256:<reviewed-app-digest>
```

This optional check starts only a disposable container, pinned to the exact
repository digest and source revision, with the existing app env file, read-only
filesystem and private platform DB network. Its command is the standalone
worker's `--check`, not `--run` or `--authority`. No images are pulled, service
containers recreated, migrations executed or AI requests dispatched by this
check. It verifies the actual production platform identity and schema; Redis
configuration is checked but live Redis connectivity is not. A failing
`pg_control_system()` permission must be investigated, not bypassed by granting
application roles superuser. The candidate check does not prove runtime Runner
reachability, authority ingress, or standalone application DB authorization.

This is not a production activation gate PASS. Independent service activation,
private cross-host transport, complete editor execution retirement, production
application database authorization and recovery acceptance remain mandatory.

## Independent application database recovery runtime

The app image installs PostgreSQL 18 **client tools**, using the official PGDG
repository restricted to the reviewed signing fingerprint. The digest-pinned
worker preflight requires both video codec and PostgreSQL client tool markers.
This does not install a database server or migrate the platform database.

Production application database services must use the same private RFC1918
IPv4 application-cluster endpoint in `ZOEBUILD_APP_DB_ADMIN_HOST` (not the
platform database). The Runner continues to use the existing private loopback
relay on the identical configured port. Verify that both connections reach the
exact same application cluster, and that the configured CA authenticates the
private address and `127.0.0.1` as applicable. No untrusted caller supplies the
host. Set `ZOEBUILD_APP_DB_COPY_BIN_DIR=/usr/lib/postgresql/18/bin` and
`ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR=/var/lib/zoebuild/recovery` in the
production execution services. Provision one persistent private archive mount
shared by the worker and authority (and any existing app process accessing the
archive); the mounted directory must be owned by the service UID and mode 0700.
Use a dedicated independently generated 64-hex recovery key, backed up securely
separately from the encrypted data. Back up the archive storage, monitor capacity,
and verify restore on a distinct disposable allocation before activation.

The three backend services (candidate preflight, worker and private authority)
reuse the accepted external `zoebuild-appdb-private` network and the root-owned
`/opt/zoeskoul/secrets/zoebuild-appdb/application.env` installed by the private
transport installer. Run the deployment check with the required host root
privileges; do not relax the file permissions. The environment file is not
injected into the public Next.js or ingress-signer service by this overlay.
The backend candidate now requires `WORKER_APPLICATION_DATABASE_ADMISSION=PASS`
from the existing cluster admission service, including the platform journal
migration, TLS-authenticated application cluster identity and PUBLIC CONNECT
fence. This is a read-only check, not provisioning. The fixed endpoint and port
match the accepted transport (10.203.0.2:55434); no extra database is created.
The public app still needs its nonsecret platform identity and any separate
runtime configuration required by its remaining authorized routes; that is a
separate release task, not a reason to expose the full admin environment.
These source changes do not create the private network or the persistent mount,
and do not release the production worker or hosting activation gates.

## V1 independent production service definitions (not activation)

The `v1-services` profile defines the independent `--run` generation worker
and `--authority` service, using the same native-HMR application image. The
existing public deployment guard remains closed. Do not activate this profile
manually; final deployment must bind `ZOEBUILD_SERVICE_IMAGE` to the same
reviewed GHCR digest checked by the existing worker image preflight. Both
services use supervised restart and a bounded 20-minute graceful drain. The
worker refuses an image with empty compiled pricing or operational approval
registries. Price validity and funding remain enforced per dispatch, not on
supervisor restart. Registry presence is not commercial approval.

Before live acceptance, provision these paths on the verified Web host, with
owner matching the image's non-root `node` UID and mode 0700 for the storage
roots: `/var/lib/zoebuild/recovery` (shared persistent encrypted archives),
`/var/lib/zoebuild/worker-scratch` and `/var/lib/zoebuild/authority-scratch`
(separate disk-backed temporary roots; size and monitor for encrypted copies).
Compose must not create missing host paths automatically. Set
`ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR=/var/lib/zoebuild/recovery` and the
existing independent encryption key in the app service environment. Both
services validate storage and existing database transport configuration before
starting. Do not rotate the recovery key or discard retained archives on deploy.

Select `ZOEBUILD_AUTHORITY_BIND_IP` as the actual Web host private IPv4 address,
not a public, loopback, or guessed address. Provision the server certificate
(chain), private key and CA trust file as `cert.pem`, `key.pem`, `ca.pem` under
`/opt/zoeskoul/secrets/zoebuild-authority-tls`, readable only by the required
service identity. The certificate must contain that private IP in its SAN.
Use a firewall policy that permits TCP 33004 only from the verified Runner
private network identity (including Docker forwarding rules). Do not publish
this service via Caddy, Cloudflare, or the public Docker network. Set the
existing Runner `ZOEBUILD_PREVIEW_AUTHORITY_URL` to
`https://<verified-web-private-ip>:33004/api/internal/build/preview-source-authority`;
install the issuing CA into the Runner Node trust store and preserve the exact
shared service secret. Never set `NODE_TLS_REJECT_UNAUTHORIZED=0`. No new
Runner protocol or source is required for HTTPS. The final deployer must verify
network and TLS identity from the actual Runner container before enabling work.

Native application preview reuses the same WireGuard peer boundary on TCP
33005 and terminates at the ingress signer, not at the private authority.
Permit only the verified infrastructure peer, account for the signer's 8090
container target after DNAT, and use a third distinct edge credential. Keep the
public `p-*` Caddy route disabled until the exact preview domain is present in
the published PRIVATE Public Suffix List and in the supported production
browsers. Missing PSL admission must disable preview framing without making the
editor unavailable.

The worker heartbeat checks event-loop liveness, not provider or job success.
The authority health probe checks trusted TLS and unauthenticated denial, not
successful application DB or R2 access. Both require live acceptance beyond
these probes. No production service has been activated by these definitions.

## V1 live subscription catalog selection

`ZOEBUILD_V1_LIVE_REVISION_ID` is the operator-selected immutable reviewed
catalog digest for new live monthly subscriptions. Leave it absent until
production service, hosting, provider-account, live payment fulfillment and
operational acceptance are complete. It is not a price list, entitlement,
review, or switch that bypasses the deployment gate. The app requires the
existing compiled AI billing approvals, canonical DB17 identity, an active
capability policy, all three immutable price bindings, and matching live,
active, licensed monthly prices on registered Stripe products. Never select
the most recent draft automatically. Web and Builder must use the same live
Stripe account, registered product/price catalog and platform DB17 cluster.
Live upgrades reuse the existing five-minute quote, one durable upgrade
command per paid period, pending-if-incomplete Stripe update and independently
verified differential settlement. Live downgrade scheduling remains closed;
the existing local test path is limited to a settled upgrade. Existing verified
paid invoices (including upgrade invoices) reconcile using their immutable
binding independently of the current sale revision; removing the selection
stops new checkout/upgrade admission, not settlement of collected payments.

Both Web and Builder share Stripe customers. Configure the same live
`ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID` (a `bpc_` identifier) in both
services before deploying the portal changes. The exact configuration must be
active/live, disable subscription updates and its direct login page, allow
period-end cancellation without proration, and allow payment-method updates
and invoice history. Live sessions never fall back to Stripe's default
configuration. This also disables learning-plan changes through these shared
portal sessions; existing learning checkout and other billing routes are not
changed. Verify the operational impact before deploying Web. Audit existing
live portal configurations, direct login links, externally issued sessions and
any other subscription-update surfaces before enabling Builder sales; this
source change cannot revoke previously issued Stripe portal sessions or prevent
operator-side configuration changes. No live Stripe configuration is created
by this patch.

## V1 final candidate commercial configuration check (no activation)

On the verified Web host, use the exact locally available candidate digest:

```sh
sudo bash deploy-zoebuild.sh --check --native-hmr <reviewed-commit-sha> --worker-image-check sha256:<reviewed-app-digest> --release-check
```

This extends the existing disposable read-only image check with the production
text model's real compiled approval resolver, both bounded reservation envelopes,
provider-key and result-writer configuration, and explicit live subscription
catalog selection. The web app env must also contain the same nonsecret platform
system identifier as the transport-owned env file; never copy appdb admin
credentials into the web app. It never creates an approval, calls a model or starts a
worker. The ordinary `--check` remains available for infrastructure acceptance
before commercial approval. A stale commercial review blocks new spending but
must not prevent an already admitted worker from recovering existing work.

`WORKER_RELEASE_CONFIGURATION_CHECK=PASS` does **not** prove account region,
external operational evidence, actual Stripe catalog/portal validation, paid
webhook funding/reversals, complete migration history, correct active Compose
project ownership, or live lifecycle acceptance. The current source has empty
model and operational approval registries. Do not fill these with fixture data,
change NODE_ENV, bypass billing, or use direct Compose up to ship around a gate.
Production activation remains blocked until these requirements are proven.

## ZoeBuild AI continuity and operator verification

Follow [V16D3F-RELEASE.md](../../../V16D3F-RELEASE.md) for supported approvals, installation, alerting, first enrollment, evidence requirements, change review and rollback. This section supersedes legacy compiled-approval and weekly expiry instructions. The canonical root-owned directory remains mounted read-only. Verified subscriptions, checkout and plan changes are independent of AI readiness. Spending still requires provider-specific admission, funding, keys and reservations.

The protected internal readiness endpoint accepts `?scope=billing` (same
server-only monitor authentication as the original endpoint). It returns
`zoebuild.billing-readiness.v1`, observed time, earliest expiry and state only.
No provider secrets, raw registry, price evidence or customer data is returned.
A future admin proxy must validate the schema, freshness and allowed fields;
never send the monitor secret to a browser or mount the approval registry into
shared Web solely for display. Existing runtime-readiness payload is unchanged.

Use `?scope=billing-detail` for per-model checks and remaining degraded exposure. The summary expiry is the earliest contractual end or null. The host-side `billing-approval/approval.py status` reports the file digest and calendar state. Exit codes are 0 for current, 2 for warning, 3 for expired contractual pricing and 4 for blocked or invalid. Check the protected runtime view for credentials and actual service readiness. Keep the read-only expiry timer and the optional separate verification timer under operator control. Test external journal alert delivery separately.

Install the reviewed tool root-owned under `/opt/zoebuild-billing-approval-tools/`. The `verify` command checks due observations. Only `verify --publish` writes machine results for enrolled approvals. The timer never creates a human review. Use `enroll` with fresh provider proof for initial or targeted continuity authorization. Old files without a policy cannot authorize new metered attempts in this release.

### Legacy manual path for pre-enrollment records

For same-terms renewal, the operator must verify published source rates,
account/region, model limits, actual billing operations and all six evidence
categories, and prepare a root-owned candidate registry (same schema). Use
three independently reviewed, fresh timestamps, distinct new evidence files
under the existing protected billing-evidence directory and the correct
reviewer/verifier IDs. Each new `<field>.json` must contain `reviewedAt` matching
the operational review, matching `reviewerId`, `operatorApproval` equal to
`APPROVE REVIEWED METERED V1 RENEWAL`, and an `evidence` object with the actual
reviewed evidence and retained limitations. Do not generate attestations from
a timer or simply change dates. New prices or conversion terms require a new
reviewed economic revision, not this renewal tool.

Use the exact reviewed current and candidate SHA-256 values:

```
sudo python3 -B /opt/zoebuild-billing-approval-tools/approval.py renew \
  --candidate /absolute/protected/candidate.json \
  --current-sha256 "$CURRENT_SHA" --candidate-sha256 "$CANDIDATE_SHA"
```

The preflight validates unchanged terms, independent fresh dates and protected
new evidence, then uses the running candidate-era ZoeBuild application image's
read-only runtime registry validator. It never invokes Stripe, DB or model APIs.
It fails closed if the new validator script is not installed in that image.
Only after reviewing that output, repeat with `--confirm-reviewed` to publish
atomically after retaining both old and new registry bytes. This is explicit
operator authorization, not a replacement for independent pricing/operations
review. This manual path cannot activate continuity or extend a contractual end.
