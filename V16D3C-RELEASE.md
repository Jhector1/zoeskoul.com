# V16d.3c · Project compatibility and verification recovery

Local review on main. No commit, deployment, production access, database change, container restart or change to Central Accounts authority. Learning, Student and Teacher work remains paused.

## What the incident establishes

A source export alone cannot establish R2 availability. The reported revision 10 export had 52 distinct media references, 18 matching exported files and 34 unmatched references, including the eight reported 404s. Those counts came from the incident report. The private export, project identity, signed revision manifests, object bytes and revision 11 failure trace were unavailable for local review. No conclusion about deletion or the precise production request follows from the local reproduction.

A synthetic imported application reproduced two independent problems. Its catch-all returned the homepage successfully and answered the health URL with HTML. A second fault, a supported Vite configuration with public copying disabled, omitted all four admitted media files. Both production builds and TypeScript checks succeeded even with those omissions. The corrected candidate served the required JSON and the exact admitted files.

## One preparation path

- The shared build-preparation package derives the TanStack Start profile from the stack and template registries. The Worker reads its required build files, script and package manager from that profile. Publication and inspection share database-lane detection. Actual database runtime authority remains mandatory.
- Inspection reads the canonical text and binary manifest. Its bounded in-process cache holds 64 immutable findings keyed by revision, declared stack, template and policy fingerprint, text and descriptor digests. A cache hit still requires input identity calculation. It never authorizes object access, dependency installation, verification or a save.
- ZIP import, editor opening, manual draft saves, dependency bootstrap, AI proposals, candidate assembly, production preparation and publication use this path. Reads and manual saves report findings without silently altering the saved source. Eligible additions travel in the prepared candidate and the normal version-checked write. The existing first-publication repair path is restricted to eligible unactivated database-free drafts and uses the audited writer. Existing live releases do not change on inspection.
- Only absent, unambiguous platform files are copied from the registered template. These include the router entry, Vite and TypeScript configuration and the ordinary application health handler. Existing implementations, alternate handlers, ambiguous routing, missing customer root layouts and unsupported configurations require review. The trusted framework build owns route generation. No customer file is deleted to produce passing evidence.
- Compatible unsigned ZIP manifests can receive missing registered pins and the supported build command. Existing custom scripts and versions are preserved. Approval, exact-version checks, signed locks, legacy runtime cutover and reconciliation retain their existing authorization gates. No inferred third-party package, credential or repair script is installed.
- Static route, middleware, configuration, environment, import, database and media findings are bounded advisory checks. They can miss computed imports or dynamic configuration. AI context is limited to permitted file paths and diagnostic codes, with environment details withheld. Explicit repair and design requests use the existing source editor, inspection tools and proposal review. Technical normalization alone gives no permission to redesign.
- Independent managed-file operations keep the narrower V16d.3b verification policy. Executable changes and publication keep their applicable build, runtime and isolated rendering gates. A redirect, 404, 406 or HTML catch-all is insufficient for the ordinary JSON health contract. Database-backed verification uses its existing dedicated probes.

## Media identity and failure evidence

1. The owner-scoped revision reader verifies source history, manifest and variant pins. The editor may display descriptors without reading bytes. Hydration and detached execution resolve only the admitted object for that revision and check length and SHA-256. Missing objects, read failures and integrity mismatches are logged separately. No fallback to another revision or an arbitrary remote URL is permitted.
2. Runner verifies materialized public files before Vite. After compilation it fills missing admitted files in the private dist/client tree by exclusive creation, refusing links, collisions and size or digest discrepancies. It then reads and verifies the immutable artifact. Restored compiled candidates also undergo artifact verification. A pre-existing artifact is never modified.
3. The existing preview recovery path, Worker HTTP transport and isolated browser reader share public media identity handling. They accept the exact historical query `?q=` and a single bounded cache parameter named `v`, `t`, `version` or `cache`. Encoded separators, traversal, double decoding, unauthorized queries and endpoint access fail closed. The browser still requires a declared client member and matching HTTP status, MIME and bytes. Large responses keep the existing bounded relay. No external network permission was added.
4. Before starting the isolated browser, a bounded HTML parse checks direct, eager media in the actual SSR response. Data literals, templates, script contents, lazy images and alternate sources do not establish required resources. Uncertain runtime loads stay with the browser. The check never grants a successful render.
5. Correlate `ZOE-MANAGED-RESOURCE`, `ZOE-PUBLIC-MEDIA`, `ZOE-WORKER-BROWSER-RESOURCE` and `ZOE-WORKER-BROWSER-RELAY-MISMATCH` in the private logs. Evidence includes the safe public path or a redaction, category, stage and where available revision, artifact digest and membership. No query, object key, credentials, response body or arbitrary URL is logged. A source reference with no binding, failed object read, source materialization error, restored compiler omission and denied relay read have separate evidence. The browser diagnostic protocol remains closed.

## Saved generation work

