# ZoeMail production operator procedure

**Operator only. Stop before production access.** This procedure supersedes the single-business routing instructions in the V20E22 runbook. No production action, network access, authorization, main integration or registry publication is implied by this repository.

## Release inputs and custody

1. Obtain separate owner approval for main integration. Verify the clean main checkout, its upstream revision and the application release manifest using the existing deployment process. Use the protected manual `build-zoemail-image.yml` main candidate workflow with the approved base digest. Build the affected Web, Accounts and ZoeBuild consumers at that exact revision through their normal selectors. Verify the OCI revision and registry digest of each image. Pre-stage images on the authorized host. The controller never pulls. The previously reported candidate predates these changes.
2. Verify the current PG17 cluster ID, 203 names and checksums, restricted roles, RLS and payment preflight. No migration or role policy reapplication is needed for this change. Use the existing platform web backup and retain the encrypted matching R2 cutoff, staging bytes, manifest and recovery evidence in separate custody. Verify the backup manifest and a disposable restore. Keep current plus one rollback image and independent preview retention. No cleanup is authorized.
3. Prepare an operator-owned JSON document outside the checkout. Use exactly these keys. Replace every placeholder with reviewed non-secret metadata. Digests are bare lowercase SHA-256 hex and revisions are full 40-character main hashes. The previous digest field records the previous candidate. Rollback also requires a prior accepted controller receipt. Repeat the tenant object for every business on this ingress, including suspended businesses with recipient links.

```json
{
  "source": "<reviewed-main>",
  "rollbackSource": "<prior-main>",
  "mail": "<mail-digest>",
  "previous": "<prior-mail-digest>",
  "clamd": "<clamav-digest>",
  "listmonk": "<listmonk-6.2.0-digest>",
  "cluster": "<pg-system-id>",
  "tenants": [{
    "business": "business-id",
    "owner": "accounts-owner-id",
    "projects": ["owned-project"],
    "sources": ["reviewed-central-grant-source"],
    "sites": {"site.example": "owned-project"},
    "suspended": false,
    "features": ["workspace","mailbox","forms","studio","ai","marketing","projection"]
  }]
}
```

An empty feature list admits the shell and retention services only. Keep `send`, `test`, `delivery` and `campaigns` absent until the corresponding scoped operator acceptance. Ordinary connected SMTP needs `send` plus `mailbox`. Transactional Postal needs `delivery`, test sends also require `test` and `studio`, and campaigns additionally require `marketing`, `studio` and `campaigns`. A form can enqueue work while dispatch is off. Reconcile the queue before enabling any lane. Feature switches never create grants. Use an empty sites map with forms off.

4. Render offline with the existing Compose plugin or set `ZOEMAIL_COMPOSE` to an absolute, trusted standalone executable. Use a new directory. Verify the plan hash separately before approval. Store it with the signed release record. Never run Compose up directly on a plan.

```sh
controller=zoe-infra/hosts/zoebuild/production/deployment/deploy.py
python3 -B "$controller" mail plan "$MAIL_PLAN" --output "$NEW_REVIEW_DIR"
```

The output contains one Compose JSON per business, route metadata, scanner configuration, the Mail Caddy site and separate per-site SDK snippets. Inspect the real active Caddy configuration for conflicting routes. Validate the merged config with the exact host Caddy binary before any reload. Never import the older candidate fragment alongside this site.

## Protected infrastructure

