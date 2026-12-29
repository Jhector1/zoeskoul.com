# ZoeMail architecture decisions · V1

## 001 · Reuse the server package and database

Keep provider-independent operations under packages/platform-server/src/mail. Share Prisma generation, Accounts proof validation and resource arithmetic. No import from an existing customer request path, no new service dependency and no live feature flag. Add independent deployment surfaces only when they serve working capabilities.

## 002 · Explicit business boundary

Use a provisioned, opaque tenant identifier with an owner and an explicit set of ZoeBuild projects. Recheck live ownership. Map a dedicated low-privilege database login to one tenant, independent of mutable request settings. This requires bounded pools and provisioning review before scale-out. No account-wide merge or enrollment. Leave multi-user delegation closed pending a platform membership contract.

## 003 · Contact changes are durable facts

Serialize changes per business initially. Couple normalized identity, purpose, consent evidence, membership, suppression and a redacted event receipt in one database transaction. A retry must match its original operation and authorized scope. Unsubscribe is durable and independent of paid growth. An outbox receipt never proves external delivery. Avoid provider-specific tables and a second scheduler.
## 004 · Central membership and exchange

Use one local app deployment per bound business login at this stage. No tenant choice in request payloads. Only authenticated members may enter. Admins may manage ordinary membership. Only the owner can grant private resource permissions. No project grant implies mailbox or campaign access. The trusted platform control plane uses changeBusiness. Product database roles cannot write that graph directly. Test callbacks remain test-only. The projected policy consumes explicitly scoped expiring grants with no automatic paid tier inference.
