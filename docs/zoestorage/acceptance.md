# ZoeStorage V1 local review record

**Disposition — incomplete for local sign-off.** No production acceptance,
deployment, live bucket, live provider, customer database or commercial change.
The parent is a51a11155aa015449f1ac570275622f698d21d52. See architecture.md for
integration provenance, inventory.tsv for the 1004-path baseline screen,
operations.md for deployment and recovery, performance.md for measurements,
evidence.txt for sanitized outputs and skips.tsv for each gated test.

## Runs on the isolated branch

Full product package runs used the workspace test scripts and Vitest JSON
reports on macOS with Node 22 and pnpm 10.33. Production releases were not
built. The final Build run used four workers, a 30 second test timeout and
an isolated starter dependency tree for imported-project compatibility.

| Suite | Passed | Skipped in this run |
|---|---:|---:|
| Build including the delegated image helper | 5444 | 51 |
| Mail | 122 | 23 |
| Accounts | 92 | 0 |
| Payments | 145 | 21 |
| Runner | 1836 | 1 |
| Shared package selection | 1288 | 36 |
| Storage protocol and architecture | 4 | 0 |
| AI including PostgreSQL | 81 | 0 |

These runs had zero failures. Counts are test executions, without adding
overlapping reruns. Shared coverage includes platform-server, app-config,
db, build-application, build-contracts, build-executor-contracts, build-core,
build-ai, build-preparation, build-materializer, build-routing and ai-json.
General runs exclude dedicated acceptance patterns where configured.
The full monorepo, every optional acceptance script and all browser suites
were not run. Learning, Student and Teacher feature work remains paused.

Of 132 gated cases, 111 subsequently passed, 20 remain gated and one failed.
An initial Build run without the imported-project dependency tree also skipped
the imported compatibility case. It passed in the final run. The 20 open
cases comprise 17 Mail exchange cases (target PostgreSQL 18 versus active
platform 17), real clamd, Linux filesystem enforcement, and a read of an
existing Gemini operator pilot job. Keep those gates intact. The simulated
Mail protocol checks do not substitute for real malware scanner recovery.

**Unresolved failure.** The isolated historical payment_v18 suite passed
15 of 16 on PostgreSQL 17. The abandoned Square refresh case at
apps/payment/src/payment.postgres.test.ts line 579 expects a missing credential
after disconnect. apps/payment/src/merchant/connections.ts line 311 explicitly
retains encrypted credentials for recovery. Both files are unchanged from
the baseline. Reconcile retention and recovery requirements with Payments
before accepting the regression. No assertion was relaxed and no sensitive
record was deleted to make this green.

## Separate checks and failure boundaries

* Typechecks passed for storage-core, storage-client, zoestorage, Build, Mail
  and AI. The workspace needed the existing curriculum prerequisite builds.
  The product PostgreSQL script passed execution, checkpoint and working
  preview tests (3). Chrome verified Vite updates during synthetic generation.
  scripts/zoeai/postgres.sh also exercised nonempty restore and worker recovery.
* PostgreSQL 18.3 isolated billing harness passed 48/48 managed binary tests,
  including simultaneous replacements, source CAS rollback, independent
  browser retries, unauthorized project access, restored aliases with newer
  edits, retained pins, mixed folder batch restore, purge versus restore,
  stale upload debit, lost DELETE response and exact AI deletion fencing.
  Separate billing runs passed 33 tests, 35 resource/catalog/policy tests,
  two hosted domain and renewal cases, and one standalone database journal
  case. Counts overlap. The latter used a fresh dedicated 55432 instance
  and --rehearse-tutoring-index-order. Bare deploy on an empty cluster
  reproduced the historical missing tutoring index. The platform bootstrap
  and ordered rehearsal pass without editing any old migration.
* Canonical Payments simulator used the separate 127.0.0.2 cluster, Redis
  and repository network guard. Merchant and funding passed (2), Build spend
  gates passed (29), affected web AI settlement passed (9). After seeding
  merchant and applying subscription-consent.sql, store-custody.sql and
  recurring.sql to a disposable fixture, subscription, recurring and vault
  each passed. These supplemental scripts are fixture prerequisites outside
  Prisma. Missing fixtures initially caused absent-table and permission errors.
  The historical suite also required consent DDL. No deployment took place.
* Mail PG18 passed business authorization, 11 SQL cases, all three TLS
  protocol cases and the site fixture. Both browser login and logout fence
  passed. Browser widths 1360 and 390 covered anonymous API, connection,
  reading, reply all and expiry with fixture Redis restart. Outbox isolation,
  tenant provisioning, five paired objects, staging, approved pins, journals,
  object references and submission archive restoration passed. The separate
  Build pricing gate passed. The AI, Mail and payment fixtures with hardcoded
  system temporary directories were run with local scratch paths and matching
  path guards under this worktree. Temporary fixture edits were restored.
