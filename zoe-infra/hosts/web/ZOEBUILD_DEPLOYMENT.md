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
7. `./deploy-zoebuild.sh --check` performs read-only preflight checks; then
   `./deploy-zoebuild.sh` pulls two matching immutable images and recreates
   **only** the ZoeBuild App and signer. An explicit SHA permits rollback.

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


## Native editor release selection and Admin flag monitoring

For a native-HMR build, dispatch `build-zoebuild-image.yml` with `native_hmr=true` on the exact reviewed main SHA. Check the app digest (tag `<sha>-native-hmr`), signer digest (tag `<sha>`), and Runner digest (tag `sha-<sha>`) against the workflow receipt before any activation. The opt-in deployer accepts `--check --native-hmr <sha>`; it never chooses the native variant implicitly. The signer stays on the matching unsuffixed SHA. This corrects image selection only; the existing tag-based deployer still needs an explicit digest/rollback acceptance gate before production activation.

Admin `/zoebuild/feature-flags` reads Web's existing authenticated Admin API. Web requests the app on the private Compose network; the app queries the dedicated Runner's existing authenticated health endpoint. Install an independently generated, matching 64-lowercase-hex-character `ZOEBUILD_ADMIN_MONITOR_SECRET` in the existing Web `.env` and ZoeBuild `.env.zoebuild.app` on the Web host (local development uses shared private env). Do not reuse the Runner, ingress, auth or source-authority secret. Never print or commit the secret. Replace the two application containers through their approved deployment workflows; Admin needs a rebuilt Vite bundle. No credential is installed by this source patch. The signer strips the monitor header and denies the exact monitor route. Missing/unreachable services and workflow/per-lease settings are displayed as unknown, not disabled. Production public build values and the native-HMR build argument come from a root-owned read-only image receipt; missing/invalid receipts are unknown. Actual browser runtime still needs acceptance.

This monitor does not mutate flags, enable pilots, query arbitrary environment variables, grant Docker access, or change existing Learning behavior. The local catalog raster and AI media policies remain deliberately scoped. Hosted publication, paid media, and general managed media write acceptance are separate release gates.

Production Health Center now uses the same private monitor for ZoeBuild only. It reports fresh configuration and partial authenticated connectivity, not actual preview, database migration, R2, host capacity or publishing readiness. Platform and Learning production observations remain unconfigured. Deploy preflight requires the canonical DB17 guard; native-HMR deployment additionally requires an independently generated matching Web/ZoeBuild monitor secret. No new migrations or production flag activation are performed here.