- Use the existing PostgreSQL server. Configure root-owned 0600 `/etc/zoemail/pg_service.conf` with service `zoemail_control` and the same installer role, pinned platform endpoint, verified TLS and protected authentication. Only this operator control plane may create logins or isolated Listmonk databases and bind projects. It needs narrowly administered access to the business graph, tenant tables, project and central account identity columns, active resource metadata and cluster checks. Keep role administration, database creation and installation rights outside all runtime containers. Restrict PostgreSQL network and HBA admission to the expected database and login. Reject cross-database connections, including connections to the platform DB by Listmonk.
- The route is the first 32 lowercase hex characters of SHA-256 of the UTF-8 business ID. Use root-owned, non-writable-by-others `/etc/zoemail` and `/etc/zoemail/<route>`. Stage distinct UID 1000 mode 0600 regular single-link files for `mail.env`, each selected `<lane>.env`, and the existing Mail-only `zoemail-r2.json`. Inventory is an explicit offline lane. No IDE bucket, cross-product AUTH_SECRET, general DB user, payment credentials or AI provider keys. Do not put credentials in the plan, Compose environment, logs, terminal arguments, source or image. Keep public and private key rotation history for old references, unsubscribe proofs and pending receipts.
- Each Mail process uses its fixed `zoe_mail_tenant_<route>` login at `zoeskoul-postgres17:5432/zoeskoul` through `DATABASE_URL`. The distinct `zoe_mail_events_<route>` login is restricted to the outbox view of event columns. Neither login is a shared credential. Provision passwords via the approved vault after enrollment, which creates new logins with null passwords. Use the scoped existing handoff Redis at `zoebuild-handoff-redis:6379/0`. Provide `ZOESKOUL_BUILD_HANDOFF_REDIS_URL`, an independent 64-hex `AUTH_SECRET` and `AUTH_URL=https://mail.zoeskoul.com`. Never use production credentials in local tests.
- Accounts, Web, Builder and Mail require the exact canonical website, Accounts and Mail origins, approved trusted browser origins including Mail, `ZOESKOUL_ACCOUNTS_CENTRAL_PROD=true`, staging false, development off, entry enabled, and legacy session policy `reauthenticate`. Set `ZOEMAIL_PRODUCTION_ENABLED=1` only under the corresponding release approval. The controller sets this on selected Mail processes. Keep preview, local and staging settings disabled. Use the existing Keycloak account and central browser exchange.
- On Web enable `ZOEMAIL_WORKSPACE_ENABLED` and supply `ZOEMAIL_WORKSPACE_ROUTES`. On Builder use `ZOEMAIL_FORMS_ENABLED` with `ZOEMAIL_GATEWAY_ROUTES`, and `ZOEMAIL_AI_ENABLED` with `ZOEMAIL_AI_ROUTES` only when approved. Boolean Mail switches use 1. Populate each protected JSON array from the reviewed route map with just `route`, `projects` and a unique 64-hex `secret` for that business and channel. Only the corresponding `ZOEMAIL_WORKSPACE_SECRET`, `ZOEMAIL_GATEWAY_SECRET` and `ZOEMAIL_AI_SECRET` belong in the tenant's web process. Do not supply route tables to Mail. Disable stale mappings before transfers. Require current ZoeBuild pricing, project access and reserve accounting.
- Provide `ZOEMAIL_KEY_ID`, versioned `ZOEMAIL_KEY_<id>`, reviewed `ZOEMAIL_PROFILES` and `ZOEMAIL_APPROVED_ACCOUNTS` only where required for mailbox operations. Preserve `ZOEMAIL_APPROVED_RECIPIENTS` for ordinary SMTP and test sends. Supply approved opt-in evidence hashes in `ZOEMAIL_OPT_INS` for CSV import. Sender DNS instructions require `ZOEMAIL_SENDER_PROFILES` in web and DNS lanes. No customer-controlled transport URLs.
- Stage a tenant-specific `ZOEMAIL_UNSUBSCRIBE_SECRET` and Postal RSA public PEM `ZOEMAIL_POSTAL_PUBLIC_KEY` on web and dispatch. Stage a distinct `ZOEMAIL_POSTAL_CHANNEL_KEY` for each dispatch lane and the verified `ZOEMAIL_POSTAL_SENDER` for transactional dispatch. Never mix this mode with legacy `ZOEMAIL_POSTAL`. Marketing sender identity comes from campaign approval. Configure the private Postal callback to the exact tenant alias on port 3006 at `/api/events`. No browser route for events. Keep tracking off unless separately approved.
- Install the rendered `clamd.conf` at `/etc/zoemail/clamd.conf`, provision verified signatures under `/var/lib/zoemail/signatures` with daily data younger than 24 hours, and create UID 1000 mode 0700 `/run/zoemail/<route>` on boot. The scanner has no network. Refresh signatures through a separate trusted updater.
- Prepare the external Docker networks named `zoemail-<route>-<scope>`, each internal with labels `zoemail.tenant=<route>` and `zoemail.scope=<scope>`. Inspect attached peers. Scope `mail_db` and `list_db` separately to PostgreSQL, `mail_identity` to handoff Redis, `mail_ingress` to trusted Web, Caddy, private feedback and Builder with alias `zoebuild:3004`, `mail_projection` to passive Listmonk on port 9000 and the respective `mail_transactional` and `mail_marketing` to `postal-transactional:5000` and `postal-marketing:5000`. Use `mail_egress` only with a reviewed, deny-by-default network gateway and explicit routes for the exact R2 account, approved numeric IMAP/SMTP destinations and DNS resolver. Internal bridges alone cannot reach public providers. Verify isolation, permitted TLS/SNI destinations, worker memory, CPU and PG connection budgets before adding tenants. No public host ports or unrestricted internet bridge.

