# PostgreSQL canonicalization — local qualification and controlled transition

`packages/app-config/postgres-policy.json` is the common desired-major and active-platform identity contract. `targetMajor` is 18; `platform.activeMajor` remains 17 until the actual platform cluster upgrade is reviewed and activated. The existing customer application cluster stays independent. No environment value can switch the production engine check or hostname. New local fixtures use `ZOE_POSTGRES_BIN` (or discover one matching installation). They verify every required tool's major, not just `psql`.

## Apply and verify locally

This change is an incremental patch against the current V2A working tree, not the pristine `eedcc4b...` revision. Keep all V2A edits and the new migration. Do not run `git reset --hard`. Review `git apply --check` and `git diff --check` first.

```
export ZOE_POSTGRES_BIN=/usr/local/opt/postgresql@18/bin
python3 -B packages/db/scripts/postgres-policy.py status
bash scripts/acceptance/postgres-local-qualification.sh --database
```

`--browser` adds the local Accounts/Redis/browser fixture; use a checkout without real `.env` files and set `ZOEMAIL_CHROMIUM` to an absolute Chromium/Chrome executable. The runner sanitizes the environment, verifies free local ports and uses the existing disposable cluster harnesses. First-tenant enrollment runs the real database Enrollment suite; Compose/signature/operator-controller suites remain separate release gates. It does not qualify live providers, Listmonk/ClamAV availability, Docker images, or the production-shaped restricted exchange while the active platform identity remains PG17. It does not deploy. The historical 203-migration V1 staging receipt stays distinct from the current 204-migration bootstrap. The generated Mail fixture SQL derives from the original reviewed SQL and adds a strict fixture-only Unix socket, role, scratch-directory and database guard; the production SQL is not widened.

## Mac cleanup

```
python3 -B packages/db/scripts/postgres-local-inventory.py
```

The inventory is read-only and only probes known local Homebrew data directories. Review DB names, owners, sizes, client counts, version and port; stopped, inaccessible or ambiguous clusters are not cleared for removal. Keep backups private and encrypted. For PG15 databases, rehearse an offline logical dump/restore into a disposable PG18 target first, check role/extension compatibility, database-name collisions, row counts, ownership and permissions. Then schedule local writers to stop, take a final verified backup, restore or upgrade under reviewed scope, reconnect and validate all local consumers. Do not merge two clusters with `pg_upgrade` into an existing populated cluster. Only after independent restore and app acceptance may the operator stop/uninstall the old Homebrew server, and separately authorize deletion of its data directory. Do not remove `libpq` until `brew uses --installed libpq` and dependent software are reviewed. No legacy data is removed by this patch.

## Remaining platform cutover work (not authorized by local PASS)

The repository's current operational PG17/PG18 physical identities, existing volume names, signed rollout/recovery journals, production database guards, historical payment fixtures and Judge0 manifests are not automatically renamed. Those are separate reviewed deployment/compatibility boundaries. The shared active identity now feeds the migrated TypeScript and CJS application guards, but the legacy deployment scripts, SQL operator contracts and Compose infrastructure must be reconciled as a coordinated upgrade candidate before selecting the stable PG18 platform host. Do not set the active profile to 18 merely to make a fixture pass.

1. Read-only live inventory: actual majors, immutable image digests, cluster system IDs, data directories, extensions, collations, role membership, logical slots, credentials scope, writer inventory and in-flight deployment journals; reconcile any recovery-required state first. Inventory the learning database independently and qualify the pinned Judge0 build against PG18. Leave it unchanged until verified.
2. Build an isolated PG18 platform candidate with its own new volume and system ID, exact approved image digest, private network, no production writer credentials. Verify a protected PG17 backup and globals, restore to candidate and compare the complete migration ledger, database objects, extension versions, ownership, ACLs, sequences, row counts and financial/identity/mail invariants. Treat system-ID transition as explicit new evidence, not a string replacement.
3. Rehearse stable private logical DNS alias, application runtime guards, SQL provisioning/role contracts, backups and recovery, payment webhook/authority fencing, Accounts/SSO, ZoeMail and customer hosting. Keep PG17 production and customer PG18 untouched. No automatic production build or activation from this local qualification.
4. Review a coordinated immutable candidate release, fence writers and verify a fresh final backup; activate under the existing operator-controlled durable journal with all service pins bound to the new cluster. Prove continuity of Accounts, Payments, mail, publishing, hosting, and rollback/forward-recovery procedures. Never start a PG18 image against an old PG17 data directory.
5. Only after successful manual activation and retention/recovery review update the active profile to the verified PG18 identity, retire legacy operational guards and decommission old physical resources. Historical evidence remains immutable. Local PG15 cleanup is independent of production cutover.
