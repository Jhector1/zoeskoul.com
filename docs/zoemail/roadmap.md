# ZoeMail V1 implementation roadmap

The operator selected local main at **2b6f79566b6451a8f75d35057782997af163c668**. The clean feature/zoemail-v1 worktree at ~/Documents/NextJSProject/zoeskoul-zoemail-worktree matched that commit before discovery. Local main was 49 commits ahead of origin/main. Leave V20, the release worktree and live infrastructure alone. Synchronization, integration and remote publication need separate review.

| Step | Required evidence | Status |
| --- | --- | --- |
| A · foundation | Ownership, Accounts and project authorization, policies, operation contracts, migration, negative tenant tests, platform regression | Local increment verified, integration gated |
| B · business mail | Provider safety and vault, IMAP cursor recovery, native inbox, SMTP and reconciliation, authorized Network Solutions scenario A | Pending A |
| C · application mail | Gateway capabilities, forms and SDK, abuse gates, durable inquiry, transactional status and recovery, scenario B | Pending B |
| D · studio | Versioned design, shared AI and media, visual editor, sanitized compiled preview, test delivery | Pending C |
| E · marketing | Consent import/export and projections, isolated Listmonk, Postal, sender DNS, campaign lifecycle, events, scenarios D and E | Pending D |
| F · execution | Revision approval, one scheduler, admission, recovery, analytics and cancellation, scenario C | Pending E |
| G · release preparation | Scenarios A–G including isolation and platform regression, load, backup restore, diagnostics, immutable artifacts and operator review | Pending F |

All steps belong to V1. Each requires executed evidence, remaining limitations and a local review commit. No provider, DNS, commercial or production activation is implied.

## V1A review point

See the [architecture audit](architecture-v1.md), [decisions](decisions.md) and [executed verification and file inventory](v1a-review.md). The server transaction, nine Prisma models, Accounts epoch check, role isolation and capacity checks work locally. The authoritative business membership, mail-specific Accounts exchange and approved Payment allowance are still missing. The fixture uses an explicitly provisioned project owner and injected server decisions. This is a local review milestone. Customer access and provider work remain gated.

During review local main advanced to 1a99432ef019d308b1c18a1aa29f29bb361a7351. That change affects only the private Payment edge Compose definition. No synchronization was needed or performed. Recompare the exact canonical Accounts, Payment and database revisions when the operator finishes V20. If contracts change, review and authorize a forward merge of that verified main into the feature worktree, reconcile the manifest and rerun the recorded checks before any separate integration decision.
## V1A.1

Supersedes the V1A integration hold. Starting revision 1ff9e92103fb8539ce99dde1fd969058fbeb352f. The [local authority increment](v1a1-review.md) passed its isolated gate. Proceed into B with bounded development grants. Production is still closed.
