# Zoe Accounts — V16b.2a shared authentication UI

Standalone Next.js workspace, port 3005, eventual production host `accounts.zoeskoul.com`.

The original Web authentication card, provider icons, contextual invitation/error states, translations, and canonical UI styles now serve both entry points through `@zoeskoul/auth-client/authenticate-ui`. The surrounding learning/marketing site chrome stays with Web. The original translated `auth` namespace lives in `@zoeskoul/auth-client/authenticate-messages` (including invitation and consent strings); the Web locale loader imports it explicitly. The original Spanish catalog is partial and retains the established English fallback. The current Web router supports English, French and Haitian Creole; legacy Web fallback and legal/support destinations use those locales while preserving explicitly validated cross-product return URLs.

## Local and compatibility behavior

Web remains the single OAuth/session authority. Clicking Google or Keycloak on Accounts submits a top-level form POST to Web's exact `/api/auth/accounts-entry` route; Web independently checks the exact Accounts origin, validates the destination, and invokes its existing Auth.js sign-in. No general API CORS grant, JWT/cookie copying, second identity database, or OAuth callback endpoint on Accounts. Existing Web entry remains functional with the same shared card. OAuth errors may still land on Web in compatibility mode. Accounts does not inspect the Web session until the user chooses a provider.

Local development and test enable the bridge by default. Production and preview require explicit `ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=true` on both applications. Do not enable production until review. Optional server-only `ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN` and `ZOESKOUL_ACCOUNTS_ORIGIN` must match on both apps; preview requires explicit HTTPS origins. Accounts uses `strict-origin` referrer policy so a form POST can carry its Origin without revealing callback queries. Missing/null/foreign Origin is rejected.

Start Web using its normal local workflow and Accounts using `pnpm --filter @zoeskoul/accounts dev`; open `http://localhost:3005/en/authenticate`. For a localized ZoeBuild flow use an existing valid handoff callback. Do not use production OAuth or DB credentials from local development. Verify the actual browser flow with a non-production test identity and provider before changing any routing.

## Remaining cutover work

The Accounts app is not yet the OAuth authority. Move canonical Auth.js composition, signup/welcome and campaign grant hook into shared server modules; implement single-use audience- and browser-bound session transfer, revocation and replay protection, preserving Web JWT and ZoeBuild Redis semantics and admin/student/teacher API access. Validate global logout, provider callbacks, migration safety, existing/new accounts and rollback before provider/ingress activation. No wildcard cookies, parallel identity implementations or production activation in this patch.
