# Combined Zoe platform release

**Disposition — withheld from production.** This archive is for controller review.
The offline manifest cannot authorize a deployment. Never substitute the manifest
digest for an operator-approved live plan. Keep the existing production release,
its immutable rollback references and historical journals intact.

## Inventory and packaging

From clean main, run `python3 -B zoe-infra/production/package-platform.py /path/to/new-directory`.
The exporter reads committed blobs, checks the image revisions are ancestors of
main, runs the offline planner from the exported files, and records the tooling
commit separately from application revisions. It includes no production
credentials or qualification receipts. Use `shasum -a 256 -c SHA256SUMS` both
outside and inside the extracted archive. Inspect the source inventory with

```sh
bash zoe-infra/hosts/zoebuild/deploy.sh platform plan --offline
```

## Housekeeper installation by the operator

Verify the outer archive against the separately delivered hash first. From
the verified extracted root or a clean main checkout, run the transport check
locally. Only the operator should run the remaining SSH commands. Each host
uses its own interactive sudo session. Installation returns the timer to
audit mode and leaves application containers and journals alone.

```sh
bash zoe-infra/production/housekeeper-hosts.sh check
bash zoe-infra/production/housekeeper-hosts.sh install both
bash zoe-infra/production/housekeeper-hosts.sh status both
bash zoe-infra/production/housekeeper-hosts.sh enrollment-plan both
bash zoe-infra/production/housekeeper-hosts.sh plan both
```

Resolve missing ownership evidence with the product owner using HOUSEKEEPER.md.
Only after reviewing the current pairs on each host, use its own fresh
HOUSEKEEPER_PLAN_SHA. These approvals do not grant application deployment.

```sh
ssh -tt web sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py enable --plan-sha "${WEB_HK_SHA:?}"
ssh -tt infra sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py enable --plan-sha "${INFRA_HK_SHA:?}"
```

The combined admission records exact target and predecessor image IDs for
each existing logical service in the approved Web journal. Before pulling
into an occupied slot it verifies the remote digests, the Storage reservation,
all consumers and the current Housekeeper review. Only one superseded,
unreferenced rollback per family can be displaced. A lost response is
reconciled against that same review. Independent tracks sharing a repository
keep their own pairs. A third unassigned image, external pin, concurrent
stage, missing pair or drift requires reconciliation. The new AI, Storage
and Hosting families use first-install admission with no eviction.

## Preconditions for a live review

* Web must run the matching Housekeeper in enforce mode with all affected
  tracks enrolled. A third local image or an ambiguous dependency blocks
  admission. This transaction requests no automatic eviction. Resolve
  blockers using the native retention controller with an independent review
  of all running and stopped dependents, ongoing operations and exact GHCR
  rollback digests. Never prune Docker or customer previews.
* The existing authenticated Infra peer must have a release-specific
  preparation, immutable hosted-stage binding, approved routine scope and
  verified retained renewal. The Build Runner peer checks the separate
  Learning Runner digest and read-only admission mount. A legacy Learning
  Runner cannot be treated as idle or upgraded with the routine controller.
  Its first enrollment and any applicable Learning Admin replacement still
  require separate qualification. Existing published workloads stay selected.
* The Web input directory is `/etc/zoe-platform/<manifest.revision>`, owned by
  root with mode 0700. Use private regular files. The source manifest lists
  the protected inputs and runtime review names. The scope contains the
  authenticated peer run_id, retained renewal probe arguments and stripe_ip.
  The native Storage proposal binds current and candidate Compose groups,
  Mail workspace and Storage client credentials by path. Stage the canonical
  compatibility receipt, the exact original and reviewed maintenance Caddyfiles
  and restricted migration and Payment operator URLs separately.
* The six isolated qualification reports must be reviewed against the exact
  release, images and protected input hashes. The binding is the canonical
  JSON digest of the protected filename to content SHA256 mapping excluding
  qualification.json. That file binds the release digest and the SHA256 of
  every lane report. A fixture, CI build, missing report or generic success flag
  does not establish runtime acceptance. Keep provider options disabled unless
  reviewed credentials, model pricing and authorization all cover the capability.
* The journal under `/var/lib/zoebuild-deploy/platform-<manifest.revision>`
  is single-use. Review the live plan and its plan_sha256 separately.
  Use only the approved digest. No operator approval is bundled here.

## Operator interface after qualification

The commands below document the interface. The current release lacks a live
plan and must not be activated. Run from the verified extracted root on Web.

