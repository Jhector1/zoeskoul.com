# Zoe housekeeper — operator-controlled enrollment

The existing `image_retention.py` remains the single eviction engine. The new
housekeeper uses its inventory, exact accepted current/rollback pairs, live
container references, immutable GHCR verification, non-force eviction,
revalidation, audit records and the same host `deployment.lock`. It also uses
the existing retained-policy validator and corrective-release independent
closure validator. No Docker image, database, Redis instance, or separate
retention engine is introduced.

## Policy and rollout boundaries

- The existing canonical maximum is two local release images per logical
  release track. Current and verified rollback are the ordinary pair. Shared
  repositories may contain the union of distinct tracks, not two copies per tag.
- Completed deployment history is not a retention exemption. A genuine running
  or stopped container reference, an active reservation, a missing immutable
  registry identity, or an unresolved recovery operation remains a reported
  blocker until reconciled. A completed one-shot container does not get a new
  permanent release slot. No container is removed by this controller.
- Known Web release families include ZoeStorage, ZoeAI, ZoeBuild, shared Web, Accounts, Payments, ZoeMail,
  signer and the audited ZileCommerce release repositories. Known Infra families:
  Runner and the independently pinned thumbnail renderer. The latter is audit
  only pending integration with its executor pin authority. Unknown/third-party
  images are reported, not automatically removed. Rootless customer execution,
  previews, publication and hosted runtime images remain under their existing
  authorities, not the rootful platform collector.
- Cache cleanup reuses the canonical 2GB target. Normally only unused cache
  older than 24h is selected; at >=85% disk utilization unused younger cache can
  also be selected. Docker can retain active cache; the target is not a physical
  space guarantee. No image/volume/system prune or containerd filesystem deletion.
- The systemd timer invokes one rootful, lock-coordinated reconciliation every
  five minutes. Audit-only is the installation/upgrade default. Enforcement is
  explicitly enabled for reviewed first-party families. External ZileCommerce
  deployment writers have not been demonstrated to share the lock, so they
  remain audit/one-shot review only. Infra routine-only provenance requires
  independently verified Web acceptance; the timer does not fabricate it.
- This is the first housekeeping rollout, not a universal pre-pull admission
  gate. Existing direct rollout post-deployment retention remains in place.
  Pre-pull two-slot reservations across every deployment controller, external
  writers, rootless preview enforcement, log rotation and retirement of actual
  obsolete container dependencies require further integration. Do not report
  complete platform-wide enforcement until those gates have been qualified.

## Local verification

```
python3 -I -B zoe-infra/production/image_retention.py --self-test
python3 -I -B zoe-infra/production/housekeeper_test.py
bash -n zoe-infra/production/install-housekeeper.sh
bash -n zoe-infra/production/housekeeper-hosts.sh
git diff --check
```

## Operator installation and immediate cache recovery

From the repository checkout, run:

```
bash zoe-infra/production/housekeeper-hosts.sh install both
bash zoe-infra/production/housekeeper-hosts.sh cache web
bash zoe-infra/production/housekeeper-hosts.sh plan both
```

Installation transports only the explicit reviewed source files and verifies
its SHA-256 before root extraction. It checks the baseline host identity,
executes offline self-tests, installs root-owned code/configuration, and starts
an audit-only timer. No release deployment, restart, migration or data deletion.
Cache cleanup is a separate, explicit operation; it takes the deployment lock.

`HOUSEKEEPER_PLAN` includes image IDs, exact registry references, release revision,
consumer names and reference blockers, not container environment variables.
`HOUSEKEEPER_PLAN_SHA` binds the full review and root-owned configuration.
`HOUSEKEEPER_SUMMARY` is the concise view. Check the plan for unresolved work,
verify rollback provenance, and reconcile dependencies with the owning controller.

## One-time pair adoption and automatic enforcement

The config is `/etc/zoe-housekeeper/config.json` (root-owned 0600). For a legacy
release track without usable accepted journal evidence, the operator may adopt
an independently reviewed exact pair under `pairs`, e.g.:

```
"zoeskoul-payment": {
  "current": "ghcr.io/jhector1/zoeskoul-payment@sha256:<64 lowercase hex>",
  "rollback": "ghcr.io/jhector1/zoeskoul-payment@sha256:<64 lowercase hex>"
}
```

Use actual reviewed digests only. A verified current-only adoption can set
`rollback` to null when there is no valid rollback; it must not be guessed.
Unreferenced migration/storefront release artifacts need an explicit reviewed
pair in `artifacts`, keyed by exact repository. A previously reviewed pair
cannot authorize cleanup of a different current image; the engine must find
new accepted release evidence or defer. No guessed creation-date rollbacks.
Edit config only while housekeeping/deployment are idle, then generate a fresh
plan. Do not put registry credentials or other secrets in this file.

On the relevant host, as the operator, after reviewing its exact plan:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py apply --plan-sha <reviewed-sha>
# After apply, regenerate the plan because the inventory changed:
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py plan
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py enable --plan-sha <fresh-reviewed-sha> --cache-enabled
sudo systemctl start zoe-housekeeper.service
sudo systemctl list-timers zoe-housekeeper.timer --all --no-pager
```

`apply` performs only independently proven families, revalidating every removal;
`enable` records approved automatic scope, and subsequent runs re-plan without
requiring an operator to click/confirm every eviction. A deferred status is not
an assertion of compliance. The timer continues, reports violations and retries
only through fresh plans; it will not force-delete or restart production services.
A host-busy exit (75) is a normal deferral. Actual unresolved recovery remains a
blocker even when the filesystem is under severe pressure.

To return to audit-only without affecting applications:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py disable
```

To disable scheduling entirely, `sudo systemctl disable --now
zoe-housekeeper.timer`. There is no database rollback or production activation.

## HK2 — one-time historical residency and release-track reconciliation

HK2 preserves the original V20E21 journal and both manual operation receipts.
It does **not** create `independent-closure.json` or `closure-evidence.json`,
does not declare the historical cutover complete, and does not waive any
financial, provider, backup, browser or webhook acceptance gate. An explicitly
reviewed local-residency retirement may instead abandon historical V20E21
resume, bind the exact canonical journal status and receipt bytes, observe the
current healthy topology, and prove the immutable manifests of the older
platform images before releasing their local storage pins. The separate
`image-residency-retirement.json` record is under the historical journal's
root-owned directory; the historical journal and manual receipts are unchanged.
Unknown or registry-unavailable images remain pinned. Already approved exact
registry references that were temporarily unavailable can be retried during
scheduled enforcement; actual removal requires fresh registry verification.
A changed journal or new abort/corrective journal fails closed.

