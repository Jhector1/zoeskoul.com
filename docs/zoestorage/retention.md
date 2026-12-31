# ZoeStorage V1H1 retention review

## Authority

The scheduled Web housekeeper owns image eviction. It now recognizes ghcr.io/jhector1/zoeskoul-zoestorage for zoestorage-zoestorage-1 and ghcr.io/jhector1/zoeskoul-zoeai for zoeai-zoeai-1, zoeai-interactive-1, zoeai-generation-1, zoeai-media-1 and zoeai-research-1. The existing image_retention.py performs all image removal. The deployment controller has no prune operation.

Install the approved housekeeper and controller together through the existing host process. Follow zoe-infra/production/HOUSEKEEPER.md for audit, enrollment, enablement, reconciliation and timer operation. Audit mode never removes images. In an existing enrolled enforce configuration the scheduled run can automatically enroll the new families when all tracks have verified completed release evidence. No timer or configuration was changed during review.

## Evidence and policy

* storage-transition.json is the protected head under the shared deployment lock. The completed release writes exact container IDs, service names, current registry digests, source revisions, one rollback digest and revision per service when available. Head integrity and host, phase, full group membership and the corresponding local image labels are checked. A new gateway starts with one slot. The second distinct image establishes rollback.
* Independent upgrades preserve the last distinct predecessor for unchanged services. Remote rollback reverses changed pairs. Recovery preserves the original accepted pairs. Historical storage-event files are audit records. They never implicitly pin all old images.
* Reserve before pulling. Reserved, stopping, drained and applying states hold the accepted and proposed references and defer scheduled execution. An abandoned pre-stop reservation requires an approved cancel. Later failures need re-drain and review. Fast rollout cannot supersede a controlled service. The scheduler checks for a new pending operation again before removal.
* Every shared repository uses the union of its tracks. Hosted renewal, unrelated Mail releases, completed jobs and other consumers keep their own evidence. A missing service, mismatched instance, unresolved operation, stopped dependency, unverified shared consumer, outside alias or unavailable registry manifest can retain extra images. Two slots per service is the steady-state target. Record the reason for each exception and reconcile through the owning controller. Never force the count down.
* Before removing an eligible historical image the engine verifies the immutable registry reference, refreshes inventory, release state, health, operation pins and aliases, and writes the existing intent/result audit. Only non-force image removal with --no-prune is permitted. This policy never removes containers, volumes, project data, R2 objects, published artifacts or rollback manifests.

## Local proof

The 52 housekeeper tests include the actual scheduled collect, enrollment, apply and refresh paths with simulated Docker inventory, registry verdicts, removal and host audit writes. Tests cover both new families, five shared AI tracks, missing and stopped services, customer aliases, drift, pending changes between review and execution, registry refusal, first release and a successful third-image eviction decision. The controller suite also sends a real two-generation release head through the housekeeper reader. The nine existing image retention self-test groups passed. Real registry access, service identities, root audit ownership, timer installation and non-force execution remain separate host gates.