## Controlled enrollment and rollout

Use the verified main checkout on the registered web host. The controller uses the platform deployment lock, host identity, backup verifier and durable phase journal. The operator supplies the canonical application release JSON, current backup directory and independent approval for each exact action, route and document digest. Commands below are templates for a future authorized window.

```sh
python3 -B "$controller" mail "$ACTION" "$MAIL_PLAN" \
  --business "$BUSINESS" --release "$PLATFORM_RELEASE" --backup "$WEB_BACKUP" \
  --approve "$ACTION:$ROUTE:$REVIEWED_PLAN_SHA256"
python3 -B "$controller" mail status "$MAIL_PLAN" --business "$BUSINESS" --release "$PLATFORM_RELEASE"
```

1. `prepare` creates the empty owner graph when needed. Require an existing Keycloak-linked Accounts owner, generation epoch and active owned project. Leave `sources` empty for initial graph setup if necessary. No grants or mail permissions are minted.
2. Have the existing authorized control plane approve workspace rights and central Payments entitlements. Regenerate and independently approve the document with the exact active Mail source keys. `enroll` requires positive metered mailbox and storage resources, current ownership and `mail.open`. It binds projects, creates disabled tenants and verifies both roles. Finish credential staging. Interrupted project batches can be re-entered after checking the audit and current eligibility.
3. For `projection`, stage a dedicated `listmonk.toml` with only app address `0.0.0.0:9000` and database fields host `zoeskoul-postgres17`, port 5432, database and user `listmonk_<route>`, vault password, SSL mode require or verify-full, max_open 3, max_idle 1 and max_lifetime 60s. Supply a root-only 0600, newline-terminated `installer.password` for the installer identity `operator`. Run `engines` to install idempotently, apply the restricted role, run passive and create or verify the API identity in the isolated network namespace. Requires Linux nsenter, Python 3.11+ and the pinned Listmonk image with shell. Keep installer credentials out of runtimes. A pending token fence requires manual reconciliation. Never generate a second identity on uncertainty.
4. After all live prerequisites and separate owner approval, `activate` rechecks entitlement, drains old workers, enables the tenant and starts only selected services. Run scoped canaries with all dispatch flags off first. The controller does not reload Caddy or publish DNS. Use the existing reviewed ingress rollout under the same deployment discipline. Import SDK snippets only on their exact verified project domains before the application's catch-all route. Check for unintended public aliases.
5. Use the embedded Open ZoeMail button or `https://mail.zoeskoul.com/t/<route>`. The host cookie selects one active workspace per browser. It cannot grant access. Accept only reviewed public paths and anonymous digest-checked image pins and signed unsubscribe links. Never expose the service bridge, raw storage, private events or internal health.

## Live acceptance checklist and recovery

- [ ] Verify exact image receipts, roles, private endpoints, paired backup and restored reads, Mail-only R2 scope, scanner failure and recovery. Check ingress against actual Caddy and reject path confusion, route crossover, ambiguous cookies and untrusted upstream headers.
- [ ] Verify two businesses, browser SSO, an independent second browser, logout recovery, denied stale project access and revoked entitlements. Confirm website forms cannot set owner, tenant, sender or recipient. Review AI pricing approval and accounting without spending until separately authorized.
- [ ] Check passive isolation, API and database denials, approved campaign projection and withdrawal. Review one campaign through the isolated projection lane using its existing `ZOEMAIL_REVIEW_ID` mode. Reconcile pending remote IDs through `reconcileProjection` before any replay. Never start a Listmonk send.
- [ ] Verify DNS proofs, consent and suppression, approved non-relaying recipients, signed callbacks, unsubscribe, backpressure, worker restart, uncertain-submit recovery and archive reads before approving delivery. A heartbeat only proves recent lane attestation. No live provider action is authorized here.
- [ ] For suspension remove delegations, preserve recipient routes, set `suspended=true`, review the new plan and run `suspend`. It drains workers and starts retention-only web. Do not disable the DB row or discard keys needed by pins and receipts. Resume only with a fresh eligibility check and explicit activation.
- [ ] On failed rollout keep dispatch fenced. Inspect the phase journal and actual containers under the lock. If needed, stop the affected workers with the approved operational procedure. Never retry an uncertain submission. `rollback` requires a previously accepted image recorded in `retained.json` and compatible schema and routing. Restore the matched application and ingress configuration under their normal controller. If there is no accepted predecessor or the new format is incompatible, keep retention-only service and recover forward on verified main. Do not downgrade the live schema, overwrite R2 or restore over the production cluster.
