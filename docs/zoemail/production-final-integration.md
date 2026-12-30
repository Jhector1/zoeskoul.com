# ZoeMail production integration

**Local checks passed. Release blocked. PRODUCTION_ACTIVATION=NOT_PERFORMED.**

Baseline `7683b414f2caa7f2adc0880203df06942a244168` was clean on `integration/v20e22f`. Implementation revision `05b4ab12f2de6f46c1f5ca22cd0d5d49545fc9ce` is a local integration candidate. The evidence commit adds only documentation and checksums. No migration, new dependency, role-policy change, payment mutation, outbound message, live provider request, push, main integration or deployment was performed.

The operator reported PostgreSQL 17.12 with all 203 migrations, restricted Mail roles, private R2 credentials, signed inventory verification and an existing immutable candidate. Those are prior production facts supplied by the operator. They were not queried or modified. A new main build must cover this revision.

## Behavior and boundaries

- The locked control plane can prepare an empty owner business, check the Keycloak link, account epoch, project ownership, membership, workspace permission and the exact reviewed active Mail grant sources, then idempotently bind projects and two restricted logins. Each project transaction is serializable. This is operator-triggered automation. It does not watch payments or create entitlements. An unentitled owner cannot self-activate. Runtime access continues through the existing current business, project, permission, metering and session checks.
- Each tenant process uses one login on the existing cluster. Web and Builder select a fixed private peer from protected, project-scoped maps. The embedded workspace can open standalone Mail through a routing cookie. A single browser has one active standalone business at a time. Switching requires current Accounts authority. Suspension closes business access and workers and preserves image pins, feedback and opt-outs.
- The native Mail workspace uses the existing mailbox transport, form inquiry SDK, subscriber evidence, sender checks, design approvals, suppression and outbox. The public SDK accepts submit and status only on reviewed site bindings. Private application notifications stay closed. Builder retains model selection, authorization, pricing, reservation and review. No Mail provider key for AI is required.
- The controller renders tenant-specific Compose and Caddy configuration from the existing candidate and registers the web process, bounded worker lanes, scanner and passive Listmonk. Inventory stays an explicit job. The projection lane processes withdrawals and supports explicit approved review jobs. It does not start a campaign in Listmonk. Postal gets one scoped channel key per dispatch process. Ambiguous send outcomes continue through the existing reconciliation path.
- No storage migration or deletion path was added. The existing Mail-only R2 configuration, journal, verified digest reads, immutable publication pins and pending staging bytes remain authoritative. Retention does not authorize reuse. Paired recovery remains mandatory before cleanup.

## Local verification

From a clean dependency-prepared worktree, set absolute fixture paths for `ZOEMAIL_PG17_BIN`, `ZOEMAIL_CHROMIUM`, `LISTMONK_BIN`, `ZOEMAIL_CLAMD_BIN`, `ZOEMAIL_CLAMD_DATABASE`, `ZOEMAIL_CLAMD_CERTS` and `ZOEMAIL_COMPOSE`. Select Node 22, pnpm 10.33.0, PostgreSQL clients, Redis, OpenSSL 3 and Python 3.11+ on PATH. Use no dotenv files or real service configuration.

```sh
bash packages/platform-server/scripts/zoemail/acceptance.sh production
```

The command writes a new report in `tmp/production`. It returns 1 on local failure and 2 while release gates remain blocked. The first integrated invocation returned 2 with local PASS and 394 Vitest passes. Subsequent changes to enrollment, server-side contact checks, routing, worker admission and controller checks were verified by rerunning the affected stack, typechecks and test groups. The checked-in [receipt](production-acceptance.json) uses the latest execution of each group. The expanded command was not rerun in full. The unchanged identity and billing regression suite was not repeated.

| Latest check | Result |
| --- | --- |
| Shared auth, configuration and R2 contracts | 236 passed |
| Disposable stack | 139 passed, 3 skipped in grouped runs |
| Web delegation and handoff | 21 passed |
| Builder proposals, pricing and AI routing | 5 passed |
| Mail controller and offline Compose plans | 6 passed |
| Typechecks | 8 passed across DB, app-config, build-application, Mail UI, Mail, platform-server, Builder and Web |
| Additional checks | DB TypeScript build, migration ledger, bootstrap self-test, 9 selector tests, staging preflight, source inventory, candidate and Postal configuration passed |

The five counted test groups total 407 pass results, zero failures and three skip records. The Accounts browser and logout tests ran separately in the stack and the pricing assertion ran in the Builder gate. Results are execution counts, including overlapping coverage. An early installer redirect check rejected the same-origin Listmonk login redirect and an initial CSV denial fixture supplied an invalid audience ID. Both were corrected and retested.

The disposable PostgreSQL server was 17.12. Local psql and dump clients were 18.3. Checks included the 191 boundary, 203 checksums and names, repeat deployment, no schema difference, role denials, revoked membership, duplicate enrollment, two isolated passive Listmonk 6.2.0 engines, ClamAV 1.5.5, synthetic TLS SMTP and IMAP, browser session recovery, desktop and mobile flows, and paired five-object restore with disposable encryption. Web routing and Builder model calls used isolated test doubles. The browser run exercised the local flow. It did not traverse production TLS ingress. No remote bucket or registry was accessed.

## External gates

See the [operator procedure and checklist](production-operator-runbook.md) and [immutable source manifest](production-release-manifest.json). Docker and Caddy were unavailable on this host. The standalone Compose executable parsed the plans. The Linux installer namespace, mounted credentials, actual Caddy validation, allowlisted egress, real Postal lab, production SSO, multi-tenant host routing, live AI and billing acceptance, registry receipts, host controller actions and off-host recovery for this revision remain unverified. The controller requires protected files, private endpoint aliases and networks supplied by the operator. It never automatically publishes ingress. No new image digest is asserted.

The next operator action is to review the pinned implementation and authorize its normal main integration for a fresh immutable build. Production activation remains a separate decision.
