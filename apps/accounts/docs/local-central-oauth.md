# Local central OAuth and persistent SSO rehearsal (V16b.4)

The compatibility entry remains the production path. This patch cannot activate
central OAuth in `NODE_ENV=production` or a preview deployment. It adds a local
rehearsal only, not a production SSO or global logout release.

- Web retains its existing JWT cookie and session consumers. Accounts performs
  OAuth using the same identity adapter, signup hooks, welcome receipts, and
  student campaign grants. The Web-issued flow stores only the validated
  destination and a digest of a browser-bound random state. Accounts returns a
  short-lived, one-use ticket through the exact Web exchange endpoint. Web
  creates its normal Auth.js session through a request-local Credentials
  authorize callback, not by copying the Accounts cookie or JWT. Existing
  ZoeBuild handoff exchange uses its existing durable generation authority;
  the issuer additionally checks the central session epoch in this pilot.
- The flow expires in 10 minutes and the exchange ticket in 60 seconds. Redis
  GETDEL consumes each only once; an invalid browser binding consumes the
  ticket. Multiple sign-in attempts in one browser can supersede the pending
  browser cookie, requiring the earlier attempt to start again.
- Accounts retains its own host-only JWT after exchanging a ticket. When the
  Web session is absent, selecting the same provider on the original Accounts
  screen reuses the live central session without a fresh OAuth round trip.
  Selecting another provider initiates fresh OAuth. The signed absolute session
  deadline is 24 hours, never extended by exchange or rolling JWT renewal.
  This deliberately preserves the existing UI; it is not automatic silent login.
- Central and exchanged Web JWTs use the existing durable account revocation
  epoch already enforced by ZoeBuild's session authority. Redis tickets carry
  the same proof and Web validates it on redemption and Auth.js session reads.
  Signed host-specific audience claims prevent using a Web JWT as an Accounts
  JWT or vice versa.
  Missing/revoked proof fails closed. Old local Web JWTs issued before this pilot
  require reauthentication; disable the pilot to use the normal Web flow again.
- Explicit Web logout revokes the account epoch and Builder sessions through
  the existing writer. Accounts also exposes a same-origin POST at
  `/api/auth/central/logout?locale=en` for local testing. The original UI is
  unchanged; product logout links are the regular user-facing entry points.
  Explicit Builder logout requests account-wide revocation through its existing
  service API, even when the Web cookie is absent. Failed handoff cleanup stays
  session-scoped. Other product clients that use Web's session/logout endpoints
  should inherit revocation, but require browser testing. Stale cookies may
  remain on another host until their next use; they cannot authorize a request
  after epoch rotation. New interactive OAuth can establish a new epoch session.
- This pilot does not prove simultaneous OAuth/login/logout ordering, live
  provider logout, a production-grade CSRF-resistant logout transition for all
  product origins, database/Redis outage reconciliation, or authorization of
  already admitted work. Do not enable production based on unit tests. Direct
  ZoeMail/ZoeCommerce session consumers and production cutover remain pending.

## Local rehearsal prerequisites

Use a disposable/non-production database with the existing welcome migration
applied, a private local/test Redis (Redis 6.2+), and non-production OAuth
provider registrations. Never reuse production database or Redis credentials
for this test. Configure both local services with:

```
ZOESKOUL_ACCOUNTS_CENTRAL_DEV=true
ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN=http://localhost:3000
ZOESKOUL_ACCOUNTS_ORIGIN=http://127.0.0.1:3005
```

Set `AUTH_URL` separately: Web `http://localhost:3000`, Accounts
`http://127.0.0.1:3005`. Each host needs a distinct, valid local `AUTH_SECRET`, and the
existing Google/Keycloak provider variables and test database configuration.
Use the same test `ZOESKOUL_BUILD_HANDOFF_REDIS_URL` for both services; keep the
existing ZoeBuild handoff settings when testing ZoeBuild. The Accounts OAuth
callback URIs to register in the test providers are
`http://127.0.0.1:3005/api/auth/callback/google` and
`http://127.0.0.1:3005/api/auth/callback/keycloak`. Keep Web's existing callbacks.
Use distinct literal hosts (not merely different ports) so local browser
cookies are isolated. Do not use a shared cookie domain.

Start Web and Accounts with their own local environment, then open a protected
Web deep link in a clean browser. Check Accounts UI, Google and Keycloak login,
Web session cookie, exact deep link, existing account linking, first-signup
welcome brand, subsequent login without duplicate welcome, Builder handoff,
and failed/replayed/expired exchanges. Disable the pilot by removing its opt-in
flag from both services and restarting. No production DNS or OAuth changes
are authorized by this patch.

### Additional V16b.4 rehearsal checks

1. Sign in to Accounts and Web with a test account. Clear only the Web Auth.js
   session cookie; keep the Accounts cookie. Choose the same provider on the
   Accounts screen. Check that Web receives a new session with no OAuth trip.
2. Obtain a Builder session. Log out from Web, then check that the prior
   Accounts, Web and Builder sessions cannot authorize protected requests.
3. Repeat with explicit Builder logout after clearing the Web cookie. The
   session hash must identify the account through the existing service API; no
   client-supplied user ID is accepted. Repeat from a second tab.
4. In a test browser, submit a same-origin POST to the Accounts central logout
   route. Verify the provider logout redirect for Keycloak, the local Web
   landing for Google, and account-wide session revocation.
5. Check expired proofs, lost Redis tickets, interrupted logout, invalid or
   stale session cookies, and fresh login following logout. Test Student,
   Teacher and Admin through their normal Web session consumers.

The archive does not include the full database authority implementation or
all product source. These integration tests and the actual database epoch
rotation contract must be verified before production activation.
