# Private Postal acceptance

**Status** · Offline Compose validation only. No running Docker engine was available. Keep this separate from real accounts, domains, mail and production infrastructure.

## Provenance and isolation

The definitions follow [Postal installation](https://docs.postalserver.io/getting-started/installation/), [configuration](https://docs.postalserver.io/getting-started/configuration/) and [health](https://docs.postalserver.io/features/health-metrics/). Compared the v3 template from postalserver/install revision 451926cc78a1056e9f16dad6ec5c62d4f76d2445 with Postal 3.5.0, including [signature headers](https://github.com/postalserver/postal/blob/3.5.0/lib/postal/http.rb) and [signer](https://github.com/postalserver/postal/blob/3.5.0/lib/postal/signer.rb). The upstream template is adapted to a dedicated internal bridge. The committed index digests were computed from registry responses for GHCR Postal 3.5.0, MariaDB 11.4 and Mailpit v1.27.8. Digest selection is not publisher attestation. Verify target architecture, publishers, licenses and vulnerability status before use.

Use a disposable Linux amd64 Docker host with no production credentials, existing projects or public listener. Require host egress denial including external SMTP, HTTP and DNS. Never add an external network. Only localhost ports 15550–15553 are published. MariaDB has a private volume and separate service user. The SMTP listener stays internal. Both control mail and the delivery relay point only at Mailpit. Verify these invariants in resolved configuration and actual network rules before admitting messages.

```sh
postal=packages/platform-server/scripts/zoemail/postal-local.sh
export ZOEMAIL_LAB="$(bash "$postal" prepare)"
bash "$postal" check
bash "$postal" init
bash "$postal" user
bash "$postal" start
bash "$postal" status
```

Use ZOEMAIL_COMPOSE for a verified standalone client, ZOEMAIL_DOCKER_SOCKET for a local Unix socket. The script clears inherited Docker routing. Keep the private configuration and key directory intact for the life of that project. Protect it against tmp cleanup. The parent directory is private to the operator. The selected child mounts are readable by the service UID. Use an isolated interactive console for the initial user, suppress shell tracing, avoid credentials in arguments and never retain generated login output. Check service status, worker and SMTP /health, Mailpit, database initialization, and a second startup against the same volume. Stop with `bash "$postal" stop`. Reset by preparing a new namespace. No implicit volume deletion.

## Controlled submission

1. Use one instance per test tenant. Create distinct transactional and marketing servers and restricted API keys, both restricted to the test domain. Use only approved synthetic recipients and private test DNS. Complete ownership and signing checks through supported configuration. Stop if verification would require public DNS. Do not fake a production verification. Verify no outbound relay path exists besides the sink.
2. Configure ZoeMail's private ZOEMAIL_POSTAL object keyed by tenant ID then transactional or marketing. Each entry has url http://127.0.0.1:15550, a separate key and verified sender. Keep secrets out of clients, screenshots and command lines. Use the two canonical worker lanes. Confirm missing key, reused key, unverified sender, wrong project, blocked recipient, exhausted grant and revoked approval prevent submission. Confirm accepted requests have one message ID, correct recipient and local tag. Confirm no scheduled Listmonk send.
3. Use the ephemeral public.pem as ZOEMAIL_POSTAL_PUBLIC_KEY on the tenant-bound ingress. The isolated network intentionally cannot call host services. For the live callback gate place the development ingress inside that same isolated boundary with a narrow approved private destination and access to the same restricted test data. Do not expose the mail host or permit generic host forwarding. Alternatively use an operator-reviewed private relay preserving original bytes and headers. Verify the real signed bytes before enabling automated reconciliation. The direct path requires X-Postal-Signature-256, event UUID and a one-hour freshness window for Postal retries. A configured public key disables legacy trusted HMAC ingress. With no native key, only the existing separate trusted ingress can sign tenant, millisecond timestamp and body using ZOEMAIL_HOOK_SECRET. Do not accept both simultaneously. The receiver rejects mismatched delivery, recipient or tenant. Replays must create one receipt.
4. Record the message in the isolated sink. Inject temporary refusal, delayed and permanent failure, a bounce and a lost transport result. A pre-acceptance refusal can enter bounded retry. Unknown acceptance must remain uncertain until matching evidence, with no blind resend. Check campaign analytics, suppression and late withdrawals at final admission. Ensure no nondelivery loop. Restart the database and services and verify durable records. Retain only redacted counts, timestamps, digests and operation IDs.
5. Measure warm and cold worker memory, queue age, connections, disk growth, latency and failure under bounded load. Verify fault isolation and SMTP egress denial independently. The controlled Node HTTP sink in protocol.test.ts verifies the ZoeMail adapter, not these Postal server behaviors.
