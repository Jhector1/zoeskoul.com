# ZoeMail browser correction

Base main commit `0f761c9671848cfababd13852315e47f5b73897f`. The patch is for review. No image has been built or promoted by this work.

## What changed

* Caddy treats the slash in `redir / 303` as a path matcher. The generated tenant handler now uses `redir * / 303`. Both the general generator and the existing first-tenant rewrite use that handler.
* A standalone production workspace that receives a session 401 submits a same-origin silent Accounts request. A per-tab 60-second guard leaves manual continuation available if cookies or storage fail. Embedded Builder access remains on its existing route. The Mail document uses a same-origin referrer policy so Chromium supplies the required Origin on login and logout forms. Cross-origin requests receive no referrer.
* Only an active Accounts browser lease can silently select its verified Google or Keycloak identity. The product session still requires a single-use ticket, Mail browser state, exact callback, live business access and browser verification. Staging remains Keycloak-only.
* With no active session, the existing Accounts picker continues a validated Mail flow on Accounts. An explicit provider choice consumes the old flow and carries the original state hash into a new provider-bound flow. The callback and error page reuse the product registry. A fresh OAuth login cannot use an ambient session to link another provider. Auth.js protects existing bindings against email-only linking. A genuine conflict requires the originally linked sign-in method.

## Local checks

From the worktree root use Node 22, the frozen workspace dependencies, compiled workspace dependencies, and Next route types. Set `ZOEMAIL_CHROMIUM` and `ZOEMAIL_CADDY` to absolute local executable paths. Use `ZOEMAIL_COMPOSE` for the reviewed standalone Compose executable if necessary.

```sh
set -e
node_modules/.bin/vitest run packages/platform-server/src/auth/{accountsStaging,accountsRequestOrigin,browserAuthority}.test.ts apps/web/src/lib/auth/{signupProduct,accountsVerifiedIdentity,logout,buildHandoffProtocol,accountsEntryBridge}.test.ts
(cd apps/accounts && node_modules/.bin/vitest run src/lib)
(cd apps/zoebuild && node_modules/.bin/vitest run apps/zoebuild/src/app/api/auth/handoff)
(cd apps/zoemail && node_modules/.bin/vitest run tests/runtimePolicy.test.ts)
(cd apps/zoemail && node_modules/.bin/vitest run --config tests/vitest.browser.config.ts)
(cd zoe-infra/hosts/zoebuild/production/deployment && python3 -B -m unittest mail_caddy_test mail_first_test.Controller mail_release_test)
```

Chromium resolves all hosts to the isolated HTTPS fixture. It uses the actual Mail and Accounts screens, Next routes, JWT decoding, exchange store logic and handoff routes. The fixture supplies synthetic OAuth results, session issuance, billing, database, lease and Redis operations. Caddy runs separately on loopback with a synthetic upstream. The repository's Caddy image index identifies 2.11.7-alpine. The official 2.11.7 macOS amd64 archive verified against the release checksum `110c53e5c093e4cfce6eda787f94f23bef913c309f620fab26b4f678031841ad`.

## Operator-only release requirements

1. Review and integrate on main. Verify clean main and the exact approved revision against origin/main. Use the existing manual candidate workflows from that revision. In `build-zoebuild-image.yml` the coordinated Accounts build requires `production_accounts_payment`, `native_hmr`, `application_only`, `include_web` and `include_signer` true, runner and hosted runtime selections false, and the approved Payment Node base pin. In `build-zoemail-image.yml` select `main_candidate=true` and the approved `zoemail_base_digest`. Record immutable images and source labels. The coordinated workflow also builds ancillary candidates. This patch needs no Payments, signer, provider, schema or grant change.
2. Under the deployment lock, verify current image identities, Compose configuration, recovery backup and rollback digests. Save the current edge file and hashes. Use the reviewed image-only rollout for the existing Accounts, Web, Builder and Mail services with their same-image workers. Keep the tenant, networks, mounts, credentials, Listmonk, ClamAV and disabled outbound settings intact. Do not rerun first enrollment or use a lifecycle action that calls provision or activate. Stop if an image-only transition cannot preserve controller receipts and rollback.
3. Accounts must serve the existing central authority with the exact trusted Mail origin, independent production Mail admission and the registered Google and Keycloak callbacks. Preserve separate host-only sessions and the existing identity Redis and revocation authority. Verify the live central ingress admits same-origin document POST as well as GET on `/api/auth/central/start`. Keep callback, issue and logout paths narrowly admitted. The compatibility-only Accounts fragment that denies all auth paths is unsuitable for this active authority.
4. Refresh the installed Mail site separately. Compare the first-tenant generator output against the saved site. For this fix the only edge change should be `redir * / 303` in the exact GET tenant entry handler. Preserve the first-entry root fallback, origin certificate and key references, access-log policy, proxy headers and private route denials. Validate the full configuration with the installed Caddy and reload through the reviewed edge procedure. An image change alone leaves the old directive in place.
5. Verify the first GET to the tenant link returns 303, Location /, no-store and a secure host-only route cookie. Follow with the cookie and require workspace 200. Confirm both browser directions with an authorized existing account, fresh and expired sessions, a legitimate provider conflict, explicit logout and denied business access. Verify a single unchanged user ID and no outbound delivery. Do not record cookies, query tickets or credentials.
6. If acceptance fails, stop rollout. Restore the saved edge bytes, validate and reload, and restore previous coordinated image digests under lock. Retain the recovery evidence. Allow in-flight sign-ins to expire and restart them at the workspace. Never roll back identity data or restore revoked sessions.