**Do not resume an old V20E21 executable/archive after approving retirement.**
The updated coordinated activation source refuses that historical path, but
already-built historical zipapps cannot be retroactively changed. A future
independently reviewed recovery must rehydrate the exact historical image
identities and reconcile the retirement record before any such resume.
Retirement does not certify recoverability of the entire historical operation.

The narrow stale-overlay correction rejects malformed/current-incomplete
receipts while ignoring structurally valid historical Compose overlays that
no longer describe the immutable live image/scope. Existing accepted pairs
remain the canonical source of rollback identity. Tracks with no verified
prior release may be adopted as current-only only after explicit operator
approval and exact registry proof. This intentionally leaves **one** local
release on that track, not a guessed rollback. A verified pair supplied by the
operator in `pairs` remains supported. Migration artifacts may be proposed by
matching an exact shared active Commerce source tag, not a timestamp; this
is not evidence that a migration succeeded. External Commerce writers have
not been integrated with the deployment lock and are eligible for reviewed
one-shot cleanup only, never automatic deletion by this timer.

From the same checkout, install the HK2 upgrade on both hosts, then use the
single interactive reconciliation action on each host:

```
bash zoe-infra/production/housekeeper-hosts.sh install both
bash zoe-infra/production/housekeeper-hosts.sh reconcile web
bash zoe-infra/production/housekeeper-hosts.sh reconcile infra
```

This holds the existing lock; it displays the exact retirement, adoption and
image-eviction plans only as needed and asks for distinct explicit approval
phrases. Press Enter to stop a proposed transition. The final approval enables
scheduled reconciliation for the full coordinated family scope, while still
deferring any family with missing evidence or unsafe dependencies. External
one-shot cleanup requires that no uncoordinated Commerce deployment is active.
A partial/DEFERRED exit is not platform-wide compliance. Do not force removal
or reset the lock to suppress blockers. The remaining universal pre-pull
admission, external writer, rootless preview/renderer, and log rotation
integrations are separate outstanding work.

The cache policy can be enabled independently of release-image approval:

```
bash zoe-infra/production/housekeeper-hosts.sh enable-cache both
```

The controller discovers `--reserved-space` or the legacy `--keep-storage`
from the installed Docker CLI help. The existing completion-relative timer
is preserved; no production application is started, stopped, or recreated
by this upgrade. A normal housekeeping lock conflict is a deferral.

## HK3A: canonical admission review and automatic verified enrollment

`image_retention.release_slot_review(review, candidates)` is the shared, pure
pre-pull slot projection. Each changed track reserves the existing current and
the incoming immutable reference. A no-op preserves its existing rollback. A
shared repository retains the union of slots for all its tracks. Existing
container references, unresolved operation pins, unknown aliases and missing
registry identities remain blockers. Candidate manifest digests are never
assumed to equal Docker image IDs.

The host command is read-only and takes the existing deployment lock:

```sh
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py \
  admission-plan --targets-json '{"zoeskoul-web":"ghcr.io/jhector1/zoeskoul-web@sha256:REPLACE_WITH_64_HEX_DIGEST"}'
```

Use a real immutable candidate digest from the release build receipt.
`evict_before_pull` lists proposed old local images; `blockers` lists protected
images or missing evidence. `ready_without_eviction` is a projection, not
permission to deploy. Every plan states `mutation_authorized:false` and
`enforcement_implemented:false`. Actual registry availability is checked by
the canonical eviction path, not certified by this review. Do not execute
manual removals based on the projection. The next phase must bind the plan,
registry proof and reservation to a durable recovery journal before removal
and integrate it into the deployment controllers.

Once image enforcement is enabled, a declared coordinated family with a
complete, live journal-proved pair for every track joins the scheduled scope
automatically. Cache-only mode, unknown families, external writers, artifacts
and current-only guesses cannot enable this. New products must explicitly
declare their host/repository/service ownership and publish deployment
evidence; there is no wildcard enrollment of customer workloads. First-release
creation receipts are not implemented in HK3A.

The historical Web local mirror tag and its exact digest alias are recognized
as owned aliases, not independent release tracks. Actual active, rollback and
operation pins are not removed by alias classification. Canonical proof of an
immediate predecessor can supersede a matching current-only adoption; a
conflicting explicitly adopted rollback still fails closed.

## HK3B — durable admission for the manual fast rollout

The rootful `fast-rollout/fast_app_rollout.py --deploy` path now calls the
installed canonical housekeeper under the **same** deployment lock before
any candidate pull. `--plan` remains nonmutating; it does not authorize a
reservation. This first integration is for already enrolled, healthy,
reconciled release tracks. The direct controller cannot silently fall back to
an unguarded pull if the installed housekeeper is missing or old.

- The transaction binds the host, configuration hash, revision, exact target
  digest(s), live container/Compose baseline and canonical per-track review.
  All incoming and displaced digests are proved against GHCR before the
  durable `release-admission-active.json` receipt is written.
- The existing non-force eviction engine makes a slot available. Only a
  displaced verified rollback is eligible. All unrelated/shared consumers,
  real container references and operation pins remain protected. The first
  integration refuses a family with unexplained surplus images or more than
  one required rollback eviction per repository; reconcile it first.
- Capacity is checked before pull (90% existing disk-pressure threshold).
  After pulling, the exact local identity union must equal the projected
  slots; unresolved/ambiguous candidate identities cannot activate.
- Replacement completion is bound to the exact direct-rollout journal,
  live Compose overlay, candidate revision and unchanged non-target consumers.
  This is **image replacement evidence**, not application health or financial
  acceptance. Normal scheduled retention continues after the receipt is archived.
- If a process fails or the host reboots, the reservation remains. Both
  scheduled housekeeping and the updated canonical retention CLI defer, not
  guess or delete. No manual deletion of the active receipt is allowed.
  Other deployment writers and old executable bundles must not be invoked
  while this reservation is unresolved; those writers do not yet share the
  new pre-pull contract.

Under operator control, inspect a reservation on the relevant host:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py admission-status
```

An exact retry of the same fast rollout is supported only if all original
container identities and the original configuration remain unchanged. If no
new candidate is resident and the original live baseline is intact, an
operator may explicitly restore the displaced rollback by immutable digest:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py admission-restore --reservation-id <exact-id>
```

