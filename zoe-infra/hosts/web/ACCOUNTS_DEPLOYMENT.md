# V16c.1 — Accounts production candidate (not activated)

Accounts is a separate immutable image on the Web host, not the runner host.
`build-images.yml` publishes `ghcr.io/<owner>/zoeskoul-accounts:<commit>`;
its digest must pass an isolated no-network container smoke test before the
existing promotion workflow will accept it. `all` promotion now requires
Accounts evidence as well as Web, Runner and Runtime; older commits without
Accounts evidence can still use individual existing component promotion.

The base Web Compose and its historical deployment pins are unchanged. The
Accounts overlay is opt-in, has no host ports, does not receive Web's env files,
OAuth credentials, database or Redis access, and hard-disables both entry and
central OAuth. Its healthcheck explicitly requires that OAuth is disabled.
The Caddy fragment is a review artifact only, not an installed route. It
blocks all auth API paths and does not log authentication URLs. Do not import
it into Runner Caddy or install it before verifying the actual edge config.

## Review gates

- Review `ACCOUNTS_IMAGE` as the exact approved immutable repository digest,
  never a mutable tag; `docker-compose.accounts.yml` interpolation alone does
  not enforce the digest format. Validate merged Compose in a safe fixture or
  approved read-only configuration inspection. Do not print live secrets.
- Run the existing CI build and isolated smoke tests. The smoke test can also
  be run on a non-production Docker engine with `ACCOUNTS_IMAGE` set to a
  verified GHCR digest: `bash scripts/ci/smoke-accounts-candidate.sh`.
- Confirm actual edge Caddy network, certificate and host routing before any
  DNS or Caddy change. Do not change existing OAuth callback registrations.
- The existing strict platform retention planner now recognizes Accounts on
  the Web host when the container exists or an operator supplies its pair.
  It requires a healthy live container, an exact verified rollback pair and
  registry recoverability before pruning; on the first release, missing
  rollback evidence defers cleanup. No force deletion or customer image
  changes. The legacy retention mode is unchanged.
- The existing ZoeBuild release coordinator's Accounts service admission,
  preparation receipt, immutable deployment and rollback choreography have
  not been implemented here. Do not use legacy Web deploy or direct Compose
  activation to bypass those gates. This patch prepares the candidate only.
- Production OAuth remains deliberately disabled. A separate reviewed stage
  must establish canonical HTTPS origins, secure host-only cookies and ticket
  binding, private DB/Redis access, production revocation and safe rollback,
  actual Google/Keycloak callback and global logout tests, and coordinated
  product entry changes. No authentication authority switch is authorized.

No production command, promotion, DNS update or deployment is performed by
this patch. Keep the existing Web authority until the reviewed cutover.

## HTTPS transport and immutable smoke evidence (V16c.2a)

The transport contract now recognizes exactly `https://zoeskoul.com` and
`https://accounts.zoeskoul.com` as the production exchange pair. State cookies
are host-only, HTTP-only, path-limited and Secure for that pair; production
exchange records cannot accept HTTP returns even if a development origin is
configured. Accounts JWT readers select the corresponding secure cookie
namespace. This is transport preparation, **not runtime production admission**.
`accountsExchangeConfig` still returns null in production.

Promotion now resolves the candidate SHA tag once, retains its digest and
requires a successful Accounts smoke step that logged that same exact digest.
Missing, conflicting or misattributed evidence blocks promotion before any
prod tag changes. Old candidate runs without this marker require a fresh CI
build. The gate uses the existing Actions-read token through `gh`, not a new
credential or a parallel release controller. Real GitHub log attribution must
be checked when running CI; the offline tests use simulated logs.

Before production admission can be implemented and authorized:

- Bind the candidate digest, Accounts overlay and edge fragment to the canonical
  release controller's reviewed preparation, activation and recovery receipts.
- Explicitly resolve how existing legacy Web sessions transition: current central
  Web auth intentionally rejects JWTs without the durable Accounts proof when
  enabled. Do not silently reinterpret old JWTs as revocable central sessions.
- Validate actual HTTPS proxy origin, cookie issuance, callback provider setup,
  and ensure neither Web nor Accounts logs tickets or OAuth query strings.
  The existing Web Caddy access log must be reviewed before any exchange cutover.