```sh
sudo bash zoe-infra/hosts/zoebuild/deploy.sh platform plan
sudo bash zoe-infra/hosts/zoebuild/deploy.sh platform activate --approve-plan "${PLAN_SHA256:?}"
sudo bash zoe-infra/hosts/zoebuild/deploy.sh platform status
sudo bash zoe-infra/hosts/zoebuild/deploy.sh platform resume --approve-plan "${PLAN_SHA256:?}"
sudo bash zoe-infra/hosts/zoebuild/deploy.sh platform recover --approve-plan "${PLAN_SHA256:?}"
```

Admission precedes maintenance. Both ingress and schedulers stay closed through
writer drain, the 203 to 224 migration, role grants, adoption and authority
checks. The Storage drain generates a fresh challenge. Its review must match
the challenge, plan and reconciled inventory with zero unresolved operations.
The signer needs an exact companion request and reviewed drain against the
resulting Storage seal. The Hosting open request and peer attestations must
match the new instance set and closed generation. These live reviews cannot be
precomputed from Git. Without them the controller stops and retains the fence.

Status reports durable progress. Resume continues the approved order. Recover
re-enters the pending phase and checks the result of a dispatched operation.
Neither action resets a journal, authorizes an uncertain dispatch, reverses
committed SQL, clears admission tickets or reopens traffic unconditionally.
Unknown outcomes require independent reconciliation. The release has no
general automatic rollback. Independent releases must continue to use the
appropriate Storage-aware native adapter and the shared lock. Legacy release
paths that assume local Storage remain fenced.

## Qualification from a source checkout

Use `bash scripts/acceptance/platform-postgres.sh` with the intended disposable
PostgreSQL toolchain on PATH. It uses a fresh loopback data directory and
synthetic credentials. The Docker rehearsal uses two disposable Linux/amd64 guests with Docker's
containerd image store, local SSH configurations named ssh-web and ssh-infra,
host aliases and hostnames zlab-web and zlab-infra, and UID 1000 for the lab
operator. Use only disposable guests with empty Docker stores. The Runner
probes require separate empty rootless daemons and dedicated workspaces
under /var/lib/learnlab and /var/lib/buildlab. Build requires the retained
runtime pin on its executor. Do not mount a system Docker socket.

```sh
cache=.cache/zoe-platform-oci
lab=.cache/zoe-platform-lab
python3 -B scripts/acceptance/platform-oci.py "$cache"
python3 -B scripts/acceptance/platform-oci.py "$cache" --offline --export "$lab/infra.tar" \
  --service runner --service hosted-runtime --service learning-admin
python3 -B scripts/acceptance/platform-oci.py "$cache" --offline --export "$lab/web.tar" \
  --service accounts --service payment --service web --service zoebuild --service zoehosting \
  --service zoeai --service zoestorage --service zoemail --service ingress-signer
(cd "$lab" && shasum -a 256 web.tar infra.tar)
```

Transfer only the corresponding archive over authenticated SSH or attach it
as read-only media. Verify the SHA-256 inside each guest against the
independent host output before running `sudo docker image load -i /mnt/web.tar`
on lab Web or `sudo docker image load -i /mnt/infra.tar` on lab Infra.
The following commands verify original references, architecture and revision
labels and then exercise the configured subsets. Use `--verify-only` to
stop after inspection. The harness creates temporary, internal networks
with synthetic keys and no provider access. Neither harness issues a
qualification receipt.

```sh
python3 -B scripts/acceptance/platform-docker.py --lab-dir "$lab" --role infra
python3 -B scripts/acceptance/platform-docker.py --lab-dir "$lab" --role web
```

## AI capability scope

The candidate requires all ten protocol capabilities. The Build application
and generation worker request images, videos and web search over the private
AI peer. Only the gateway and media worker receive the existing Gemini file
through its canonical read-only mount. The local rollback Compose remains
unchanged. Each AI lane reads the root-controlled billing publication.

The provider report must bind the protected runtime digest and the ordered
routes returned by the image's resolver. Each route records capability,
provider, model, operation and pricing version, including null fields where
the product uses a separate funding policy. The controller compares each
worker's assigned routes with the gateway. Before admitting traffic it verifies
image and video pricing with the product's own price check. Existing ownership,
grants, credit reservations, budget ceilings, usage reconciliation and
provider-side authorization continue to apply. No test spends live credits.
