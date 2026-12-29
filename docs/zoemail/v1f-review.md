# V1F · Bind approval to immutable campaign inputs and checkpoint dispatch

Local campaign creation, validation, approval, scheduling, pause, resume, cancellation, per-recipient execution and outcome reporting are wired to the mail worker. Revised drafts require a separate approval. Existing schedules remain visible until explicitly cancelled.

## Reuse audit

The project and business access checks, advisory lock, contact membership, resource allowances, immutable studio artifacts, event outbox, lease journal, worker loop and authenticated feedback adapter retain ownership. Added campaign.ts and MailCampaign (migration 20261229180000) because neither a message nor a generation job represents a marketing approval. The scheduled row itself is the only registration. No second cron, external clock, credit store or recipient directory. The new Campaigns view extends Workspace. The new confirmation URL verifies an HMAC tied to a tenant and journal row. Staff revocation cannot invalidate that capability. Suppression in the shared contact mutator now stops pending deliveries for every origin, eliminating separate withdrawal and bounce logic. No dependency or license changes from E.

## Verification and boundaries

Fresh 198-migration PostgreSQL replay and drift, restricted roles, 1 administration, 11 mail database, 37 application tests passed. Browser test separately gated. Mail typecheck passed. Concurrent registration after client disconnect created one event. Invalid artifact and approval, pause/resume, post-registration unsubscribe replay, duplicate and invalid feedback, tenant denial and ambiguous provider loss were exercised. Cumulative platform regressions in G. No changes to the ZoeBuild generation scheduler or customer SMTP channel.

Approval includes actor, project, exact revision and compiled hash including subject and preview, sender challenge, audience and frozen contact IDs, filter, timestamp, timezone, limits and budget. Worker rechecks authority, membership and suppression before submission. Run one supervised local marketing lane per test tenant with ZOEMAIL_LANE=marketing. Max 500 selected per registration, lower grants prevail. The single row transaction guards materialization. Per-recipient leases expire to uncertain. A provider request already in flight may arrive after withdrawal. Never resend an uncertain row automatically. Review provider evidence before resolving. Recipient caps are local rolling admission controls. No commercial charge or final billing window is asserted. Click and image events require explicit opt-in and trusted ingress. Operator validation still required for provenance, inbox placement, sender reputation, HTTPS links and real worker infrastructure. Active external scheduling remains disabled.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. The [V1G runbook](v1g-review.md) records cumulative checks and remaining live gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoemail/src/app/Campaigns.tsx
apps/zoemail/src/app/Workspace.tsx
apps/zoemail/src/app/api/unsubscribe/route.ts
apps/zoemail/src/campaign.ts
apps/zoemail/src/commands.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/engines.ts
apps/zoemail/src/worker.ts
apps/zoemail/tests/protocol.test.ts
packages/db/prisma/migrations/20261229180000_zoemail_campaigns/migration.sql
packages/db/prisma/schema.prisma
packages/db/scripts/bootstrap-fresh-database.md
packages/db/scripts/bootstrap-fresh-database.py
packages/platform-server/scripts/zoemail/roles.sql
packages/platform-server/src/mail/operations.ts
```
