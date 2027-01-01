# Combined platform schema phase — 5e2cf009 candidate

This is an internal database phase, not an operator command or a qualification
of production activation. The V1A–V1E controller mutation gate remains intact.
It uses the existing canonical Prisma runner and candidate image, with no new
application image or separate migration ledger. The source inventory contains
224 migrations. The observed live baseline is exactly 203 applied migrations;
21 remain, starting at `20261230160000_zoemail_project_catalog`.

The new `platform_schema.migrate` and `platform_schema.provision` functions
are intended to be called by the same qualified activation transaction that
owns `deployment.lock`, the live cross-host writer fence, image admission,
role credentials and durable journal. Neither function is callable through
`deploy.sh`. The enclosing controller must not supply an invented fence or
journal. The staged image must have passed admission before its Prisma CLI
is run. The migration credential must come from the existing protected
migration authority; never use a product or superuser URL for Prisma.

The database phase checks the exact cluster, complete pinned migration
inventory, source in the candidate image, matching ledger checksums, and
restricted migration login. It writes a durable intent before invoking
Prisma. It never rewrites a migration ledger, retries a partially applied
migration, or resolves a failed migration. If all 224 migrations are applied
and the original dispatch intent is present, it can reconcile completion.
Unknown or partial outcomes stay fenced for forward recovery.

After successful migration, the second phase executes the pinned Storage,
AI, and Hosting grants in one PostgreSQL transaction, reuses AI's read-only
privilege preflight, sets SCRAM verifiers from the four prepared protected
password files, and verifies the four logins through the private DB network.
The enclosing controller must still run the product-specific readiness and
privilege checks, database conservation and workload/authority reconciliation
before admitting traffic. A failed grant dispatch is never blindly repeated.
No passwords or raw command output are written to the event journal.

The release is pinned to the original application candidate and migration
bytes. Controller-only changes do not require rebuilding that image. A
changed application release or migration set requires a new reviewed scope.

Remaining integration: a live, recoverable writer-fence transaction spanning
Payment, existing Build/Mail, Accounts/Web, Runner and Hosting, complete
runtime Compose/credential manifests and provider connectivity, occupied slot
reconciliation where required, Storage adoption/settlement, Hosting delegation
and authority transition, final release settlement and reopen. This phase is
not independently authorized to stop services or change production. Tests
exercise mocked command dispatch, ledger and role transitions, not a running
PostgreSQL or Docker engine.
