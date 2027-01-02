# ZoeMail V2 — platform-wide self-service activation

Base: `496528f3203a4039cf23cf82015f4a7c4dce47af` (source archive).

## V2A.1 — existing-tenant owner routing and enrollment

This patch is the first compatibility increment, **not** universal provisioning
or permission to activate production. It removes the per-project configuration
requirement for an existing, configured canonical personal Mail tenant. Existing
static project routes keep precedence. No database schema, credentials, grants,
quota, provider allowlist, storage gateway, delivery or worker settings change.

- On Web, the new `ZOEMAIL_WORKSPACE_OWNER_ROUTING_ENABLED=1` opt-in permits an
  unmapped project to use the configured peer whose route is the first 32 hex
  characters of SHA-256 of `mail-<verified user ID>`. This is the same business
  naming/hash convention used by the initial personal tenant. A client cannot
  supply the owner, tenant or peer address. An authenticated current Accounts
  session and current, non-archived project ownership are required before the
  private request. The existing route-table parser still validates the entire
  table, including unique routes, secrets and project identifiers. No fallback
  to another tenant if a project is explicitly mapped.
- In Mail, an enabled and valid production workspace can admit explicit
  `project.enroll` independently of external mailbox capability. The existing
  `workspaceCommand`, live browser check, tenant-bound `mail_context`, ownership
  and epoch checks, and idempotent `mail_enroll_project` database routine remain
  authoritative. A denied `list` never silently becomes a write. The existing
  UI's Enable project email action performs the explicit binding. Standalone
  requests cannot supply a project enrollment authority.
- Existing non-personal business tenants continue using reviewed static project
  mappings. There is no automatic assignment of shared businesses. Existing
  tenant-specific workspace secrets and RLS remain intact.
- Unprovisioned users fail closed; no peer, entitlement, role, secret, or tenant
  is manufactured by the Web request. A configured route does not itself confer
  authorization. Workspace enrollment does not enable a mailbox, send mail,
  connect a provider, grant resources or bypass an expired entitlement.

### Acceptance of this increment

1. Apply to a clean isolated worktree at the base revision; run `git apply --check`
   and `git diff --check`.
2. Run the Web handoff, Mail runtime policy, workspace enrollment, and app-config
   tests, plus typechecks. Run the existing PostgreSQL Mail security regression
   and browser tests in an isolated test environment (never production accounts).
3. Test owner A's existing project and new owned project, owner B's project,
   archived/deleted projects, expired Accounts authority, suspended tenant,
   revoked/zero resource allowance, cross-business binding, malformed and duplicate
   route rows, missing peer, and repeated explicit enrollment. Test a missing
   mailbox with workspace enrollment permitted and provider operations denied.
4. Verify no new secrets or grants are visible to Web, Builder, or the browser;
   verify ZoeStorage, ZoeAI, and ordinary existing routes are unchanged.
5. Mixed-version ordering: keep owner routing off while qualifying the new Web
   and Mail images together. Only enable the Web flag after compatible tenant
   images and existing entitlement and route maps are verified. Disable that flag
   to restore static routing; previously valid project enrollments are not deleted
   or rolled back by a configuration switch. Do not change the first-workspace
   release profile without a separately reviewed rollout.

## Original V2A.1 requirements for later milestones

For subsequent implementation, evidence and launch restrictions, see [V2 review](v2-review.md) and [V2 operations](v2-operations.md). The following requirements record the scope at V2A.1.
The current first-workspace profile restricts features, and the operator-only
provisioning and complimentary approval are not suitable for public requests.

### V2A.2 — durable provisioning and payment entitlement

Use the existing canonical business graph and a stable personal business ID;
reuse the existing tenant if present. A request authenticated by Accounts should
resolve only its own business and eligible subscription; the payment authority
must grant bounded Mail resource allowances using its canonical policy. No blanket
complimentary grant, copied first-tenant approval, or subscription duplication.
Persist an idempotent provisioning identity, state, generation and safe reason;
concurrent requests must converge. Existing active tenants are not replaced.

Keep role administration, password issuance and isolated infrastructure setup
outside browser-facing Web, ZoeBuild and Mail. Extend the existing protected Mail
provisioning path rather than granting runtime roles CREATEROLE, BYPASSRLS,
SUPERUSER or a general Docker socket. Provision disabled first, using uniquely
scoped credentials and resource policy; verify database/network isolation and
storage admission before marking a tenant ready. Record recoverable checkpoints,
reconcile crashes and preserve data on suspension or failure. Prove all steps with
a real PostgreSQL rehearsal and concurrent/crash recovery tests.

### V2B — dynamic peer directory

Replace the temporary owner-route fallback and static per-tenant secrets table
with a server-owned, access-controlled directory and secret references (not
credentials in browser data or general-purpose database reads). Resolve a
verified user/project to its current active business and tenant generation.
Support project transfers, multiple authorized businesses, stale routes, peer
rotation and revocation. Keep tenant runtime identities and RLS until a shared
runtime design provides equivalent proven isolation; do not collapse everyone
into the existing tenant. Route only to fixed trusted service identities.

### V2C — self-service mailbox onboarding

Require a validated provider profile, authenticated account connection and scoped
resource allowance; replace manually approved account addresses with a durable
verified account binding rather than dropping the check. Support reviewed provider
profiles, starting with Network Solutions. Store mailbox credentials using
versioned, tenant-scoped authenticated encryption; preserve rotation history.
Keep connection limits, TLS/hostname and resolved-address checks, network egress
restrictions, rate limiting, and ClamAV. OAuth provider support is a later adapter
where needed, not implied by generic IMAP/SMTP. Never ask the user to expose a
mailbox password in chat, logs or Compose output.

### V2D–F — workers, product integration and delivery

Use the existing durable worker/checkpoint contracts and bounded tenant-scoped
scheduling. Verify sync, draft, forms, marketing and design features separately.
ZoeAI is the AI provider boundary; ZoeStorage is the object storage boundary;
Accounts and Payments remain authoritative for identity and allowances. Maintain
per-tenant audience, sender and campaign isolation and verified sender/consent,
suppression, receipt, archive, uncertainty and quota rules before enabling delivery.
Shared infrastructure is a design option only when isolation, recovery and capacity
have been proven; it does not authorize removing per-tenant isolation.

### V2G — production qualification

Require two independent new users, an existing tenant, distinct identities and
mailboxes, denied foreign access, duplicate provisioning recovery, revocation,
quota enforcement, browser acceptance, and migration/rollback compatibility.
Qualify resource and network capacity before opening to all eligible users.
Production activation is operator-controlled; this patch does not activate or
restart services. Preserve two-release image retention and existing customer data.