- Confirm private identity DB/Redis connectivity and run real concurrent exchange,
  replay, expiry, provider callback, logout and rollback tests against non-live
  fixtures. The production candidate must continue to have no DB or Redis access.

Do not enable Accounts production authentication, import the Caddy fragment,
change DNS, change provider callback configuration, promote images or activate
production on the strength of this transport/promotion patch alone.

## Combined candidate admission (V16c.2b; still not activation)

The existing manual release build controller may now bind the Accounts image
from the existing `build-images.yml` workflow to the same revision as its five
existing images. There is no second Accounts build, new tag writer, deployment
controller or host activation path. `--accounts-run-id` is an explicit **build
only** scope, requiring a clean, already-pushed `main` revision and all five
existing image flags. The operator must supply the exact completed platform
CI run ID. An existing receipt without Accounts cannot be widened, and existing
preflight/preparation/binding receipts are not superseded. Resuming a combined
candidate requires the same Accounts run and evidence. If a rerun changes the
attempt or exact evidence, it fails closed; do not edit receipts to resume.

After all remaining source work is reviewed and committed (not on the basis of
this patch alone), the build-only invocation is:

```sh
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_build.py \
  --revision "$REVIEWED_MAIN_SHA" \
  --with-signer --with-web --with-runner --with-hosted-runtime \
  --accounts-run-id "$COMPLETED_ACCOUNTS_CI_RUN_ID"
```

The controller verifies the exact workflow, attempt, job, revision, successful
steps, attributed smoke digest, registry digest and committed deployment
source pins. It writes the existing private build receipt and candidate
manifest, including `accounts_candidate` and `accounts_image` in the manifest.
The latter has six images; **the existing activation registry still has five**.
`ACCOUNTS_COORDINATED_ACTIVATION_REQUIRED` is a hard blocker for the legacy
preflight and automatic release paths. Do not omit the Accounts evidence or
remove the blocker to deploy. No automatic source push or host action is
required by this patch; the eventual build command may dispatch CI, not deploy.

The repository Web Caddyfile now excludes authentication routes from access
logging, while the Accounts fragment remains unlogged and closed to auth APIs.
The actual edge file is separate from the Web checkout. Verify its installed
Caddy version, effective config, all reverse proxies and application error logs
before copying, validating or reloading any configuration. The local source
change is not evidence of live log hygiene. Use synthetic tokens only when
checking that no auth values appear in logs; confirm ordinary access logging
still works. Do not log or export real tokens, cookies or credentials.

Remaining cutover contract:

- Admit the exact six-image candidate into the canonical release preparation,
  staging, activation and forward recovery scope; record the prior images and
  edge configuration, private network/credential admission, migrations and
  rollback state. Refuse mixed revisions and missing receipts.
- Keep legacy Web sign-in and callbacks while Accounts is staged. The current
  central JWT verifier intentionally rejects legacy tokens without a durable
  proof. Do not mint a new authority proof from an old JWT: it may predate a
  logout. A deliberate, reviewed reauthentication or verified bounded legacy
  transition is required; current sessions remain untouched with the gate off.
- Use real isolated PostgreSQL and Redis and both OAuth providers to test the
  HTTPS browser path, callback and cookie namespaces, SSO, concurrent exchange,
  replay rejection, login/refresh/logout across Web and ZoeBuild, new-user
  grants and welcome delivery. Verify logout failure and cutover rollback.
- Only after those checks and explicit operator approval should the existing
  production runtime gate and Accounts edge route be enabled together.
  Leave any preexisting provider callback registrations intact until rollback
  has been verified. Direct ZoeMail and ZoeCommerce consumers are not complete.

## V16c.2c — Runtime authority contract and combined preflight

**This is source implementation and read-only admission, not an approved live
cutover.** The candidate Compose and smoke test explicitly set the production
central gate to false. The Accounts Caddy fragment still blocks auth API paths.
The existing canonical activation/recovery controller still refuses Accounts
scope. Do not edit the receipt or remove that blocker to deploy.

The runtime now implements the explicitly requested production central mode.
The following contract is for an isolated HTTPS rehearsal (separate test DB,
Redis, OAuth clients and browser profile) and the eventual reviewed release
controller only. Do not set these on a live host manually:

- `NODE_ENV=production`, `ZOESKOUL_ACCOUNTS_CENTRAL_PROD=true`,
  `ZOESKOUL_ACCOUNTS_CENTRAL_DEV=false`, `ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=true`,
  `ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY=reauthenticate` on both Web and Accounts.
- Exact website origin `https://zoeskoul.com` and Accounts origin
  `https://accounts.zoeskoul.com` in the existing
  `ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN` / `ZOESKOUL_ACCOUNTS_ORIGIN` variables.
- Host-specific `AUTH_URL` and `AUTH_SECRET` (at least 32 characters).
  Accounts should have its own secret. `NEXTAUTH_URL`, if configured, must
  agree. Never transfer JWT cookies between hosts. Provider settings must be
  reviewed, including Keycloak client identity used for end-session requests.
- Use private DNS or isolated browser host resolution and trusted test TLS;
  never route these test credentials to public production endpoints. Use
  dedicated OAuth test clients with both callback URLs registered as required.

A malformed production opt-in is fail closed, rather than silently falling
back to Web OAuth. An admitted Web runtime registers only the server-local
exchange provider; the public Auth.js route does not expose direct provider
callbacks, public credentials exchange or native local-only signout. The Web
login page forwards to Accounts. Both Web JWT and Builder ticket admission
require the current durable authority proof, and Web uses the HTTPS cookie
namespace. Accounts health reports **configuration** admission only; a 200 is
not evidence that PostgreSQL, Redis or either provider is ready.

### Legacy session and rollback decision

Old Web JWTs cannot prove a current revocation epoch. Once central Web is
activated, reject those JWTs and require one-time authentication; do not
silently issue new epoch proofs from them. Existing users, roles, grants and
customer data are not deleted. Already established Builder sessions keep the
existing Redis/durable epoch checks. Existing Web OAuth callbacks must remain
registered for the reviewed rollback window, but not be publicly usable on
central Web. This is a deliberate compatibility trade-off requiring operator
approval and advance notice if appropriate.

**Do not roll back by flipping a flag or restoring the old signing secret.**
A pre-cutover JWT could otherwise become valid again, and an older Web image
might accept a central JWT without checking its epoch. A rollback plan must
rotate Web's session-signing secret to a fresh value (coordinating any actual
consumers of that secret), close the Accounts issuer and entry paths, reject
stale exchange state, and verify that pre-cutover/central cookies and revoked
Builder credentials cannot regain access. Keep revocation metadata, database
state, existing customer data and all applicable image/receipt pins. Recheck
provider callbacks and session/cookie clearing on both domains. Neither a
secret rotation nor these host operations are performed by this patch.

### Canonical read-only combined observation

After a reviewed clean main commit and real six-image build evidence exist,
use the existing preflight command's explicit Accounts mode:

```sh
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_preflight.py \
  --accounts-candidate-review
```

This uses the existing read-only host inventory and migration delta probe,
rechecks both CI runs, exact registry digests and source pins before and after
observation, and binds the private build and candidate manifest hashes. It
writes `<revision>.accounts-preflight.json` in the existing private release
state directory. Its phase is `accounts-observed`, never the legacy `observed`
phase. It cannot authorize staging, activation, migration or image eviction.
The legacy preflight and automatic release path remain blocked for this scope.

### Remaining release executor and live acceptance

The missing part is the actual host staging/activation/recovery implementation
in the canonical release controller, not another independent deployment tool.
Before enabling it, the approved preparation receipt must bind the prior Web
and Accounts image identities, actual installed Caddy config and rollback
secret-generation plan, exact private network and least-privilege credential
admission, database migration review, candidate and active health evidence.
The coordinator must journal each write intent before changes and re-read live
identity after each interrupted step. First stage Accounts with Web authority
unchanged and auth routes closed; verify its image and isolated dependencies;
verify a production-like HTTPS flow in the separate rehearsal; then coordinate
edge admission and Web authority transition only after explicit approval.
Unknown mixed state is a recovery blocker, not a reason to retry blindly.

