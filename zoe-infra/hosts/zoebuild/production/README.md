# ZoeBuild V1 production infrastructure

Canonical checked-in installation recipes for the independent hosting executor,
application PostgreSQL 18 cluster and the authenticated inter-server transport.
The application, Runner, publishing runtime and hosting controller retain their
existing source and deployment boundaries. This directory does not deploy the
Web application or change Caddy, DNS, billing, or public activation gates.

## Source and secret boundaries

- Git tracks the installers, reviewed controller manifest, image digests and
  packaging code. `publish-control/`, `publish-pilot/` and the existing Runner
  relay are the canonical implementation. The generated controller archive is
  disposable, not a second source tree. Review and update the manifest whenever
  the canonical controller changes; a mismatch stops packaging.
- The recipes take explicit hostnames, IPv4 addresses and database system IDs.
  Never obtain an ID by guessing or reuse a different cluster's ID. The current
  release uses `deploy` with `/home/deploy`, Linux AMD64, systemd, Docker 28+
  and existing protected SSH host keys. The operator runs the transport
  orchestrator from macOS. Both hosts already have the platform services/Runner
  as appropriate. These recipes are not a generic OS bootstrap.
- Database credentials and TLS/SSH private keys are generated on the servers,
  stored in root-protected files and never checked into Git. Preserve them in
  protected, encrypted off-host backups. The transport moves only encrypted
  administrator configuration and public key material via the operator Mac.
- Fixed internal addresses are `10.203.0.0/28` (Web-side dedicated bridge,
  gateway `10.203.0.2`) and port `55434`. The installer refuses an overlapping
  route and different existing configuration. Do not change the address alone:
  it is also a certificate SAN and part of the Compose integration contract.
- Keep the reviewed image digests immutable. Changing the PostgreSQL image or
  the hosting image is a new review, not an unpinned upgrade.

## Current production (already installed)

Web hostname `zile-digital` at `45.137.194.202`; platform system ID
`7710090622432636966`. Infrastructure hostname `zoe-infra2` at `85.239.233.177`;
application system ID `7718251484649685040`. Customer domain `zoebuild.site`
(ownership, DNS and TLS not yet confirmed).

The hosting controller and application database are already installed. Do not
run fresh installation against these resources. Complete or reconcile the
in-progress private transport installer before starting another attempt.

## Fresh installation on replacement infrastructure

1. Provision and secure the OS, platform services and Runner using the existing
   repository host recipes. Check backups, host keys, identities, resource
   capacity, and private subnet availability. For migration of existing data,
   restore the appropriate platform/application databases, secrets and persistent
   application state from verified backups instead of initializing new ones.
   A restore/migration procedure for hosted production data is **not** provided
   by these new-cluster installers.
2. From a reviewed repository checkout, generate the hosting bundle:

   ```sh
   python3 zoe-infra/hosts/zoebuild/production/package-hosting.py \
     --output /tmp/zoebuild-hosting-reviewed.tar.gz
   ```

   Record the printed SHA-256, transfer the archive over verified SSH, verify
   it on the destination and extract into a private staging directory. Run the
   following inside that directory on the infrastructure host, substituting
   your actual hostname and application domain:

   ```sh
   bash install-hosting.sh --self-test 3 --no-pull INFRA_HOST CUSTOMER_DOMAIN
   sudo bash install-hosting.sh --prepare 3 --pull-reviewed-image INFRA_HOST CUSTOMER_DOMAIN
   ```

   This is an explicit initial hosting install, not a rolling upgrade. It
   refuses a nonempty hosting executor and does not replace differing existing
   controller configuration. It installs the loopback-only gateway.
3. For a genuinely new, empty application cluster, copy `install-app-postgres.sh`
   from the same reviewed checkout, verify its checksum and run on infrastructure:

   ```sh
   sudo bash install-app-postgres.sh --install-new-cluster INFRA_HOST PLATFORM_SYSTEM_ID
   ```

   Record the emitted `APP_POSTGRES_SYSTEM_ID`. It must differ from the
   platform ID. The installer will refuse existing storage and partial installs.
