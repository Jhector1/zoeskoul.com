# V1D · Add versioned Email Studio and metered design generation

The Studio uses one immutable MJML revision and derives its HTML and text. A delivery worker rechecks the artifact digest before handing off a test.

## Reuse audit

Extended the same command dispatcher, project checks, database outbox, delivery fence, Workspace, shared iframe, composer downloads and storage measurement. The new Studio UI mounts GrapesJS for email components and its native undo history. ZoeBuild's website source editor and project media library depend on its router, credentials, private assets and website runtime. They stay with ZoeBuild. The media projection returns approved published URLs keyed by project and canonical asset hash. No private key, R2 URL generator, image generator, upload path or asset catalog was copied.

The restricted ZoeBuild AI endpoint uses the existing Accounts proof, project reader, resolveBuildAccess, current text model and createRequiredZoeBuildAssistantTransport. The new server compiler is the sole HTML producer for previews, test sends and campaigns. MJML 4.18.0 (MIT) matches [grapesjs-mjml](https://github.com/GrapesJS/mjml) 1.0.8 and its mjml-browser dependency. GrapesJS 0.23.9 and the plugin use BSD-3-Clause. Retain notices. Source editing is intentionally a safe subset of [MJML](https://documentation.mjml.io/). No includes or raw components are accepted.

## Verification and limitations

Migration 20261229160000_zoemail_studio adds immutable MailDesign revisions and a restricted media function. Project access, storage capacity and parent revision checks precede commits. Duplicate creates a new series. Compile input is capped at 64,000 characters and 600 tags. Browser simulation cannot reproduce every email client. Managed images need explicit published URL mappings in ZOEMAIL_PUBLISHED_MEDIA and approved HTTPS image hosts. Upload and AI image generation remain in ZoeBuild. The preview sandbox blocks remote resources. Studio AI requires ZOEMAIL_AI_ENABLED, a separate shared ZOEMAIL_AI_SECRET and approved user credit and pricing policy. No paid model was invoked. These controls are off by default. Live AI, media publication and client compatibility remain gates.

Fresh PostgreSQL passed 196/196 checksums, 1 administration test, 11 restricted tests and 34 application tests including equal hashes, revision change, forbidden include, tenant isolation and exact HTML delivery. ZoeMail and ZoeBuild typechecks passed after compiling the missing existing registry runtime declarations. No Learning source was changed.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. The [V1G runbook](v1g-review.md) records cumulative checks and remaining live gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoebuild/src/app/api/zoemail/route.ts
apps/zoemail/next.config.ts
apps/zoemail/package.json
apps/zoemail/src/app/Studio.tsx
apps/zoemail/src/app/Workspace.tsx
apps/zoemail/src/app/layout.tsx
apps/zoemail/src/applications.ts
apps/zoemail/src/commands.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/studio.ts
apps/zoemail/tests/protocol.test.ts
packages/db/prisma/migrations/20261229160000_zoemail_studio/migration.sql
packages/db/prisma/schema.prisma
packages/db/scripts/bootstrap-fresh-database.md
packages/db/scripts/bootstrap-fresh-database.py
packages/platform-server/scripts/zoemail/roles.sql
packages/platform-server/src/access/business.postgres.test.ts
pnpm-lock.yaml
```