If all replacements and the original direct journal already completed, but
only reservation finalization was interrupted, verify that exact journal:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py admission-finish --reservation-id <exact-id> --direct-journal <exact-absolute-journal-path>
```

If some containers changed but the direct journal did not complete, or the
candidate is resident and the baseline no longer matches, stop for explicit
forward recovery. The controller does not fabricate completion or automatically
stop containers. The reservation and displaced immutable references remain
available. Do not run an older controller to bypass admission.

Scheduled cache maintenance now runs hourly when the host is below the
existing pressure threshold, on the next five-minute housekeeping cycle at or
above 85% utilization, or immediately when the operator explicitly requests
`cache`. A durable successful maintenance receipt prevents repeated no-op
cache pruning after timer restarts. The existing 2GB target and 24-hour normal
minimum age are unchanged. No additional timer or retention engine is added.

Still pending: universal coordinated/Accounts/Payments/Mail deployment writer
integration, first-release receipts, multiple rollback displacements in one
repository, automatic partial-activation recovery, ZileCommerce locking,
rootless/runtime/renderer enrollment and live failure-injection acceptance.
The source-only upgrade does not activate a production application.

## HK3C1: shared-controller admission boundary

Newly packaged controllers that acquire `deploy.lock(BASE/'deployment.lock')`
now consult the installed housekeeper's canonical pending reservation after
acquiring that lock. An unresolved or invalid HK3B reservation blocks unrelated
controller work; the original fast-rollout recovery remains responsible for
resuming or restoring it. This does not modify historical executable archives.

`checks.stage` uses the installed authority before a missing rootful platform
image is pulled. It derives its service targets from `activation.COMPONENTS`
and `SHARED_WEB_NAME`, reuses `admission_plan`/`release_slot_review`, checks disk
pressure and verifies the registry digest, then verifies the actual local
image union after pulling. No new eviction logic is introduced. Rootless
runtime staging retains its separate contract. An already resident digest is
still checked by the existing image identity/revision validator.

This is deliberately a non-destructive adapter: it permits a genuinely free
slot and rejects rollback displacement with
`HOUSEKEEPER_STAGE_DURABLE_ADAPTER_REQUIRED`. The caller's existing stage
receipt remains the candidate pin once written; a crash before that receipt
can leave an orphan candidate eligible for ordinary cleanup and safe restage.
A routine multi-phase rollback-displacement transaction and recovery-specific
pull admission still require integration. Do not bypass these gates with a
manual pull. Pre-existing unmodified deployment archives and external shell
writers are not retroactively fenced by this source change.

Mail enrollment now recognizes the existing completed `state.json` and
`retained.json` controller receipts, with exact service lane, phase completion,
revision, live immutable identity and retained-pair checks. A completed first
release with no actual predecessor has one slot; a separately verified recovery
candidate is not a previous deployed version. A valid subsequent pair can
replace a current-only bootstrap; conflicting reviewed pairs fail closed.
Automatic enrollment remains limited to declared coordinated families. A Mail
controller rerun requiring a historical recovery candidate must rehydrate its
immutable digest under reviewed recovery admission, not assume local residency.

HK3C1 installs the housekeeper source and its matching installed `checks.py`
and `deploy.py` dependencies only. New deployment packages use the updated
source; existing executable archives are unchanged. It does not authorize a
production activation, change enforcement configuration, or enroll external
Commerce, customer runtimes, or third-party services.

## HK3C2A — durable free-slot routine staging and ZoeAI inventory

HK3C2A closes the crash window between a rootful routine candidate pull and
its native stage/preparation journal. `checks.stage` now revalidates even a
resident candidate. The existing deployment lock protects a checksummed,
root-owned per-component receipt under `release-stage-reservations/`, written
before pull. It binds the exact immutable reference, target roster and all
observed shared-family consumer identities. The existing canonical retention
engine uses the receipt in both strict and legacy executable planners. An
interrupted pull can be retried for the same exact candidate against the same
baseline; competing stage or direct replacement of that family is refused.
The native stage and activation journals are not replaced or weakened.

A receipt stops pinning images only when the target is observed current AND
the existing canonical planner proves the exact immediate predecessor for
every changed track. The timer or the next coordinated stage/direct admission
archives that receipt; archived receipts are history, not residency pins.
No-op stages do not create new receipts. The timer still refuses unknown
consumers and unverified pairs, and never deletes containers or customer data.

Read the exact stage receipts (under the existing lock):

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-status
```