Acceptance needs both real provider callbacks, initial signup and welcome
receipt, existing-account login, cross-product deep links, exact cookie
attributes, replay/concurrent redemption, expired/foreign flows, legacy JWT
rejection, logout in each integrated product, revoked-session and generation
fencing, provider and dependency failures, and rollback with stale-cookie
rejection. Inspect real edge/application logs using synthetic tokens only.
No real OAuth, PostgreSQL, Redis, Docker or Caddy acceptance has been run in
this patch's offline harness. ZoeMail and ZoeCommerce direct session consumers
remain outside this implementation.

## V17F4B global logout configuration

The two Keycloak JSON files are **client attribute fragments** for separate
Accounts clients. Merge only the indicated attribute into the corresponding
client configuration during a separately approved configuration change.
Preserve all other attributes, login redirect URIs, client credentials and
the legacy Web client. Keep the production candidate and its edge gate closed.

| Environment | Client fragment | Exact Valid Post Logout Redirect URI |
| --- | --- | --- |
| Isolated staging, zoe-staging realm | [staging](keycloak-logout.staging.json) | `https://accounts.zoeskoul.test/api/auth/central/logout/complete` |
| Production candidate, inactive | [production](keycloak-logout.production.json) | `https://accounts.zoeskoul.com/api/auth/central/logout/complete` |

No wildcard, product URL, locale, query or trailing slash belongs in that
registration. Keep Keycloak logout confirmation disabled for automatic
return with a valid ID token hint. The Accounts client ID and issuer must
match those used at login. Preserve the existing provider login callback.
Keycloak must return the opaque state to the exact callback. Only the
one-use server record and host-only browser cookie select the public home.

