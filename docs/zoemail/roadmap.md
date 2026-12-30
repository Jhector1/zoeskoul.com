# ZoeMail V1 implementation roadmap

The operator selected local main at **2b6f79566b6451a8f75d35057782997af163c668**. The clean feature/zoemail-v1 worktree at ~/Documents/NextJSProject/zoeskoul-zoemail-worktree matched that commit before discovery. Local main was 49 commits ahead of origin/main. Leave V20, the release worktree and live infrastructure alone. Synchronization, integration and remote publication need separate review.

| Step | Required evidence | Status |
| --- | --- | --- |
| A · foundation | Ownership, Accounts and project authorization, policies, operation contracts, migration, negative tenant tests, platform regression | Local increment verified, integration gated |
| A.1 · canonical integration | Central exchange, business membership and finite development grants | Local verification passed at 0e2950a18 |
| B · business mail | Provider safety and vault, IMAP cursor recovery, native inbox, SMTP and reconciliation, authorized Network Solutions scenario A | Local implementation, live scenario A outstanding |
| C · application mail | Gateway capabilities, forms and SDK, abuse gates, durable inquiry, transactional status and recovery, scenario B | Local form and SDK checks passed, hosted ingress gated |
| D · studio | Versioned design, shared AI and media, visual editor, sanitized compiled preview, test delivery | Local Studio and editor verified, live media and AI gated |
| E · marketing | Consent import/export and projections, isolated Listmonk, Postal, sender DNS, campaign lifecycle, events, scenarios D and E | Passive Listmonk verified locally, Postal contract only |
| F · execution | Revision approval, one scheduler, admission, recovery, analytics and cancellation, scenario C | Local execution and worker restart verified |
| G · release preparation | Scenarios A–F including isolation and platform regression, load, backup restore, diagnostics, immutable artifacts and operator review | Local evidence recorded, operator gates open |

All steps belong to V1. Each requires executed evidence, remaining limitations and a local review commit. No provider, DNS, commercial or production activation is implied.

## V1A review point

See the [architecture audit](architecture-v1.md), [decisions](decisions.md) and [executed verification and file inventory](v1a-review.md). The server transaction, nine Prisma models, Accounts epoch check, role isolation and capacity checks work locally. The authoritative business membership, mail-specific Accounts exchange and approved Payment allowance are still missing. The fixture uses an explicitly provisioned project owner and injected server decisions. This is a local review milestone. Customer access and provider work remain gated.

During review local main advanced to 1a99432ef019d308b1c18a1aa29f29bb361a7351. That change affects only the private Payment edge Compose definition. No synchronization was needed or performed. Recompare the exact canonical Accounts, Payment and database revisions when the operator finishes V20. If contracts change, review and authorize a forward merge of that verified main into the feature worktree, reconcile the manifest and rerun the recorded checks before any separate integration decision.
## V1A.1

Supersedes the V1A integration hold. Starting revision 1ff9e92103fb8539ce99dde1fd969058fbeb352f. The [local authority increment](v1a1-review.md) passed its isolated gate. Proceed into B with bounded development grants. Production is still closed.
## V1B

The [native business mailbox](v1b-review.md) is verified locally with controlled transports. The [operator gate](network-solutions-acceptance.md) is still open. Require authorized external evidence for Network Solutions, real OAuth, scanner and worker recovery before accepting scenario A. The following reviews record subsequent V1 progress and remaining release gates.
## [V1C · Extend native mail and project inquiries](v1c-review.md)

Website submissions use a bound project and verified mailbox, with a committed inquiry and a transactional delivery checkpoint in one V1A transaction. The provider remains independent of persistence.
## [V1D · Add versioned Email Studio and metered design generation](v1d-review.md)

The Studio uses one immutable MJML revision and derives its HTML and text. A delivery worker rechecks the artifact digest before handing off a test.
## [V1E · Add consent administration, verified senders and passive delivery adapters](v1e-review.md)

Marketing uses existing contact evidence, explicit suppression and controlled delivery projections. DNS and provider execution are disabled unless the local operator configures them.
## [V1F · Bind approval to immutable campaign inputs and checkpoint dispatch](v1f-review.md)

Local campaign creation, validation, approval, scheduling, pause, resume, cancellation, per-recipient execution and outcome reporting are wired to the mail worker. Revised drafts require a separate approval. Existing schedules remain visible until explicitly cancelled.
## [V1G · Verify recovery, passive projections and reviewed agent actions](v1g-review.md)

Local verification covered the contact SDK, mailbox, reviewed AI proposals, visual editing, passive Listmonk, worker restart, controlled HTTP delivery, feedback, isolation and restore. Operator acceptance is open. The implementation is development-only.
## [V1H · Verify isolated mail integrations and harden delivery boundaries](v1h-review.md)

Local evidence covers the generated inquiry page, native mailbox fixtures, passive Listmonk, restricted PostgreSQL, Redis exchange, Studio and real ClamAV. Production remains blocked.
## [V1I · Prepare reproducible mail artifacts and operator release checks](v1i-review.md)

Release preparation is local and non-deploying. The reproducible source inputs and operator procedures are available. No application image, live Postal service or production authorization exists from this work.