If a stage is explicitly abandoned before replacement, use the displayed
component and checksum, after reviewing the native controller's state:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-abandon --stage-component shared_web --stage-checksum <64-hex-checksum>
```

For a schema-1 free-slot receipt, this only archives the staging receipt after
exact original family consumer identity verification. For a schema-2
rollback displacement receipt, see HK3C2B below. Neither case removes an
image, clears native stage or recovery journals, or authorizes deployment. A
partially replaced or changed baseline requires owning-controller recovery.
If the native controller's accepted pair is not available (including Infra
where independent Web acceptance is absent), the stage stays protected until
reconciled. Do not force-delete its receipt.

ZoeAI's five Compose services are recognized as one known image repository
(on either host for inventory; deployment placement is not authorized).
They remain explicitly audit-only until the ZoeAI deployment writer and
first-release/pair evidence are qualified. No automatic enrollment or cleanup
is authorized just by introducing a Compose file or discovering a container.

**Remaining HK3C2 work:** native routine/coordinated activation and rollback
still require end-to-end qualification and recovery after candidate residency.
Accounts/Payments corrective
writers, Mail first and subsequent releases, ZoeAI first and subsequent
releases, the older mutable-tag Web deployment script, independent runner
scripts, and external Commerce deployment writers still need integration or
explicit retirement. HK3D rootless customer/runtime and log maintenance are
separate. Only newly packaged controllers include these changes; do not run
older deployment/cleanup packages alongside active staging receipts.


## HK3C2B — routine rollback displacement

For a reconciled, enrolled rootful routine family, the existing stage guard
can displace at most one verified previous rollback image. It must be unused
by any running or stopped container, any other track, or an outstanding
operation. The existing slot projection and canonical non-force eviction
engine are the sole removal authority. No bulk retirement or implicit
first-release adoption is authorized. Before mutation, verify the candidate
and all displaced immutable registry references; persist the schema-2
receipt with the original reviewed family, projected slots, exact consumers,
configuration hash and checksum. Schema-1 free-slot receipts remain readable.

An interruption before, during or after eviction leaves the receipt in place.
Retry the exact original component and digest against unchanged consumers,
configuration and inventory. When the rollback is already absent, replay the
stored projection rather than infer a new current-only pair. The candidate
and baseline current remain protected in both retention planners. Partial
alias removal or inventory drift fails closed. Once pulled, verification
requires the projected image IDs exactly, with the displaced ID absent.
The native controller alone authorizes replacement, activation and health;
receipt handoff still requires a verified current/immediate-predecessor pair.
Automatic enrollment is deferred while a displacement receipt is unresolved
so the timer cannot invalidate its configuration identity.

The existing `stage-status` and `stage-abandon` commands also handle schema-2
receipts. Explicit abandonment before a new candidate resides restores the
exact displaced immutable digest and verifies its original Docker image ID
and complete original family set. It does not recreate old mutable tags.
If the candidate already occupies the slot, restoration is refused rather
than pulling a third version or deleting the candidate. The owning controller
must reconcile that stage; exact retry is allowed while the original baseline
is unchanged. If the native baseline changed, recovery belongs to that
controller, not this admission adapter. Never force-remove an image or a
receipt to unblock another release. No production qualification is implied.


## HK3C2C — native pre-maintenance admission qualification

Newly packaged routine controllers revalidate the installed housekeeper's
stage reservation at the end of native live preparation, before initial
maintenance (including detached Web execution and the initial Runner fence).
This is read-only: it never pulls, removes, archives or creates a receipt.
The selected component roster, immutable candidate and rollback digests,
prepared image/container IDs and shared consumer baseline must match. A
changed image requires a matching receipt; an image no-op needs none. An
unselected component cannot claim an image replacement. Schema-2 displacement
also revalidates the exact projected image set and admission configuration.
A schema-1 receipt retains the original baseline and candidate identity but
not the full projected inventory; its post-pull slot check is still performed
by the staging adapter. The native gate also refuses a pending direct writer.

Explicit schema-1 abandonment now checks for unresolved native routine
journals before releasing its extra pin. Existing in-progress native rollback
and continuation paths are not routed through the fresh-start gate: their
baseline can already have changed, and they must use their own existing
recovery evidence. Successful handoff still uses the canonical accepted pair.

The offline suite exercises the new gate and existing native binding, Web
transaction, Runner transaction and rollback fixtures. The installed-host
loader is mocked only in these tests. This is not live Docker qualification.
A resident candidate after failed activation still requires native outcome
reconciliation; this change does not authorize automatic candidate removal or
post-candidate restoration. Remaining non-routine writers and first-release
admission are outside this checkpoint. Do not mix old deployment packages
with the new host adapter or install this checkpoint in production alone.

## HK3C2D — explicit pre-native resident candidate discard

For a schema-2 displacement reservation with a resident, digest-only new
candidate, the operator may explicitly abandon the candidate and restore the
original rollback. This is a narrow pre-native operation, not native rollback:
all original container IDs and image IDs must still match; selected workloads
must be healthy; no native staged, prepared or routine evidence may mention the
candidate, including terminal records; no other operation, shared repository
alias, tag or running/stopped container may hold it. The configuration and
original reviewed family projection must still match. Both immutable registry
manifests are checked before eviction. No container or native journal is removed.

Under the shared deployment lock, an exact checksum-bound discard intent records
the local candidate ID before non-force removal through the existing retention
engine. The intent remains a pin even if the candidate loses its digest alias;
ordinary staging, direct admission and fresh native activation are fenced until
recovery is finished. Only after the exact candidate ID disappears does the
existing restoration adapter pull and verify the displaced rollback. Failed
removal or pull retains the receipt and intent. A partially untagged candidate
requires review, not a guessed deletion. On success the archive contains the
reservation and discard intent; an identical future reservation can proceed
without treating the archived intent as an active pin.

After host qualification, review `stage-status` for the exact component and
checksum and, only for this pre-native case, explicitly invoke:

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-discard-candidate --stage-component shared_web --stage-checksum <64-hex-checksum>
```

Retry the same command after a failed discard or restore. Do not run the ordinary
`stage-abandon` command during an active discard. The action refuses any native
preparation, changed baseline, or terminal native rollback evidence involving
that candidate. Post-native transaction reconciliation, including replacement
container IDs and cross-host rollback proof, still belongs to the owning native
controller and is not implemented by this checkpoint. Do not install alone.


### HK3C2E: local native rollback evidence review (read-only)

A native rollback can recreate containers with their original immutable image
but different IDs. Do not modify the original staging reservation or treat
an older accepted pair as automatically bound to these replacement IDs.
The pre-native candidate discard command remains unchanged and refuses native
journal evidence.

Under the same deployment lock, an operator can review the exact schema-2
staging checksum and native Web run ID:

```sh
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-native-rollback-review \
  --stage-component signer --stage-checksum <64-hex-checksum> --native-run-id <64-hex-run-id>
```

This diagnostic uses the existing canonical routine binding reader. It requires
a terminal `rolled-back` Web journal with the exact final zero-migration,
no-image-removal rollback-health event; refuses migration dispatch, renewal
refresh/redirect and paired ACL evidence; verifies the selected plans and
baseline against the staging receipt; checks the resident candidate and original
rollback inventory; and verifies restored container IDs, health, restart
policy and exact rollback overlay contents and Compose labels when recreated.
Other consumers must remain unchanged and no container may reference the
candidate. Immutable registry availability and final snapshot stability are
checked again. Unknown or incomplete evidence is a refusal.

`LOCAL_WEB_TERMINAL_EVIDENCE_VERIFIED` is diagnostic only. It is not a new
accepted release pair or permission to remove an image, archive a receipt,
restore an older image, change a journal or activate a service. The result
explicitly carries `mutation_authorized=false`, `pair_rebinding_required=true`
and `peer_revalidation_required=true`. It does not qualify Runner terminal
rollback or substitute for current cross-host, workload or native recovery
health checks. Those, other operation pins, and accepted-pair rebinding must
be resolved before implementing post-native destructive recovery. No timer
or deployment writer invokes this command automatically.

### HK3C2F: cross-host rollback recovery plan (read-only)

After local Web terminal rollback qualification, build a checksum-bound
proposal for the original per-track current/rollback pair, using the exact
immutable registry references from the original displacement reservation. The
proposal binds the restored container IDs, including legitimate replacements,
and rechecks local evidence after observing the peer. It does not infer a
predecessor from the newest local image, tag age, or failed candidate.

The native package for this exact run now offers
`transaction-recovery-peer-proof`. The housekeeper verifies the bound native
package digest and on-disk member bytes before invoking that read-only entry.
The entry verifies its native context, existing approval, terminal Web journal
and inactive native transaction units, then uses the existing nonce-bound
`routine-status` RPC (not a phase submission). It accepts only a freshly
verified original ready Runner (`new`, phase-ready) or a restored open Runner
(`rolled-back`, not phase-ready), both inactive. A revoked/missing peer key,
older native package without the new proof entry, or any ambiguous response
blocks the plan; this action does not enroll new credentials.

After consolidated host qualification, the diagnostic invocation is:

```sh
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-native-recovery-plan \
  --stage-component signer --stage-checksum <64-hex-checksum> --native-run-id <64-hex-run-id>
```

The `CROSS_HOST_RECOVERY_PLAN_REVIEWED` output includes the exact prior pairs,
local and peer journal/preparation binding, other active local stage receipts,
and a candidate-pin blocker when an independent local operation still holds
the candidate. A rolled-back peer also requires its own release-pair
reconciliation. An ambiguous prior registry alias is refused, not guessed.
The plan checksum identifies this diagnostic, not an executable approval.
`mutation_authorized`, `candidate_discard_authorized` and `pair_rebound` are
always false. Native journals, config, active reservations and image residency
are unchanged. No timer or writer invokes this diagnostic automatically.

