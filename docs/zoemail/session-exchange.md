# ZoeMail session exchange after f111b7a94

This correction starts from `f111b7a948ea4b5cf5bba8f7e92068357e7c49bf`. It supersedes the description of business authorization during sign-in in [browser acceptance](browser-acceptance.md). The previous release's edge and issuer changes are already assumed.

## Diagnosis

A single eligible owner completed the baseline exchange in a local production-mode build. Two cases reproduced its generic HTTP 403 with a genuine single-use ticket.

* Starting a second Mail sign-in replaced the first attempt's browser state. Web already scoped silent sign-in by flow. Mail also rotates the flow during provider choice, so its cookie now uses the original state digest carried through that rotation. Redemption still requires the secret state and a matching digest. The old single cookie is accepted only with the same proof. An explicit past expiry survives Next's merge of Auth.js cookies.
* Mail required the restricted business projection before issuing a session and again inside the JWT callback. A valid Accounts identity outside that business failed authentication. The original 403 carried no diagnostic evidence to distinguish these failures from an expired ticket or a rejected session. Neither local reproduction identifies the actual production request.

Web and Mail now share the request-scoped Accounts exchange in `@zoeskoul/platform-auth/accounts-exchange`. The canonical store validates the registered return URL, audience, state and identity and consumes the ticket with Redis GETDEL. Auth.js issues a new host-only product session for the verified UID. Web still reads its profile and verifies the durable epoch. Builder still uses Web synchronization and its own verifier-bound handoff. Mail verifies the runtime and active Accounts lease without reading identity tables. The restricted Mail projection checks epoch, membership, permissions and allowances before workspace access. Embedded access still requires both checks.

## Local verification

Use a clean isolated checkout with no application env files, Node 22, the workspace dependencies and compiled DB package, PostgreSQL 17 and clients, Redis with GETDEL, OpenSSL, Python and Chromium. Supply absolute paths for the two variables. The harness requires loopback ports 3006, 6379, 55439 and an unused loopback address on 5432.

```sh
ZOEMAIL_PG17_BIN=/path/to/pg17/bin ZOEMAIL_CHROMIUM=/path/to/chromium \
  bash packages/platform-server/scripts/zoemail/test-postgres.sh exchange
(cd apps/zoemail && ZOEMAIL_CHROMIUM=/path/to/chromium \
  node_modules/.bin/vitest run --config tests/vitest.browser.config.ts)
```

The first command uses the release build command and an isolated cluster with canonical bootstrap, grants and a restricted SCRAM login. Real Redis, ticket issuance and redemption, Auth.js JWT issuance, Next responses, HTTPS Chromium navigation and the workspace API are exercised. The fixture supplies existing identities in place of external OAuth and routes hostnames to loopback. The second command runs the separate simulated cross-product browser suite.

## Release and diagnosis

* After review, build from verified clean main. The Mail image alone contains the Mail fix. Rebuild Web as well to adopt the same orchestration there. Keep same-image worker pins aligned under the existing controller. The issuer wire format, Builder handoff, callbacks, database roles, network, Caddy and outbound settings are unchanged. No enrollment, schema, provider or entitlement action is required.
* Retain rollback digests. Check an approved owner and a nonmember independently. Expect an exchange 303 to the workspace root and a host-only session. Expect the workspace API to return 200 for the owner or 403 with an access prompt for the nonmember. An expired or revoked login cannot access the workspace. Confirm a reload and two overlapping sign-ins. If needed restore prior image digests and restart in-flight sign-ins from the root.
* For an exchange refusal collect only the fixed product and category from the application log. Never capture a request URL, query, headers, cookies, Redis records or provider response. Check ingress and inputs for `configuration` or `request`, Redis for `store` or `redemption`, single-use and expiry for `ticket_missing`, binding for `state_missing`, `state_binding`, `flow_binding`, `audience`, `ticket_invalid` or `callback`, and the identity or lease for `identity_proof`, `authority`, `authority_unavailable` or `profile`. Auth.js failures report `session_issuance` or `session_redirect`.
* Global logout still fences only the current browser. The existing database function permits durable Builder revocation only for a current business member with the matching epoch. A nonmember with registered Builder hashes receives 503 after the lease is fenced, without a logout continuation. This is a failed durable revocation. Preserve the pending recovery record. Do not grant Mail access to identity tables or rotate an unrelated browser.