At the private TLS ingress preserve the exact public Host and overwrite
X-Forwarded-Host with that host, X-Forwarded-Proto with https and
X-Forwarded-Port with 443. Strip Forwarded. Apply the same policy on the
isolated staging routes for zoeskoul.test, accounts.zoeskoul.test and
zoebuild.test and on the /idp/ Keycloak upstream behind zoeskoul.test.
For Keycloak behind the TLS terminator use xforwarded proxy headers only
from the trusted private proxy. Keep application listeners private and
exclude /idp/* and /api/auth/* from request and response logging, including
Location headers. Keep ZoeBuild behind its authenticated signer.

Rehearse Web and Builder logout separately in a test profile. Verify the
same-origin POST, one opaque Accounts ticket, removal of Accounts cookies,
Keycloak end-session, one-use callback and public home. Check that both
products reject the old sessions and a subsequent login survives replay.
A 503 or an interrupted provider redirect requires checking the provider
session separately. The durable rotation may already have committed.

## Coordinated Accounts + Payment production build candidate

The manual `build-zoebuild-image.yml` input `production_accounts_payment=true`
requires clean committed `main` source, native HMR, application-only, Web and
signer, and excludes Runner and hosted-runtime builds. Payment is built with
`https://zoeskoul.com` and `https://build.zoeskoul.com`, never staging origins.
The existing isolated Accounts and Payment image smoke tests are reused. The
five registry digests are recorded together in the run-attempt-specific
`coordinated-production-<revision>-<attempt>` artifact. Candidate tags end in
`-coordinated` to prevent collision with routine builds; deploy by digest only.
This does not alter the existing automatic main-push build workflow.

This artifact is **build evidence only**, with `activation_authorized: false`
and `ACCOUNTS_PAYMENT_COORDINATED_ACTIVATION_REQUIRED`. The ordinary release
builder rejects its successful record step rather than interpreting the run
as an application-only release. Do not rename tags or transform receipts to
bypass admission. A separate coordinated activation/recovery implementation
must independently verify the run and pins, live host and DB identity, both
migration checksums, existing writers and admissions, legacy/central Accounts
session configuration, private Payment HTTPS and egress, signed webhook ingress,
provider reconciliation, and exact service/role/mount/network preservation.
Existing AI, hosting, gateway and rollback protections remain in force. No
production auth or billing authority is granted by this build.

### V20D1 — Pre-build coordinated host observation

After committing the reviewed local changes on clean `main`, use:

```sh
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_preflight.py \
  --coordinated-host-review
```

This is a read-only mode of the canonical preflight, not a release build,
production preparation or cutover. Local main may be ahead of origin. It uses
the existing operator SSH transport, explicit Web Docker socket, and pinned
platform cluster identity. It compares the live Prisma migration ledger with
all migration bytes at the local commit, reports missing/extra/changed or
unfinished migrations, records the running and stopped container identities,
network memberships, mounted Caddyfile identity, and Payment role presence.
It records whether relevant credentials exist without copying their values.
The SQL uses a read-only session; no financial admission or readiness call is
made. It does not verify loaded edge routes or effective SQL privileges, and
its observation is not a quiescence or writer-fence proof. No image is pulled.

The private receipt is `<revision>.coordinated-host-preflight.json` under the
existing Git-common-directory `zoebuild-release-build` state directory. It is
always `coordinated-host-observed` with `activation_authorized=false`. It
cannot be consumed by ordinary activation. Review the real production network
and role topology, exact migration source, backup/restore evidence, provider
settings, writer drain, and approved immutable candidate separately. Do not
replace a secret, open a route, or apply either migration based on this receipt.

## Coordinated production network contract (not activation authorization)

Keep the existing Accounts and Payment candidate Compose files inactive by
default. The explicit `docker-compose.accounts.production.yml` and
`docker-compose.payment.production.yml` overlays are reserved for the
coordinated executor. They require Compose support for `!override` (2.24.4
or newer). Render and review the merged configuration on the real host before
starting either service. Runtime files and CA paths are supplied by the
protected operator configuration, never by source or CI.

Production uses existing `zoeskoul_db_private` and
`zoeskoul-build-handoff-private` internal networks. The following additional
networks require exact membership and internal/egress validation:

| Network | Required type | Intended members |
| --- | --- | --- |
| `zoeskoul-accounts-ingress-private` | internal bridge | Accounts, public Caddy |
| `zoeskoul-accounts-egress` | non-internal bridge | Accounts only, reviewed provider egress |
| `zoeskoul-payment-private` | internal bridge | Payment, private Payment edge, public Caddy |
| `zoeskoul-payment-clients-private` | internal bridge | private Payment edge, approved product callers |
| `zoeskoul-payment-auth-private` | internal bridge | Payment, public Caddy with `zoeskoul.com` network alias |
| `zoeskoul-stripe-relay-private` | internal bridge | Payment, reviewed Stripe relay |
| `zoeskoul-stripe-relay-outbound` | non-internal bridge | reviewed Stripe relay only |

The public Caddy must not join the private Payment client network. The private
edge has no published ports, a persistent CA, disabled admin listener and the
exact HTTPS alias `payment-internal.zoeskoul.com:8443`. Use the existing
public-only `Caddyfile.payment.fragment` on public ingress and the standalone
`Caddyfile.payment-private.fragment` on the private edge. Keep all `/internal/*`
paths unreachable through public ingress. Persist the auth network attachment
and alias in the reviewed edge Compose configuration, not a one-off connection.
Persist approved caller attachments and CA trust through container replacement.
Payment's Stripe DNS override is restricted to the reviewed relay IP; validate
TLS peer identity, relay allowlist, denied direct egress and correct network
membership before enabling any provider. No merchant provider or Payment worker
is enabled by this overlay. The protected runtime file must leave merchant
provider modes unset until separately authorized.

These overlays are configuration contracts, not provisioning or activation
commands. They do not create networks, provision the relay or credentials,
modify the public edge, enroll database authority, or change live product
configuration. The Accounts public auth gate remains closed until the coordinated
executor validates provider registration, identity/session exchange and rollback.

### Production Next.js request-origin admission

The shared Accounts/Web origin guard also accepts the known Next.js HTTPS
bind URL (Web port 3000, Accounts port 3005), only with exact configured
Host, matching X-Forwarded-Host, X-Forwarded-Proto=https, explicit
X-Forwarded-Port=443 and no Forwarded header. This does not authenticate
a request or authorize production activation. Before opening auth routes,
verify the actual loaded edge configuration overwrites these headers,
strips Forwarded and prevents untrusted direct access to the listeners.
Run isolated candidate HTTP probes (valid ingress reaches the bearer
rejection, foreign host and malformed forwarding remain denied) and
verify Web exchange and Accounts login/logout end-to-end. Do not enable
staging mode in production to work around origin rejection.