The Web deployment lock protects the local observation; the remote read-only
status RPC is not a durable two-host exclusion lock. A subsequent recovery
transaction must acquire/coordinate both relevant authorities, recheck live
proof and independent pins, persist a resumable discard/restore intent, and
commit accepted-pair rebinding without changing the historical native journals.
This checkpoint does not implement that mutation, Runner-local recovery, or
universal writer enrollment. Do not install it alone.

### HK3C2G: durable local native recovery intent (no image mutation)

A reviewed HK3C2F plan is diagnostic evidence, not a distributed lock. An
operator may now reserve that exact plan under the Web deployment lock. The
reservation requires a fresh identical plan hash, an inactive `new` Runner
peer, no other stage reservations, and no independent candidate blocker.
A rolled-back Runner requires separate peer reconciliation and is refused.
The durable `release-stage-reservations/native-recovery/active.json` binds
one stage checksum, native run, both observations and the original pair
proposal. An identical reserve command revalidates the plan and returns the
same intent; drift or a competing approval is refused without replacement.

After the consolidated release is installed and host-qualified, the operator
can inspect and explicitly reserve the plan using the existing installed
housekeeper (placeholders are the exact hashes from the live review):

```sh
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-native-recovery-plan \
  --stage-component signer --stage-checksum <stage-sha> --native-run-id <run-id>
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-native-recovery-reserve \
  --stage-component signer --stage-checksum <stage-sha> --native-run-id <run-id> \
  --native-recovery-plan-sha <plan-sha>
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-status
```

While the local intent is active, the installed housekeeper defers scheduled
mutation and config changes; native pre-maintenance admission, stage
pull/discard/abandon/handoff and direct admission refuse. The common retention
planner additionally pins the affected repository's resident images. This
fence only covers the integrated writers: it does not stop an unqualified
external writer or a remote peer from acting independently. Native rollback
and diagnostic inspection remain separate from new activation.

Cancellation is an explicit local evidence operation, not recovery success:

```sh
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py stage-native-recovery-cancel \
  --native-recovery-intent-sha <intent-sha>
```

Cancellation atomically archives the exact intent in the same directory and
leaves the original stage receipt and all native evidence untouched. No
candidate is discarded, rollback pulled, pair rebound or native journal
rewritten. `LOCAL_INTENT_RESERVED_PEER_LOCK_REQUIRED` is deliberately not a
completion result. A durable authenticated peer fence and recovery execution
under both hosts' deployment authorities are still required. Do not use this
intermediate checkpoint as an independently qualified production release.

### HK3C2H — bounded distributed native rollback recovery

HK3C2G's approved local intent is now the first phase of a recoverable
transaction. The supported scope is **one schema-2 displaced Web stage**, a
verified pre-public native terminal rollback with no migration/forward
recovery, and an untouched, unselected Infra Runner in `new` state. A selected
or rolled-back Runner, a second outstanding stage, an independent operation
pin or an unknown alias requires separate controller reconciliation.

The exact immutable routine package must include the new authenticated peer
fence/release RPC operations. Infra installs a checksum-bound durable fence
while holding the existing host deployment lock; its native status and
independent operation evidence must still qualify. The Web host persists a
unique link before the request. A lost response or SSH connection never
expires the fence. The common installed admission check refuses both Web and
Infra recovery markers, including older controllers that invoke that installed
check. New native detached jobs and phase submissions also check it. Release
archives a tombstone before removing the peer marker, so a delayed reserve
cannot re-establish a cancelled fence.

After explicit plan approval and local reservation, the operator entry point
is `stage-native-recovery-execute --native-recovery-intent-sha <checksum>`.
It requalifies the candidate, binds the peer fence, records durable execution
intent, removes only the reviewed digest-only unreferenced candidate using the
canonical non-force retention engine, and restores the exact displaced rollback
by GHCR digest after the candidate is absent. An interrupted removal or pull
keeps both recovery markers; exact retries resume rather than invent a third
image. Cancellation is allowed only before execution intent. The optional
`stage-native-recovery-fence` action with the same checksum reserves the peer
without authorizing image operations; cancellation releases that exact link.

The completion receipt binds the original reviewed track pairs to the restored
live container IDs and exact terminal native preparation/journal hashes. Both
scheduled and strict release-pair planning consume that same proof. It is not a
successful activation, and does not modify the owning native journals. A new
container identity does not inherit old recovery evidence. After verifying the
restored local pair, the transaction releases the peer and archives stage,
link, execution and active intent records, with the local active fence removed
last. Lost release responses and interrupted archival are resumable. A retry
of an already archived transaction is reported as historical completion, not
fresh health or deployment proof.

**Release gate:** do not install or use this execution path on production until
all relevant deployment writers are qualified against the same admission fence,
and a two-host rehearsal verifies the actual authenticated transport, process
interruption, registry pulls and retention. Older immutable packages without
the new peer RPC operations fail closed. Direct external writers and old
self-contained executables which bypass the installed admission check are not
qualified by this patch. No rootless/customer container, volume, database,
publication artifact, or native journal is deleted or rewritten by recovery.

## HK3C3A — Retire legacy production writer entry points

The legacy Web and Runner development deploy scripts are **not** canonical
release controllers. On the canonical Web/Infra host identities in
`release-v1.json`, or any host with the housekeeper installation marker, the
following updated checkout entry points refuse mutation before reading private
`.env` files, pulling images, changing pins, or starting workloads:

- `hosts/web/deploy.sh` and `hosts/web/migrate.sh` (mutable-tag deploy/migrate);
- `hosts/runner/deploy.sh all`, `hosts/runner/zoebuild/deploy.sh` (including
  `--pinned`), and direct `hosts/runner/shared/deploy-pool.sh` calls for either
  execution pool (including the Learning wrapper);
- `hosts/runner/migrate-runner-prod.sh` preparation, application, resume and
  historical rollback modes.

The single checkout helper `production/legacy_writer_guard.py` derives host
identities from the existing deployment manifest and treats even a partial
housekeeper installation as managed. Missing/unreadable manifest or helper is
not permission to proceed. Read-only Runner checks and unmanaged development
hosts retain their existing paths. The helper does not acquire a competing
lock, pull images, remove anything, authorize a release, or grant an exception
based on an environment flag. It is invoked before the legacy mutation path.

This is a source-level retirement gate, not a Docker daemon authorization
boundary. It does not modify scripts already installed/copied to production,
intercept arbitrary root commands, authorize gateway-only/renderer/rootless
operations, or qualify external Commerce writers. Existing native ZoeBuild
release and fast rollout paths are not changed. The Learning Runner needs a
qualified independent release adapter before retiring its last operational
writer in production; do not distribute the guarded scripts independently.
Accounts/Payments coordinated admission, Mail release admission, ZoeAI first
release/worker roster and external Commerce adapters remain separate open gates.

