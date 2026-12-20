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

## Cloudflare shared preview edge (candidate, not yet routed)

The shared edge uses `cloudflare-edge/preview-worker.mjs` and the existing
`ingress-signer/` adapter. It replaces only project-specific Fly HTTP transport.
The existing native preview origin contract, challenge and durable grant, Runner
HEAD verification, editor-origin HMR ticket/WebSocket, application DB and storage
remain authoritative. No new per-project Worker or database is required.

Run `deploy.sh cloudflare-edge-self-test` for offline HTTP contract and provider
inventory fixtures. `deploy.sh cloudflare-edge-preflight` reads the public suffix
list; add `--provider` to inspect the configured Cloudflare zones through a
scoped read-only token entered in the local terminal. No account changes are
authorized. See `production/deployment/README.md` for the remaining cutover gates.

Published customer hostnames use the same Worker, Tunnel, committed gateway and
route grant as canonical `*.zoebuild.site` sites. `CUSTOM_HOSTNAME_MODE` remains
`disabled` in the candidate configuration. A reviewed activation may set it to
`cloudflare-saas-v1` only after Cloudflare for SaaS fallback-origin, DNS, Worker
route and live TLS acceptance. ZoeBuild's provider client is independently gated
by `ZOEBUILD_CUSTOM_DOMAINS_ENABLED=1`, the dated provider-review marker, a fixed
`connect.zoebuild.site` CNAME target, zone ID, and distinct read/write API tokens.
None of those values are activated by this repository change.

#### Initial SaaS fallback preparation (no routing activation)

Run `deploy.sh cloudflare-publication-exact saas-plan new-project.zoebuild.site`
from an interactive terminal with the zone/DNS/Workers/SSL read permissions.
Only an exact, verified retained Worker with its canary and existing customer
route, zero custom hostnames, and an empty or matching fallback is accepted.
After reviewing the plan, run `deploy.sh cloudflare-publication-exact
saas-prepare new-project.zoebuild.site --plan-sha <reviewed SHA256>` with the
same read permissions and scoped DNS and SSL/Certificates write permissions.
The operator must have an exclusive Cloudflare change window and explicitly
confirm. The only writes are creation of the proxied originless AAAA `100::`
record for `connect.zoebuild.site`, if absent, and setting that hostname as
fallback, if explicitly absent. No Worker, tunnel, route, other DNS, existing
fallback or custom hostname is modified. The originless record must not be
used for customer traffic before routing is activated. Existing exact routes
and the canary are checked before writes and after each successful write.
Pending fallback activation is not success; use `saas-plan` again to observe
active status, not to blindly repeat mutations. A fresh reviewed plan is
required after a partial or uncertain outcome. A missing/failed API result
is not evidence of absence. If the exact fallback GET returns HTTP 404 with
only provider error 1551 in a failed envelope, independently verify in the
zone's Custom Hostnames dashboard that no fallback is configured. Only after
that review, append `--confirm-fallback-absent` to both `saas-plan` and
`saas-prepare`. The plan digest includes this evidence distinction; a generic
404, other code, conflicting fallback, nonempty hostname inventory, missing
operator review or drift still blocks writes. This is an operator attestation,
not an API guarantee or a documented interpretation of error 1551. Once the
fallback exists, use the ordinary plan without the flag. No automated deletion
is authorized by this preparatory operation.

This operation intentionally does not activate general publication, change
PSL/preview cutover, or enroll the customer hostname lifecycle. Cloudflare's
Worker-as-fallback guidance requires safe route coverage and exclusions before
custom traffic can be accepted. See
https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/.


#### Diagnose an enrolled custom hostname (read-only)

Do not rerun initial zero-hostname SaaS enrollment for a customer that already
has an active certificate. This check uses the existing read-only provider
API, hostname record, fallback DNS, Worker routing settings and HTTPS relay.

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
bash "$D" cloudflare-publication-exact saas-host-status my.customer.com \
  --key-file "$HOME/.zoeskoul/secrets/publication-edge.key"