Use **Verify after repair** for an eligible previous-revision pending draft. Ordinary and admin owners use the same admission checks. The claim locks the project head and checkpoint, verifies session, operation, funding and prior execution, and compares both revisions in a repeatable-read snapshot. Only one revision consisting of the exact eligible platform additions is accepted. Customer node identities and contents, managed asset IDs, object bindings and variant provenance must still match. Concurrent edits, stale checkpoint hashes, changes to a staged path and incompatible scopes fail closed.

The claim reseals the checkpoint in the same transaction, preserving staged edits, selected placement receipt and paid ordinal. A new verification-only grant cannot dispatch a paid generation step. On the same head a completed legacy resource or platform rejection can rotate its Runner correlation once at a policy boundary. A current, unchanged confirmed rejection stops with a repair message. Transport and capacity retries keep their existing budgets. The previous successful-evidence epoch is invalidated. A verified save still requires the exact rebuilt candidate, successful receipts and the normal head compare-and-swap. An interrupted admission rolls back with its claim. An interrupted verification retains its checkpoint.

Automatic rebase deliberately excludes intervening customer edits, multiple revisions, working or intermediate drafts, saved-repair scope and connector or database-bound tasks. A manually implemented health handler with different bytes requires review. The actual revision 10 checkpoint has not been opened or promoted.

## Local validation

| Check | Result |
| --- | --- |
| ZoeBuild source suite, excluding opt-in acceptance | 728 files passed, 3 skipped. 5,277 tests passed, 50 skipped |
| Runner build services and routes | 121 files, 1,001 passed |
| Shared application, contracts, preparation, storage, billing and database-coordination suites | 55 files, 431 passed, 21 skipped |
| Python renderer policy, CSP, lifecycle, budget and compiled relay | 13 passed, including loopback large-file transfer |
| Imported compatibility fixture with local registered dependencies | 4 passed, including the explicit production test normally skipped |
| TypeScript | Passed for build-executor-contracts, build-preparation, Runner and ZoeBuild |
| Local production-mode Runner and ZoeBuild builds | Passed, including the Runner TypeScript runtime smoke check and five static Next.js pages |
| Frozen lockfile check | Offline lockfile-only validation passed for all 58 workspace manifests |
| Private inventory acceptance | Guard loaded, 1 skipped. No live storage credentials or production data used |
| Whitespace check | git diff --check passed |

The production fixture uses Node 22.23.1, pnpm 10.33.0, Vite 8.1.5, Start 1.169.4 and Router 1.170.46. It imports a synthetic ZIP, projects managed editor references, hydrates a simulated immutable object store, runs Vite and TypeScript twice, and probes the compiled Node wrapper on loopback. Before repair, GET / and GET /api/health both returned 200, with a non-JSON health body. After repair, the home request returned 200 and health returned 200 with `{"ok":true,"service":"generated-application"}`. Four media requests with `?q=` matched bytes and MIME. Synthetic media exercise transport and integrity, not playback or decoding. The isolated reader and Python relay were tested separately.

| Fixture | Local artifact SHA-256 |
| --- | --- |
| Before | `19bf79e33514c6f94c145020238755f29e83e99ecbf0339fd5146ca7b1727600` |
| After | `21b43392f4920c357cf88845c80772c730935193b854af684705f0807cbbba83` |

These hashes apply only to the disposable fixture. Existing release images, rollback artifacts and customer revisions remain untouched. The Runner declares parse5 7.3.0 directly. Local checks used a link to the already installed locked package after pnpm reported a store mismatch. The lockfile was checked using an isolated copy of the workspace manifests. A clean image install is outstanding.

## Remaining acceptance

- On an authorized restored local project, the opt-in `importedMediaInventory.acceptance.test.ts` uses the existing local media database guard. Supply the existing pilot settings plus `ZOEBUILD_INSPECT_IMPORTED_MEDIA=1`, `ZOEBUILD_INSPECT_PROJECT` and `ZOEBUILD_INSPECT_REVISION`. Run it explicitly for each revision. It reads the owner-scoped projection and checks each managed public/media object independently. Keep diagnostic output private. Static unconfirmed references alone do not fail the project.
- Reconcile the 34 paths and eight 404s against the authoritative descriptors and object checks for revisions 10 and 11. Correlate the rejected request to the correct artifact hash. Confirm missing, inactive, materialization, omission and relay cases using actual evidence.
- Exercise OJ 0.5.20 preview with two effective slots, Vite production compilation, real isolated Linux Chromium rendering, large media, hosted publication delivery and rollback in an authorized environment. Verify storage reconciliation and unchanged owner/support auditing. Test interrupted and racing claims on PostgreSQL. Confirm eligible recovery preserves the hero, object identity, usage ledger and paid ordinal before approving promotion.
- Ordinary and standalone functional testing, AI browser debugging, autonomous functional repair and Central Accounts production authority remain disabled. No deployment is authorized by these notes. Production images require separately authorized clean verified main commits, immutable digests and rollback artifacts.