Offline acceptance (no Docker or host access):

```
python3 -I -B zoe-infra/production/legacy_writer_guard_test.py
```

### HK3C3B: Shared controller admission and pull adapter

The canonical `housekeeper.admission_prepare_and_pull` function is the shared
in-process entry point for already-qualified rootful image replacement writers.
It uses the existing durable admission receipt, release-slot projection, registry
proof, non-force eviction, inventory validation and accepted-pair contracts. It
is not another retention policy or deployment controller. The caller must own
the canonical deployment lock continuously, independently approve the immutable
build, validate the rendered Compose baseline, and own workload fencing, schema
compatibility, container replacement, health checks and terminal recovery.

The function revalidates live Compose project/service labels, container/image
identity and the baseline image revision. It refuses invalid already-local
candidate metadata before eviction, verifies each requested immutable digest
and disk headroom before pull, pulls only missing images on linux/amd64, and
checks the exact revision, architecture and inventory after pull. A single
shared digest is pulled once for multiple target tracks. It returns the durable
reservation and a digest-to-image-ID mapping only after the projected inventory
is complete. Failures preserve the reservation, and exact retries reuse verified
resident candidates. An invalid resident candidate remains a recovery blocker;
this adapter does not remove it automatically or start a container.

The existing fast rollout consumes this function instead of maintaining its own
pull/metadata loop, and still uses the existing direct journal and
`admission_finish` contract. Older installed housekeeper versions lacking the
adapter fail closed. Deploy the controller and installed engine together after
consolidated acceptance; do not use this source checkpoint as a host upgrade.

Offline fixtures exercise existing enrolled Accounts, Payments, Learning Runner,
and multi-service Mail tracks through the real common planner and reservation
with mocked Docker. These fixtures do not qualify their owning deployment
writers. In particular Mail's native durable lane/tenant receipt, Accounts and
Payments authority transitions, and Learning Runner workload/drain/runtime
checks must be integrated separately. ZoeAI remains audit-only; first-release
admission, external Commerce writers, and native post-replacement recovery are
not provided by this adapter. Do not use direct image replacement as a substitute
for any product's required activation protocol.

### HK3C3C: Existing-tenant ZoeMail release writer

`deploy.py mail activate` now uses the shared admission/pull adapter for a
forward image upgrade of an already accepted tenant. The existing native Mail
controller remains responsible for the approved manifest, exact main revision,
backup, preflight, entitlement, worker drain, tenant activation, and health
checks. Before its first new journal write, it verifies the original complete
native receipts, exact healthy Compose roster and current immutable image.
The approved manifest hash, rendered target plan, original state/retained
receipt hashes, and target roster are bound to the canonical reservation.
The candidate's image check is deferred only during the read-only initial
preflight; after admission and pull, full preflight is mandatory. Native starts
use `--no-build --pull never`.

A complete native activation hands off the exact new current and old current
as rollback through `mail_admission_finish`. This verifies the original
reservation, plan, passed native phases, live container/image identities,
complete tenant roster, healthy Mail lanes, native retained pair, unchanged
independent consumers, and canonical projected inventory. Listmonk has no
mandatory Docker healthcheck; its native running acceptance is retained.
The old state and retained history are archived before the first new native
phase overwrites those mutable files. The Mail acceptance receipt and admission
archive preserve the exact terminal native evidence without inventing a direct-rollout journal. An exact historical
retry verifies the archived evidence and does not repeat entitlement, drain or
start operations. A changed configuration or container identity requires review.

A failed/interrupted pull or post-pull preflight keeps the old native receipts
and the reservation; only the exact owner/manifest/plan/old receipts may retry
under the same canonical lock. If the native journal is started but not
complete, automated retry, generic direct restore, and other deployment
writers are refused. A terminal native success with an interrupted handoff may
retry just the handoff. No automated rollback of a partially replaced Mail
roster, candidate deletion or rollback restoration is introduced here.

Scope: fixed, already accepted tenant roster (all selected containers present
and running, immutable unchanged auxiliary image references, no additional
Compose consumers), already-enrolled repository, forward image upgrades only.
The first signed Mail deployment remains a separate protocol; this upgrade
writer refuses a tenant with no retained receipt. Same-image lifecycle changes,
explicit Mail rollback, first-release image acquisition, topology changes, other
product writers and live two-host rehearsal are not qualified by HK3C3C. Do not
install this checkpoint independently on production. Source-level tests exercise
the real CLI, native phase journal, common admission and accepted-pair planner
with mocked Docker/SQL and preflight dependencies:

```
(cd zoe-infra/hosts/zoebuild/production/deployment &&
 python3 -B -m unittest mail_admission_test -q)
```

### HK3C3D: Accounts, Payment and Learning Runner candidate staging

The historical V20E21 Accounts/Payment authority cutover is a single-use,
revision-pinned transition with first-time service creation and specific database
migrations. It is not a routine upgrade controller. Do not rerun it or fabricate
its receipts to activate a newer image.

The installed housekeeper provides a common `product-stage-plan` /
`product-stage-pull` interface for already-enrolled, healthy existing tracks:
`accounts` and `payment` on Web, `learning_runner` on Infra. The component roster
selects only the Accounts service, canonical Payment service or Learning Runner
respectively. The independent Stripe relay, Upstash relay and ZoeBuild Runner
remain separate consumers, not replacement targets. First releases, topology
changes, migration, authority changes and service activation are not provided.

The plan is read-only with respect to images, containers and release state. It
reports the proposed slot projection and a `HOUSEKEEPER_PRODUCT_STAGE_SCOPE_SHA`
that binds the immutable candidate digest and exact source revision, host policy,
selected healthy Compose identity and current digest, all shared consumer IDs,
original reviewed track pairs, and exact proposed displacement (including aliases).
The approval remains stable on exact pull
retry, including after a displaced rollback is absent. The slot projection is
recomputed by the canonical planner and verified again immediately before the
stage reservation or eviction. This is approval of a candidate for local
staging under the two-image policy, **not** approval of a service restart.

Example syntax for a future qualified installation (do not run this checkpoint
on production yet):

```
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py \
  product-stage-plan --product-component accounts \
  --candidate-reference "$IMMUTABLE_ACCOUNTS_REF" --candidate-revision "$REVIEWED_SHA"
# Review the scope and projected slots; only then supply the exact scope hash.
sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py \
  product-stage-pull --product-component accounts \
  --candidate-reference "$IMMUTABLE_ACCOUNTS_REF" --candidate-revision "$REVIEWED_SHA" \
  --product-scope-sha "$REVIEWED_SCOPE_SHA"
```

