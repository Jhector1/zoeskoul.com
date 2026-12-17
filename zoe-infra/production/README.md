# Production reconciliation — PROD9B1

This directory records the observed production baseline, not a deployable manifest. Never feed `baseline.json` directly into Docker Compose. It has no secret values, health commands, full environment values, or provisioning semantics. It is intentionally scoped to the 11 captured services, not every service on either VM.

Two source corrections are byte-for-byte identical to the live inventory: Web authentication handoff env-file/private network, and Runner gateway Admin monitor route. The enabled route already exists in the repo; do not replace the deliberately disabled route file or rely on its misleading live filename. Select `routes/zoebuild-enabled.caddy` explicitly in future provisioning after verifying the full gateway configuration.

`verified-enabled-flags.json` records explicit enabled values only, not a complete environment. Do not enable R2, AI, publishing, or any review flag from this file. `other-redacted` is not a known value. The old scheduler and Learning Runner images must remain pinned independently. RepoDigests are observed references, not evidence they are pullable from a fresh host. Verify registry availability separately.

Run `python3 zoe-infra/production/verify-baseline.py --inventory /path/to/report.zip` for metadata parity. Changes can be legitimate and require review; the check is not a security audit or runtime acceptance. It never contacts a server. It does not compare private secret values, network reachability between hosts, or uncollected runtime configuration. The original inventory includes only the selected files/services; backup data and full deployment specifications are not captured.

Next gates: exact sanitized Compose specifications for the separate Web/Build/handoff/DB/edge and Runner projects; explicit immutable image references and enabled-route selection; encrypted secret recovery with off-host keys; storage and backup restore; provisioning and fresh-VM rehearsal. Existing legacy deploy scripts are not yet reconciled. Do not run them as a migration method. Never copy live plaintext configuration into Git. No deployment or Git push is authorized by this patch.
