# Public customer ingress

The canonical gateway supports `ZOEBUILD_PUBLIC_INGRESS=true` in its private
`.env` on the provisioned hosting host. This selects `compose.public.yml` in
both deploy and smoke scripts. It does not grant application publication.
The checked-in route uses the existing loopback gateway through its protected
Unix socket, and the existing Cloudflare Origin CA certificate. No new TCP
listener, Docker network or customer service is introduced.

The operator must preserve the existing protected certificate/key and CA at
`/opt/zoeskoul/secrets/zoebuild-public-origin-tls`, the systemd socket at
`/var/lib/zoebuild-hosting-ingress/gateway.sock`, and Cloudflare wildcard DNS
and Full (strict) configuration. Customer traffic must not be served from an
edge cache after publication authority expires; do not configure a cache rule
that overrides the gateway's `Cache-Control: no-store`.

Native preview is a separate explicit admission. Set
`ZOEBUILD_NATIVE_PREVIEW_INGRESS=true` only after `zoebuild.site` is an exact
published PRIVATE PSL rule, supported production browsers have adopted it, the
Web signer is bound only to `10.203.1.1:33005`, and the distinct private-edge
credential is installed on both hosts. The gateway reserves only canonical
`p-<base32-project>-<checksum>.zoebuild.site` hosts and carries them over the
existing WireGuard link. All other hosts continue to the committed-application
gateway. Disabling native preview never removes published customer ingress.

## Transition from the accepted live override

The current production gateway was cut over using an operator-generated
Compose override under `/opt/zoeskoul/secrets/zoebuild-public-ingress`. Do not
remove that configuration or run an unqualified base Compose `up`. Before the
first canonical redeployment, reconcile the actual live Caddyfile and Runner
route with the tracked source, retain the live rollback files and set
`ZOEBUILD_PUBLIC_INGRESS=true` in the protected `.env`. Run `deploy.sh --check`
first, then use the normal gateway deployment only during the approved
maintenance window. A base-only deployment is refused when the existing Caddy
container has the protected socket mount. Smoke validates both the local origin
certificate and the public TLS/404 path. Other gateway deployments can leave the
flag false. No automatic migration of the live override is performed.