The CLI holds the existing deployment lock and refuses competing direct
admissions, recovery fences, conflicting same-repository stages, unknown pairs,
mutable references and changed baselines. It uses the existing durable stage
reservation, registry proof, non-force eviction and post-pull inventory checks.
A verified already-resident image is reused; image metadata must match the
approved linux/amd64 source revision. A failed or interrupted pull leaves the
stage receipt and its pins. Existing `stage-status`, `stage-abandon` and
`stage-discard-candidate` apply according to their existing recovery contracts;
there is no new image-removal implementation. A displaced rollback is restored
only after its slot is free. A staged product receipt cannot be treated as a
ZoeBuild native rollback receipt.

A successful result is `STAGED_NOT_ACTIVATED`. No Compose file, service, database,
Stripe endpoint, OAuth configuration, worker timer, runtime or customer artifact
is changed. Do not install or use this stage interface for a production upgrade
until the owning routine product activation and recovery controllers are qualified;
otherwise the candidate is intentionally pinned without an activation handoff.
The historical V20E21 controller is unchanged. The current tests mock Docker
and host I/O, including the actual staging CLI dispatch. Live host acceptance,
first-release enrollment, routine Accounts/Payment authority-preserving upgrades,
Learning Runner drain/activation and product-native post-activation handoff remain
open. ZoeAI and external Commerce remain outside this scope.

### HK3C3E: independent upgrades of an existing central Accounts service

The existing fast-rollout controller now has an Accounts-only mode for a
healthy, already-central service. It verifies the exact completed main CI
run, smoke digest and registry provenance with the existing candidate verifier.
Source changes must be limited to `apps/accounts/` and the exact operator-only
allowlist; shared authentication, dependencies, configuration and database
changes require coordinated qualification. The committed migration inventory
and Prisma source must remain unchanged. The reviewed plan binds the build
receipt, Compose project, service, current container/image, source changes and
rendered service hash. Deploy requires the exact plan hash and rechecks CI.

Under the canonical deployment lock, the controller verifies central mode,
health, the four production network attachments, no published ports, the
current Compose hash and unchanged authority environment. It uses the direct
admission adapter for the same durable two-image reservation and pull. Do not
pre-stage this candidate; an existing stage requires reconciliation first.
The existing isolated no-network schema helper checks both immutable images
before replacement. Compose recreates only Accounts with no dependency restart
or additional pull. Docker health and an explicit central health probe must
pass before the direct journal releases the reservation; the finalizer also
repeats that probe.

This is not a first activation, authority cutover, migration or zero-downtime
path. Requests may be interrupted, and the probe is not full OAuth, callback
or session acceptance. Partial replacement remains fenced for recovery; a
complete direct journal can use the existing exact finalization procedure
subject to fresh health. No automatic rollback, backup, provider or topology
change. Tests simulate CI, Docker and SSH. The initial combined platform
release, Payments, Learning Runner, ZoeAI and external Commerce are outside
this controller. Keep source-only until consolidated host qualification.

### HK3C3F — Payments durable routine-maintenance boundary

The Payment server embeds a scheduled worker, and zero `PaymentAdmission` rows
at one instant is not a drain. The historical owner transition increments
financial authority generations and would require coordinated caller changes;
it is not a routine image upgrade mechanism.

The new append-only migration `20261231120000_payment_release_fence` adds a
separate database fence. It reuses the two existing advisory lock keys, checks
both live authority generations, and prevents insertion of new admission tickets
and changes to financial authority while the fence is active. Existing tickets
may finish and leave normally; timeouts do not remove tickets. The exact approved
plan token is durable, with released tokens retained to prevent replay. Role
bootstrap and ACL audit recognize the new operator-only functions. No historical
migration is edited. The canonical manifest increases from 206 to 207.

The three operator functions (`payment_release_fence_begin`, `status`, `finish`,
using the full `payment_release_fence_` prefix) are database primitives, not a
standalone production deployment command. Only the existing dedicated Payment
operator login with the correct role membership can call them. A future native
controller must bind the token to the approved deployment plan, acquire the
canonical host lock, verify the exact cluster/authority/roster, persist its own
journal, verify ingress and relay continuity, stage and verify the candidate,
drain admissions, replace the exact Payment service, and verify its identity and
liveness before requesting fence release. It must then verify full readiness and
financial/route acceptance before completing the image reservation. If interrupted,
the database fence and host reservation must remain until reconciled. The existing
Stripe relay and MasygLink are not replacement targets. A zero count is meaningful
only with the exact active fence and verified admission coverage.

Acceptance requires the disposable real PostgreSQL test
`payment_release_fence_test.py` (historical SQL admission functions, isolated
fixture tables), the complete canonical migration replay and schema diff, and
subsequent mixed-version and live integration qualification. No production
migration or Payment activation is authorized by this source checkpoint.

### HK3C3G — Payment-owned activation handoff (source only)

`deployment/payment_release.py` implements a lock-bound `activate()` library
entry point for an already-central Payment service. It is not a standalone
operator CLI. A release front end must supply an independently verified CI
candidate, exact approved plan hash, unchanged old/new source schema and
migration inventory, and root-protected operator login descriptor. Do not call
this library as a substitute for that provenance review or install it in
production before the integrated front end and rehearsal are qualified.

* The `payment-release` admission owner binds the plan, database system and
  both authority generations. Generic direct completion/restoration cannot
  consume that owned reservation. No separate image-retention engine exists.
* The existing canonical database helper image must be the exact retained
  ZoeBuild application image. Payment's standalone runtime is not presumed to
  contain Prisma migration tooling or the operator's PostgreSQL client.
* Existing database migration checksums must match the approved inventory,
  including HK3C3F. The controller performs no migration, authority transition,
  ticket abandonment, database restoration or Stripe configuration mutation.
* Persist the exact plan and image-only Compose overlay; reserve/pull through
  canonical admission; acquire the durable SQL fence using the reservation ID;
  wait for zero admissions; revalidate the unchanged baseline and fence before
  replacing only `zoeskoul-payment` with `--pull never --no-deps --no-build`.
* Verify actual candidate identity, Compose configuration, retained Stripe
  relay/private edge/public edge/database helper identities, relay TLS and
  existing live webhook configuration before releasing the fence. Use `/health`
  while fenced because `/ready` itself obtains financial admission tickets.
* After release, verify private readiness and invalid/unsigned worker request
  refusal through the existing probes, then archive the image reservation.
  If readiness fails after the SQL release, financial admission is already
  open; the image reservation remains active. Do not describe this as an active
  financial fence. Lost replies may be finalized without repeating a restart.
* A missing/stopped or unknown container after a failed replacement remains
  a recovery blocker. Automatic rollback and arbitrary recovery of partially
  replaced services are deliberately not authorized. Completed exact retries
  return historical evidence, not a new claim about live service state.