* scripts/zoestorage/rehearse.sh uses the exact baseline archived from Git,
  disposable PostgreSQL on 58438, random SCRAM credentials and synthetic
  rows. It requires installed dependencies, PostgreSQL 18 tools, Node 22,
  a clean environment and access to baseline Git history. Run with bash from
  the root. It retains the stopped synthetic cluster under ignored .cache.
  Both clean histories passed their checksum gates (206 and 207). In-place
  upgrade was rehearsed on a restored nonempty copy. A rolled-back DDL
  transaction, two deploys and zero Prisma schema diff passed. The rollback
  simulation is not a crash of the migration engine.
* An invalid synthetic key blocked metadata adoption. In the valid fixture
  one Mail row, three originals (one pending) and one variant were inventoried.
  The interrupted transaction left zero receipts. First committed batch added
  four and the second added zero. Used units stayed 103 and the 7-unit hold
  remained reserved, settled zero. A restart preserved 100 snapshot lines
  comparing history, row counts and aggregate row hashes across scoped tables.
  This fixture has no publication pins. Pin and published-reference behavior
  was tested separately. No inferred physical byte conservation from hashes
  of metadata. No relocation, rebilling, reference rewriting or deletion.
* apps/zoestorage/recovery.mts exercised the real gateway, client and restricted
  PG login in independent processes with synthetic object ports. A SIGKILL
  interrupted an active range read. Replay after restart, corrupt bytes,
  wrong owner or write ID, tampered input and archived-project access failed
  closed. Concurrent duplicate verification retained the hold and the correct
  image returned intact. A second run on the same restored fixture added
  missing bytes, simulated range timeout and project revocation while a read
  was paused. Service restarts, normal drain and the hold check passed.
  Verification itself is not settlement. The transactional managed suite
  covers settlement and replay separately.
* Existing multipart and optimization tests cover lost responses, part
  validation, resumption and failed processing with synthetic storage. A
  real-origin browser closure during multipart upload, live service and
  worker termination during settlement, parallel folder writes at scale,
  long-range provider timeouts and provider-side deletion uncertainty need
  additional end-to-end exercises. Do not equate a fake timeout to a network
  partition or a graceful database restart to storage failure.

## Enforcement, scope and open release checks

Run pnpm --filter @zoeskoul/zoestorage test. The architecture test walks
apps/*/src and packages/*/src JS and TS excluding tests and the service. It
checks literal imports and re-exports including barrels, named policies and
key prefixes, direct transport patterns and selected Prisma mutations and
byte calls. A reviewed writer list covers source transactions and product
journals. The check cannot prove semantic equivalence, resolve all aliases,
computed dynamic imports or custom SQL, or inspect external code and bundles.
Review new writers, SQL, service exports, runtime artifacts and credentials
independently. The offline production import check in scripts/zoestorage/closure.sh
uses a Git archive and a frozen pnpm closure. YAML assertions check private
network, immutable reference, read-only mounts and no published port.
Docker and Compose executables were unavailable. An actual image build,
Compose evaluation, UID and secret mounts, resource pressure, private
network policy and service drain in containers remain unverified.

The design consolidates shared storage code with two signed private HTTP
capabilities. It still trusts server-local ports for admission, writes,
delivery, Mail and lifecycle transactions. Build retains source and
publication-aware orchestration, including purge. Existing workers remain
responsible for recovery. No generic cross-product grant or direct browser
PUT was enabled. The rollback-compatible AI inline input and local readback
paths remain until versioned cutover. End-to-end Build to AI to storage
dispatch, large-object deadlines, incident telemetry, private transport,
role audits and live-like staging canaries remain gates. Full credential
isolation behind a remote service and universal adoption across every
namespace have not been established. Original and variant metadata and
Mail fingerprinting do not replace a provider audit or a publication
manifest. No MasygLink, Learning or future product data was migrated.

## Reproducing review materials

After the four commits, run bash scripts/zoestorage/release.sh from the clean
feature worktree with a previously unused output directory. The script uses
tracked HEAD, deterministic gzip, two archive hashes and an incremental bundle
requiring the exact baseline. It excludes environment dotfiles and the unrelated
SQL zip. The example runtime contract remains. The bundle includes only the
feature history after the baseline. Check SHA256SUMS with shasum -a 256 -c
and run git bundle verify from a repository containing the baseline. The
manifest covers history.txt, paths, source.tar.gz and changes.bundle. Use
these for review only.
