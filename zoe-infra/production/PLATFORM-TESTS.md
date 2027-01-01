# Platform qualification record

**Withheld.** This is a human-readable test summary. It grants no release,
database, provider or authority permissions. All counts are per run and overlap.

| Check | Observed result |
| --- | --- |
| Publication | All 12 inventory digests appeared in successful main workflow logs for the recorded SHAs across 6 runs. AI used attempt 2. No rebuild. |
| Deployment controller discovery | 786 tests, 782 passed, 4 skipped. The subsequent focused suite below included later changes. |
| Controller follow-up | 177 passed including the platform transaction, schema, writer and ingress guards, Infra, Mail workspace, signer, Storage, preparation, Compose and AI. |
| Housekeeper | 134 passed. No live image eviction. |
| Isolated PostgreSQL | 17.12 and 18.3 passed the real Prisma 203 to 224 upgrade, ledger and checksums, schema diff, repeat deploy, four SCRAM logins, adoption replay on empty inventory and Hosting close/open replay. Neither cluster contained customer data. |
| Mail and Runner | First-tenant database enrollment passed on 18.3. Runner Compose rendering passed separately. These covered two discovery skips. Root-owned reconciliation and the Linux socket test remain skipped on the workstation. |
| Application tests | AI 81 passed with the isolated database, Hosting 9 passed, Storage 34 passed, Learning admission 8 passed. |
| Cross-service | Storage conservation passed 100 checks. Build and Mail Storage HTTP and database checks, Hosting restricted journal restart and replay, and compiled AI gateway/worker smoke passed. |
| Interruption | Simulated host dispatch interruption across all 18 phases with real on-disk journal reload. No full two-host crash or live traffic restoration test. |
| AI | Source resolver exposed OpenAI image, Gemini video and video polling with synthetic keys. Invalid key permissions suppressed video. Both canonical media price readiness checks returned true. No live provider, spend or account entitlement test. |
| Docker | The isolated AI image pull timed out before startup. The second VM also stalled unpacking it. The test pulls were cancelled. No end-to-end Docker acceptance, private Hosting worker startup or deployment qualification receipt. |

## Remaining gates

The installed Web Housekeeper lacked first-install support at discovery.
The old Learning Runner lacked the required admission mount and could not
prove the routine release contract. The combined path verifies a pre-enrolled
Learning Runner. It does not perform legacy enrollment or install Learning
Admin. No live authenticated combined peer approval, qualified runtime reports,
host-specific approved plan or dynamic Storage, signer or Hosting approvals
were produced. Existing published runtimes are retained. The new hosted
runtime selection, independent successor releases, occupied rollback
displacement, and complete forward recovery still require end-to-end
qualification. The activation interface must remain unused until these
conditions are resolved. No production mutation was performed.