4. Permit TCP/22 from the Web host's actual source IPv4 address to the
   infrastructure host in the existing host/provider firewall. Do not open
   PostgreSQL or broaden SSH to all sources. For an active UFW policy, after
   reviewing the existing rules, an explicit source-specific exception is:

   ```sh
   sudo ufw insert 1 allow in proto tcp from WEB_IP/32 to INFRA_IP port 22 comment 'ZoeBuild private SSH transport'
   ```

   Do not enable UFW merely for this recipe or disable an existing firewall.
   If the TCP preflight still fails, check outbound routing, host/provider
   filtering and any source-address translation. The installer cannot modify
   the provider firewall. Run on the operator Mac, substituting the actual IPs,
   hostnames and IDs:

   ```sh
   bash zoe-infra/hosts/zoebuild/production/configure-private-transport.sh \
     --configure WEB_IP WEB_HOST INFRA_IP INFRA_HOST PLATFORM_SYSTEM_ID APP_SYSTEM_ID
   ```

   If encrypted handoff already succeeded and the Web final probe failed, reuse
   the original emitted `WEB_STAGING` and `INFRA_STAGING` paths while those
   directories and the transfer key remain intact:

   ```sh
   bash zoe-infra/hosts/zoebuild/production/configure-private-transport.sh \
     --resume WEB_STAGING INFRA_STAGING WEB_IP WEB_HOST INFRA_IP INFRA_HOST PLATFORM_SYSTEM_ID APP_SYSTEM_ID
   ```

   Resume only re-executes the Web finishing stage and cleans those staging
   directories after success; it does not regenerate identities or reauthorize SSH.
   Confirm authenticated TLS identity, denial from an unrelated Docker bridge,
   preservation of existing containers, and the final PASS marker. The root-only
   Web application environment is staged at
   `/opt/zoeskoul/secrets/zoebuild-appdb/application.env`.
5. Integrate the existing Web Compose deployment with the private bridge and
   staged environment; configure restricted publishing SSH authority, the
   existing Caddy ingress, DNS/TLS, independently verified backups, commercial
   approvals, and actual full-stack publish/update/unpublish acceptance before
   opening public activation. These are separate release requirements, not
   silently enabled by the installers.

## Local verification

```sh
python3 zoe-infra/hosts/zoebuild/production/package-hosting.py
for f in zoe-infra/hosts/zoebuild/production/*.sh; do bash -n "$f"; done
```

Package verification is offline. Installation changes production infrastructure
and must be explicitly authorized. Do not blindly retry partially completed
installs or remove existing resources to satisfy a preflight.


### Current source versus retained renewal archive

The canonical source manifest pins the current candidate controller, including
the branding-aware gateway. The earlier Python 3.10 loopback reuse-port
correction is preserved as immutable historical recovery evidence. `deploy.sh hosting-bundle --output /absolute/path/current.tar.gz`
packages this current closure. It does not install it or rebind a live service.
Do not substitute its digest into an already approved retained renewal policy.

If the exact historical enrolled archive is unavailable, reconstruct it only
from the independently reviewed original gateway source and the original
**whole archive** digest from the existing renewal handoff policy:

```sh
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-bundle \
  --retained-gateway-source /absolute/path/reviewed/production_gateway.py \
  --expected-bundle-sha256 "$REVIEWED_ENROLLED_BUNDLE_SHA256" \
  --output /absolute/path/retained.tar.gz
```

This offline path restores the exact historical recovered manifest and verifies
every historical controller pin before reversing the reviewed gateway-only delta; it rejects a reconstructed archive unless its digest equals the
already authorized historical digest. If that check fails, recover the original
archive from reviewed release evidence instead. The existing
`ZOEBUILD_RETAINED_HOSTING_BUNDLE` verification and retained controller, worker,
SSH and route-grant authorization contracts are unchanged. Never use the
historical bundle as a new listener installation or a runtime fallback.