```

Use a scoped Cloudflare read token when prompted. The existing key is optional:
when supplied, it signs a single read-only root request to the fixed
publication origin, preserving the enrolled customer hostname. Do not create a
new key. No secrets, response bodies, cookies, provider writes or redirects are
printed or followed. A failed public response while the authenticated origin
returns HTML 200 points toward the external SaaS routing path; failure at both
requires reviewing the committed gateway route grant or application runtime.
A redirect or non-200 application response may be legitimate; the result is
observational rather than an application readiness or ownership proof. An
active SSL certificate alone is not evidence of a successful public response.

#### SaaS Worker routing promotion (initial zero-hostname enrollment only)

After fallback activation, reuse the existing `zoebuild-preview-edge` Worker
and the authenticated publication origin. The new general mode preserves the
credential-free fixed publication canary; the platform apex and protected
platform namespaces are not custom hostnames. The gateway still exclusively
authorizes committed hostname grants; Worker routing is not domain ownership.

This initial activation deliberately does not cut over existing first-party
preview or non-exact platform publication routes. Two no-script routes,
`zoebuild.site/*` and `*.zoebuild.site/*`, take precedence over `*/*`; the
retained exact customer and publication canary routes take precedence over
those exclusions. Cloudflare evaluates the incoming custom hostname against
the SaaS zone routes. The catch-all is installed **last**, after both exclusions
and the general authenticated Worker are verified. DNS and fallback are unchanged.
See https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/
and https://developers.cloudflare.com/workers/configuration/routing/routes/.

```
D=zoe-infra/hosts/zoebuild/deploy.sh
HOST=new-project.zoebuild.site
KEY="$HOME/.zoeskoul/secrets/publication-edge.key"
bash "$D" cloudflare-publication-exact saas-route-plan "$HOST"
# Only after reviewing the exact plan and an exclusive change window:
bash "$D" cloudflare-publication-exact saas-route-apply "$HOST" --plan-sha <reviewed SHA256> --key-file "$KEY"
# If rollback is needed, always get a fresh plan:
bash "$D" cloudflare-publication-exact saas-route-rollback-plan "$HOST"
bash "$D" cloudflare-publication-exact saas-route-rollback "$HOST" --plan-sha <reviewed rollback SHA256> --key-file "$KEY"
```

Plan requires Workers Content/Metadata Read plus zone/DNS/Routes/SSL Read.
Apply/rollback require the Worker editor role, zone Workers Routes Write and
read access to DNS, SSL/Certificates and zone. Use the existing publication
key, never regenerate it. The controller reads the exact rollback Worker
module from Git commit `c6779c8c61e46014e7e0c7b40a8c380314b41750` and verifies
its pinned SHA256 before any promotion. Keep that commit locally accessible.
It requires the exact two existing publication routes and only the known
promotion routes (including a safely interrupted partial state), active
matching fallback and DNS, zero SaaS custom hostnames, verified Worker modules
and bindings, disabled development subdomains, a fresh plan digest and an
exclusive provider window. No blind replay of uncertain writes. The direct
signed origin probe checks the existing key before any mutation. Promotion
probes the retained canary and the existing customer's uncached HTML root
(HTTPS 200) before and after each change, with bounded retries. A failed probe
stops progression; rollback planning is available even if public checks fail.
Rollback removes only the catch-all first, restores the byte-exact historical
Worker module and bindings, then removes the two known exclusions. Existing
exact route IDs, DNS, fallback, Tunnel and application data are retained. The
controller refuses unrelated route drift or nonempty hostname inventory rather
than silently remove customer routing. A fresh plan is required on failure.

The HTTP probe is a transport reachability gate, not browser/application
functional acceptance. The Cloudflare fallback and broad route must be live
verified with a disposable customer-owned CNAME and a committed project grant
before enabling the application-side domain lifecycle. First-party wildcard
publication/preview cutover, provider hostname creation, primary root/www pairs
and canonical redirects are separate acceptance work; this operation does not
activate ZoeBuild customer-domain settings or claim zero downtime. The current
schema has a unique project association for custom domains; root/www pairs
require a coordinated owner-verified hostname journal and grant update, not
an unconditional edge redirect. No Docker rebuild is needed for this edge-only
candidate.


### Cloudflare connector-only enrollment

Use `deploy.sh cloudflare-tunnel-install --tunnel-id <UUID> --confirm-connector` from the operator terminal. Paste the dashboard Docker command or raw tunnel token at the hidden prompt; it is parsed, not executed. The connector is installed on the manifest Web host using the existing verified SSH transport, sudo, and deployment lock. The official versioned cloudflared image is resolved to a digest, the exact identity is retained, and the nonroot container uses a read-only token-file mount from a root-protected directory. No host port or application network is attached; the dedicated bridge and connector are the only new Docker resources. This is an outbound connection candidate, not a routing cutover. Create a new tunnel with no published routes before enrollment.

Use `deploy.sh cloudflare-tunnel-status --tunnel-id <UUID>` for read-only readiness and `deploy.sh cloudflare-tunnel-resume --tunnel-id <UUID> --confirm-connector` for the same retained identity after interruption. Neither command rotates a token or replaces an existing container. Drift or incomplete protected state is a fail-closed operator recovery case. An unknown remote outcome requires status before another action. Keep the existing development tunnel, Fly, production DNS, published routes, and fallback origin unchanged. Live `/ready` and the Cloudflare dashboard must both confirm connectivity; this does not establish authenticated preview or public hosting acceptance. `cloudflare-edge-self-test` includes connector fixtures.

### Existing publication origin inventory

Use `deploy.sh cloudflare-origin-inventory --tunnel-id <production-tunnel-id>` to inspect the existing loopback committed gateway and enrolled connector, plus the platform's latest publication command, database and private-runtime status. No publication replay, configuration changes or provider writes. The gateway stays on Infra; the connector stays on Web. Do not route a wildcard or set the SaaS fallback until a restricted inter-host origin path and committed-route live acceptance are verified. Existing hostname reservations remain authoritative; new reservations exclude shared edge labels and preview prefixes.

### Authenticated publication origin (manual V1 continuation)

The accepted production Tunnel and proxied CNAME for `publish-origin.zoebuild.site`
are retained. Do not rewrite its ingress or wildcard DNS. The candidate shared
Worker now sends publication traffic to that exact origin URL (not a DNS
resolveOverride) and signs the original public hostname, method, exact request
target, timestamp and upgrade marker with a dedicated HMAC-SHA256 key. The
production gateway verifies the proof and uses the existing committed route
grants. The key is not customer authentication; application authorization and
CSRF remain in the existing application path. Bodies are transported over TLS,
not independently signed. The short-lived proof must never be logged or
forwarded to generated applications. Preview ingress remains separate.

The candidate config remains disabled. The source change alone does not enable
public routing. Canonical commands (from the repository root):

```
D=zoe-infra/hosts/zoebuild/deploy.sh
bash "$D" hosting-resource-self-test
bash "$D" cloudflare-edge-self-test
bash "$D" deployment-self-test
# Local-only, private 0600 file, refuses overwrite:
mkdir -p "$HOME/.zoeskoul/secrets"
chmod 700 "$HOME/.zoeskoul/secrets"
KEY="$HOME/.zoeskoul/secrets/publication-edge.key"
bash "$D" cloudflare-publication-key-generate "$KEY"
# Separate reviewed live operation (admission-only Infra state required):
bash "$D" cloudflare-publication-key-stage "$KEY" --confirm
# AFTER the reviewed admission-preserving controller replacement:
bash "$D" cloudflare-edge-preflight --publication-authenticated-check --publication-key-file "$KEY"
# Render exact canary candidate (no provider writes):
bash "$D" cloudflare-edge-preflight --publication-canary-config
# Read-only provider inventory, or initial deployment with explicit CANARY approval:
bash "$D" cloudflare-edge-preflight --publication-canary-inventory
bash "$D" cloudflare-edge-preflight --publication-canary-deploy --publication-key-file "$KEY"
# Exact old unrouted Worker cache incompatibility repair, explicit REPAIR approval:
bash "$D" cloudflare-edge-preflight --publication-canary-repair --publication-key-file "$KEY"
# Retained fixed Worker with no route, explicit RESUME approval:
bash "$D" cloudflare-edge-preflight --publication-canary-resume --publication-key-file "$KEY"
# Independent exact-host check; no writes:
bash "$D" cloudflare-edge-preflight --publication-canary-check
# Explicit rollback of only the exact canary route from its reported ID:
bash "$D" cloudflare-edge-preflight --publication-canary-remove <CANARY_ROUTE_ID>
```

The protected Infra key is root-owned, group-readable (0440) by the existing
hosting identity, outside the controller archive. The staging action never
restarts the gateway or rotates an existing key; an identical staging replay
is safe, a different key is refused. Keep the local key out of Git, archives,
console output and chat. The Worker must receive the same value as a protected
`PUBLICATION_EDGE_SECRET` binding, not a plain config variable. Do not reuse
preview or Cloudflare API tokens. Initial provider deployment requires a
scoped Workers Scripts Edit account token, Workers Routes Edit for zoebuild.site,
Zone Read and DNS Read. Use the interactive hidden token prompt and an exclusive
Cloudflare change window. The initial transaction refuses existing scripts or
routes, validates the existing proxied wildcard and enrolled origin, uploads the
pinned modules and protected secret binding in one TLS request, verifies disabled
workers.dev and preview URLs, and creates only the exact
`zb-origin-check-publication.zoebuild.site/*` route. It serves only the synthetic
nonce endpoint. A failed live check removes the exact newly created route if
unchanged; the un-routed script is retained. Unknown provider outcomes require
fresh inventory, not another upload or route mutation. The only permitted script replacement is an explicitly approved repair of
the exact pinned old, unrouted canary, with matching bindings and disabled
public development endpoints. Unknown scripts are refused. There is no
automatic script replacement or deletion. First remove the exact canary route before a
controller rollback. A full production Worker rollout still requires a reviewed
provider transaction, version rollback and live
HTTP, upgrade, route-grant and custom hostname acceptance. Keep Fly and the
existing preview route until independent PSL/browser isolation and HMR gates
are accepted. Neither the controller switch with occupied runtimes nor DB-backed
runtime reclamation is completed by this change.

### Exact customer publication pilot

Use the same existing Worker, origin and gateway with one explicitly reviewed
customer host (no wildcard route, DNS writes, SaaS or Fly changes). The canary
remains active and the Worker denies any other customer or preview hostname
if attached to an accidentally broader route. The pilot requires the selected
host to deny a signed request before promotion; it does not publish or grant
a runtime. Use only an owned, currently unpublished project. The existing
controller remains the authority for actual committed publication.

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
KEY="$HOME/.zoeskoul/secrets/publication-edge.key"
HOST=new-project.zoebuild.site # replace only with the reviewed project hostname
bash "$D" cloudflare-publication-exact self-test
bash "$D" cloudflare-publication-exact plan "$HOST"
bash "$D" cloudflare-publication-exact apply "$HOST" --key-file "$KEY"
# Recovery or rollback (explicit operator confirmation, even after commit):
bash "$D" cloudflare-publication-exact rollback "$HOST" --key-file "$KEY"
```

Plan and apply verify pinned source, bindings, exact route inventory, DNS and
protected key continuity. Promotion needs a fresh scoped Workers/DNS/Zone
token and an exclusive change window. No secrets are printed. After the
confirmed upload and exact route creation the public negative probe and
existing canary must pass. Unknown outcomes or failed checks require a fresh
plan, not replay. Rollback removes only the selected route and restores the
current pinned Worker to canary-only mode; it never changes customer data.
An already committed customer's site will become unavailable during rollback.
A positive saved-revision publication and authenticated browser acceptance
remain separate gates. The first pilot intentionally retains bounded HTTP and
disabled published WebSockets and custom-hostname mode.

### Zoé public live web search

The authorized durable conversation worker can perform one bounded public web
search per eligible question, using the existing OpenAI conversation model.
Ordinary conversation stays platform-funded. Set the reviewed release runtime
policy field `live_web_search: true` to expose `ZOEBUILD_LIVE_WEB_SEARCH=1` only
to the generation worker. Explicit false disables search. Do not put provider
credentials in the reviewed runtime policy; use the existing secret mechanism.
The public lookup sends only the latest eligible question (not source, history,
attachments, project identity or credentials from server context). Private
questions and combined document-generation requests are refused by conservative
input checks; these checks are not a general-purpose DLP system. A separate
per-user (4/minute) and platform (60/minute) limiter bounds provider traffic.
A missing/failed live result is not presented as verified information. Sources
are rendered from validated provider URL citations.

Run `bash zoe-infra/hosts/zoebuild/deploy.sh live-web-search-self-test` and the
application conversation/typecheck suite before release. After reviewed
activation, test a public question using an authenticated account (including
zero build credits), inspect clickable sources and durable reconnect, and
confirm private/attached-file queries and rate limits do not dispatch a search.
The unit test does not call the live provider.
