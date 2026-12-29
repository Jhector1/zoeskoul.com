# V1I · Prepare reproducible mail artifacts and operator release checks

Release preparation is local and non-deploying. The reproducible source inputs and operator procedures are available. No application image, live Postal service or production authorization exists from this work.

## Reuse audit

- Reused the platform Node base family, frozen pnpm dependency graph, Prisma generator, current mail web and worker entrypoints, central configuration, readiness and ZoeInfra image_retention.plan. Extended the documentation for [V20 integration](v20-compatibility.md) and [release operations](release-runbook.md). The [final ownership audit](duplication-audit.md) maps cross-product responsibilities.
- Introduced one Dockerfile for both web and worker processes and one offline packaging script for the missing committed mail source closure, version/license manifest and non-mutating retention rehearsal. They contain no deployment authority. The existing production executor remains unchanged. No per-worker image family, second retention algorithm or separate policy catalog was added.
- The archive uses the original packages/ui-styles/colors.css alongside pnpm's workspace graph. Integration tests remain in the full checkout because they import ZoeBuild. Packaging the website service into a mail image would expand access unnecessarily. No new npm dependency or runtime fork was required.

## Verification

Reviewed H at ddd4412dc. Frozen offline install in a separate source extraction resolved 15 workspaces including ZoeMail and 741 installation entries. Generated Prisma Client 7.8.0, compiled the DB package and typechecked the isolated application. A first typecheck exposed the integration-only ZoeBuild import. An initial browser request exposed the missing color tokens. After correcting the source selection the local development server served the home page, the unconfigured health endpoint returned 503 and the worker refused production mode with MAIL_DISABLED. The full configured development health and Chromium tests passed in H.

The current machine's pnpm inventory returned 510 distinct package/version/license entries including development tools. Node 22.23.1 and pnpm 10.33.0 were used. Key dependencies include Next 16.1.1, React 19.2.3, MJML 4.18.0, ImapFlow 2.15.3 and mailparser 3.15.17 under MIT, Nodemailer 11.4.1 under MIT-0 and GrapesJS 0.23.9 and grapesjs-mjml 1.0.8 under BSD-3-Clause. The installed platform-specific libvips dependency reports LGPL-3.0-or-later. Review the complete target inventory and distribution obligations, including separate services, before shipping. Neither the inventory nor a successful typecheck is a vulnerability clearance.

Synthetic retention tests kept current, rollback, stopped-container and in-flight IDs. Only the unreferenced image became eligible after acceptance. No deletion occurred. The Compose CLI 2.39.4 parsed pinned Postal, MariaDB and Mailpit configuration and the supplied keys matched the tagged schema. The upstream schema example required quoting the literal IPv6 wildcard for the local YAML parser. No production image was built on this feature branch. Docker Engine was unavailable, so build, actual service health, relay isolation, persistence, delivery performance and restart remain open. No MAIL or DELIVERY host cleanup was enabled.

## Release decision

Hold activation. The [V1H results](v1h-review.md) are local integration evidence. Live provider, actual AI accounting, hosted runtime, R2 publication, real DNS, protected deployment, production origins and entitlement approvals remain operator gates. The measured MAIL lab allocation is provisional. DELIVERY sizing depends on Postal measurements. Only a reviewed main candidate with a rollback pair and all gates satisfied may proceed to a separate owner decision.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. Use the [acceptance guide](acceptance.md) for the isolated procedures and remaining gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoemail/Dockerfile
docs/zoemail/duplication-audit.md
docs/zoemail/release-runbook.md
docs/zoemail/v20-compatibility.md
packages/platform-server/scripts/zoemail/release.py
```