The initial scope preserves the already-reviewed external worker mode
(`PAYMENT_RUN_WORKER=0`), private networks and unchanged authority generations.
The next qualification must bind the release front end to CI/source evidence,
prove live operator transport, actual Compose configuration and the external
worker and webhook retry/delivery behavior on an isolated environment. This
library does not establish zero downtime, real Stripe delivery, production
migration readiness or a first Payment deployment.

### HK3C3H — Manual Payment release front end (source only)

`deployment/payment_release_operator.py` connects the HK3C3G owning controller
to the existing operator SSH transport. No new release build pipeline or
financial authority transition is introduced. This entry point is **not** a
first-deployment or schema-migration controller.

Prerequisites for a future isolated rehearsal: the HK3C3F fence migration and
restricted operator grants are already applied; the existing Payment image and
retained ZoeBuild DB-helper image carry the identical source schema; canonical
housekeeper code/configuration and service tracks are qualified; source changes
since the actual Payment image revision are confined to `apps/payment/` and the
explicitly enumerated Payment operator files. Any shared package, infrastructure
or schema changes outside that scope require a coordinated release. The first
release that introduces HK3C3F must therefore be qualified separately.

Use the existing `payment-candidate.yml` successful main check run and
`build-payment-corrective.yml` successful main immutable publication run for the
same exact revision. The front end checks the named completed job and steps,
run attempt, smoke/publication digest markers, and immutable registry reference.
No raw CI logs or operator credentials are included in the approval envelope.

Future operator interface (do not invoke against production until rehearsal):

```
python3 -B zoe-infra/hosts/zoebuild/production/deployment/payment_release_operator.py \
  plan --build-run-id <successful-build-run-id> --checks-run-id <successful-check-run-id> \
  --operator-file <existing-root-protected-operator-url-file-on-web> \
  --plan-file <new-local-file-outside-the-repository>
```

Review the resulting private JSON file and `PAYMENT_RELEASE_APPROVAL_SHA`.
It binds exact source and CI evidence, live baseline, database system and
authority generations, restricted operator descriptor path, Stripe endpoint,
retained service identities, Compose hashes, installed code, housekeeper config
and the canonical release-slot projection. Plan review performs no image pull,
image deletion, service replacement, SQL mutation or Stripe mutation; it does
use transient read-only helper containers and provider GET requests. A separate
explicit `execute --plan-file <same-file> --approve <exact-approval-sha>` is
required. Both host actions acquire the canonical deployment lock. Execution
rechecks the CI and source evidence and approved projection before starting;
interrupted operations reuse the same plan and existing reservation, rather
than deriving a new approval from an already-changed container. The root
operator credential stays on Web; no secret is accepted as a CLI argument.

A mismatched credential or orphaned financial fence refuses before initial
image admission. Failure after replacement is still a native recovery boundary,
not permission for blind rollback. Actual CI API output, Compose execution,
operator login/transport, external worker continuity and Stripe delivery must
be proven in rehearsal before installation. Do not enable the legacy mutation
paths or deploy the new migration based on offline fixture success.

### HK3C3I — Learning Runner start-fence prerequisite

The existing Learning image-staging path is unchanged. The next native
Learning image replacement needs a durable workload fence, not a point-in-time
zero-session observation. HK3C3I adds a read-only operator marker and counts
work before entry into the existing serialized start queue. It also exposes
an authenticated loopback-only session-registry observation. This deliberately
does not qualify the initial transition from an old fence-unaware Runner,
perform host marker transitions, replace containers, inspect rootless cleanup
resources, or hand off staged release slots. See `hosts/runner/README.md` for
the exact marker contract. Do not deploy this checkpoint to production on its
own. No new database migration, image-retention engine or Judge0 change.

### HK3C3J — Learning routine activation and drain evidence

The Learning release owner (`learning-release`) now binds the exact plan
checksum and exclusively owns the canonical direct admission finalization for
`zoeskoul-learning-runner-1`. Generic direct admission/finalization and
abandonment cannot bypass the owner. The native library in
`hosts/zoebuild/production/deployment/learning_release.py` shares the existing
admission reservation, exact digest pull, Compose overlay journal and two-slot
retention; it does not introduce a second image retention engine. The separate
pre-pull product staging interface remains staging-only and must be reconciled
before this controller begins. The Compose environment protection is reused
from `cutover_operations.compose_env` by both Payment and Learning.

This is offline-tested, existing-protocol source implementation, not production
qualification. The initial transition from a fence-unaware or HK3C3I-only
Runner, operator CI provenance/approval transport, actual host Compose and
rootless daemon observations, and live student acceptance remain outstanding.
The old startup reaper is never used as a deployment drain. Neither automatic
rollback after an uncertain replacement nor runtime/Judge0 image changes are
included. See `hosts/runner/README.md` for the exact refusal conditions.

## ZoeStorage and ZoeAI

The scheduled Web run consumes the protected storage-transition.json completed head under the deployment lock. Each release track retains the current and last distinct rollback digest. A pending storage reservation blocks eviction. Use the storage controller for recovery and see docs/zoestorage/retention.md for the enrollment, verification and exception policy.


### HK3C3K — Manual Learning operator front end (source only)

`learning_release_operator.py` adds the CI-bound local plan and exact
approval entry point for the existing HK3C3J owner. The common CI job/attempt
verification, installed module pins, sealed SSH transport and private plan
persistence are factored into `release_operator_common.py`, reused by Payment
and Learning. The existing Payment CLI and its product-specific checks remain
intact; old saved operator approvals cannot be reused after a code-pin change.
Do not upgrade the installed controller during an incomplete release.

Learning review requires the successful existing Runner-only CI workflow,
Linux disk acceptance, the exact tested push digest, an immutable registry
reference, and a clean local/remote main. The plan and recovery are bound to
its own Infra role and existing Learning scope; the host entry holds the
canonical deployment lock through the owning controller. The operator front
end does not create a second retention, workload or recovery mechanism.
The first fence-capable transition, actual CI API/log format, rootless daemon
and Compose staging rehearsal, and live student acceptance remain mandatory.
See the Runner README for the future operator interface. No runtime image,
Judge0, PostgreSQL, gateway, Build Runner or production mutation is authorized
by this source checkpoint.

## Integrated Storage release boundary

Receipt-backed Storage and five-lane AI retention on Web is distinct from generic
release admission. Without complete sealed live receipt evidence both families
remain deferred. A pending Storage transition blocks image eviction; a remote
Storage head also fences ordinary direct and native stage writers. Storage
mutating CLI actions remain disabled in the integrated source until the owning
Storage transition consumes the canonical slot reservation, reconciles companion
upgrades and passes external qualification. Planning and offline transition tests
remain available. Do not bypass the fence or enable reclamation.
