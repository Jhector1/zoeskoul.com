# V20E22B skip disposition

The 79 original independent Vitest entries are taken from the four baseline JSON reports, ordered by file and case within the inventory. All were opt-in. The isolated runs used synthetic identities. Provider tests used controlled responses unless listed as pending. Each row describes the individual gate, not the release as a whole. Logs are named by stem in the review archive.

74 exercised, five pending external Stripe test-mode evidence. Cases 71–73 execute through the Web parent, which fails on nonzero child exit. Do not add aggregate or nested reruns to the baseline. Additional V20E22B opt-in custody, signed entitlement and reviewed-spend tests passed separately in vault, subscription and spend.


## applications.postgres.test.ts

Source file `apps/payment/src/applications.postgres.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 1 | live-mode scoped checkout, provider recovery, signed retry and replay isolation | isolated22, merchant role | Yes | PG17 merchant and funded plan (merchant.log) | No, passed |

## funding.postgres.test.ts

Source file `apps/payment/src/funding.postgres.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 2 | review, publish, verify, settle once and read paid access with the Payments login | isolated22, merchant role | Yes | PG17 merchant and funded plan (merchant.log) | No, passed |

## payment.postgres.test.ts

Source file `apps/payment/src/payment.postgres.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 3 | database admissions reject stale, empty and misdirected product configuration | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 4 | nonce consumed once and unavailable service never falls back | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 5 | a stale signed generation cannot consume the nonce or execute | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 6 | callback bound to verified owner, browser session and single use | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 7 | tenant and deployment isolation | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 8 | twelve concurrent checkout calls create one link and two settlement workers emit one receipt | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 9 | same refund key replays, pending money counts and over-refund fails | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 10 | signed Commerce client retries interrupted delivery, enforces scope and acknowledges after durable acceptance | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 11 | ambiguous creation never resubmits | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 12 | duplicate signed Square delivery queues one durable record | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 13 | MonCash credentials stay encrypted and concurrent refresh is fenced | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 14 | concurrent Square refresh uses one PKCE token and validates seller, scopes and location | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 15 | Connect consent, scoped direct charge and refund recover after lost replies without resubmission | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 16 | a restarted worker verifies an interrupted MonCash checkout by order without repeating CreatePayment | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 17 | an abandoned Square refresh cannot reuse a single-use token and revocation is scoped | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |
| 18 | Zile inactive import, repeat, conflict, key rotation and preservation | payment_v18 disposable admission sandbox | Yes | PG17 admission, provider simulators, ledger (legacy2.log) | No, passed |

## nativeRetainedStorageInventory.postgres.acceptance.test.ts

Source file `packages/platform-server/src/billing/nativeRetainedStorageInventory.postgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 19 | observes exact retained bytes, archived projects and shared object keys on PostgreSQL | dedicated ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |

## platformBuilderCatalog.postgres.acceptance.test.ts

Source file `packages/platform-server/src/billing/platformBuilderCatalog.postgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 20 | preflight: only catalog migration may be pending | dedicated ledger database | Migration guard | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 21 | persistence: concurrent replay inserts one immutable draft revision | dedicated ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |

## platformBuilderPaidPeriod.test.ts

Source file `packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 22 | isolates product billing identities and checkouts without changing legacy subscriptions | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 23 | enforces recorded retained storage on new media reservations without rewriting usage or denying settlement | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 24 | activates immutable reviewed catalogs atomically with proposal and head CAS | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 25 | keeps legacy Learning subscriptions and simultaneous product reservations isolated | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 26 | changes future Free grants through a commercial revision while preserving issued monthly lots | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 27 | automatically funds a new account with no email or Stripe identity | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 28 | funds an email-unverified Free account once per UTC month, enforces 1 GiB, and excludes Free funding from paid reservations | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 29 | requires a reviewed orphan receipt and invalidates it on drift or new Stripe evidence | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 30 | uses the reviewed-history rule in Free presentation and funding | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 31 | transitions Free to paid only after verified payment, preserves usage and isolates funding | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 32 | retires a verified immediate cancellation, preserves provider holds and reuses the existing Free month before resubscription | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 33 | returns a verified former paid customer to Free without deleting retained usage or payment history | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 34 | binds media jobs to exactly one owner reservation, preserves lifecycle checks and rolls back failed claims | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 35 | publishes capability switches atomically without rewriting payment evidence | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 36 | preflight: isolated database has all migrations | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 37 | binding and fulfillment: immutable price mapping, concurrent credit replay and owner protection | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 38 | settles one differential upgrade atomically, exposes capability and revokes dependent storage on risk (cross revision: false) | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 39 | settles one differential upgrade atomically, exposes capability and revokes dependent storage on risk (cross revision: true) | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 40 | serializes paid downgrades with upgrades without modifying existing funding (cross revision: false) | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 41 | serializes paid downgrades with upgrades without modifying existing funding (cross revision: true) | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 42 | serializes concurrent owner growth with preview and database usage and rejects stale cleanup | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 43 | initializes verified absence, blocks unknown archived usage and fences restart inventory | isolated paid-period financial writes | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |

## platformCapabilityPolicy.local.test.ts

Source file `packages/platform-server/src/billing/platformCapabilityPolicy.local.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 44 | runs only against the verified local database | development capability operator action | Migration guard | fresh PG17 preflight only (nine.log) | No, passed |

## platformResourceLedger.postgres.acceptance.test.ts

Source file `packages/platform-server/src/billing/platformResourceLedger.postgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 45 | preflight: only resource migration may be pending | dedicated resource ledger database | Migration guard | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 46 | settles measured preview usage, rejects growth on outage and rolls back overages and stale samples | dedicated resource ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 47 | concurrency: reserves, settles, releases and replays without overspending | dedicated resource ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 48 | binds original media storage to durable job identity under concurrent admission | dedicated resource ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |
| 49 | caps local image risk budget with actual provider cost retained | dedicated resource ledger database | Yes | nonce-guarded fresh PG17 (nine.log) | No, passed |

## browserAuthority.postgres.test.ts

Source file `apps/web/src/lib/auth/browserAuthority.postgres.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 50 | browser-scoped SSO, account switching and global logout | isolated22, product login and Redis | Yes | Chrome, OIDC, private TLS and restricted PG17 (private.log) | No, passed |
| 51 | paid balance and bounded spend reservation under product identity | isolated22, product login and Redis | Yes | Chrome, OIDC, private TLS and restricted PG17 (private.log) | No, passed |
| 52 | real private TLS and production Payments Admin routes | isolated22, product login and Redis | Yes | Chrome, OIDC, private TLS and restricted PG17 (private.log) | No, passed |

## aiCreditSettlementPostgres.acceptance.test.ts

Source file `apps/web/src/lib/billing/aiCreditSettlementPostgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 53 | settles exact priced cost atomically; replay does not double-consume | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 54 | reserves subscription units first and settles across purchased units deterministically | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 55 | rejects unfunded reservation without creating financial movement | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 56 | keeps uncertain dispatch held and forbids unverified release | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 57 | records synthetic original-response receipt and recovers settlement with one immutable audit | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 58 | rejects over-ceiling synthetic priced receipt and leaves reservation held | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 59 | follows cumulative synthetic refund evidence, freezes wallet and does not double-reverse | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 60 | records refund shortfall against held units, then claws back on verified release | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |
| 61 | refuses cross-user settlement and preserves original owner's held units | verified development settlement opt-in | Yes | disposable real database settlement (legacy2.log) | No, passed |

## billingWebhookPostgres.acceptance.test.ts

Source file `apps/web/src/lib/billing/billingWebhookPostgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 62 | accepts a real HMAC-signed event, persists the current subscription, and grants both capabilities | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 63 | treats redelivery of the same signed event as a terminal duplicate, without re-granting | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 64 | keeps grants through scheduled cancellation and extends them on a verified renewal | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 65 | reads signed-webhook PostgreSQL lifecycle through Learning and ZoeBuild billing consumers | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 66 | revokes subscription grants after provider cancellation; a stale active event cannot restore them | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 67 | rejects invalid signatures and cross-mode webhooks before creating event ledger rows | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 68 | records transient provider failure then safely retries the same signed event | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |
| 69 | does not attach another Stripe customer to the synthetic user | verified development webhook opt-in | Yes | real HMAC and PG17 with provider simulation (legacy2.log) | No, passed |

## publishedOffer.postgres.test.ts

Source file `apps/web/src/lib/billing/publishedOffer.postgres.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 70 | reads a published offer, preserves terms, and refuses stale sales authority | isolated22 catalog publication | Yes | restricted Payments login and controlled prices (offers.log) | No, passed |

## billingCrossAppPostgres.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/billingCrossAppPostgres.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 71 | reads the persisted subscription owner, lifecycle and grants without leaking IDs | cross-product child only | Yes | child of HMAC webhook suite at lifecycle transitions (legacy2.log) | No, passed |
| 72 | denies absent or foreign provider state despite a recorded subscription | cross-product child only | Yes | child of HMAC webhook suite at lifecycle transitions (legacy2.log) | No, passed |
| 73 | rejects missing authentication and another user's account | cross-product child only | Yes | child of HMAC webhook suite at lifecycle transitions (legacy2.log) | No, passed |

## v1DowngradePlanChange.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1DowngradePlanChange.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 74 | schedules a paid downgrade without changing the current price or access | approved Stripe test subscription and downgrade | Yes | schedule route and command tests only | Yes, Stripe test mode |

## v1DowngradeStatus.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1DowngradeStatus.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 75 | verifies the existing Stripe schedule and next renewal | existing Stripe pilot schedule | Yes | schedule projection and verification tests only | Yes, Stripe test mode |

## v1FreeChatPresentation.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1FreeChatPresentation.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 76 | reads the previously settled synthetic Free account without allocating or dispatching | pre-settled historical Free account | Yes | fresh PG17 grant, five units settled, readback 49,995 (free.log) | No, passed |

## v1FreeToPaidCheckout.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1FreeToPaidCheckout.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 77 | opens one canonical Basic test Checkout for the settled Free fixture | approved Free pilot plus Stripe test client | Yes | checkout route and isolated reservation tests only | Yes, Stripe test mode |

## v1FreeToPaidCheckoutRecovery.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1FreeToPaidCheckoutRecovery.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 78 | replaces exactly the verified unpaid expired Basic session, preserving the customer and Free funding | specific expired, unpaid pilot checkout | Yes | reservation isolation and release tests only | Yes, Stripe test mode |

## v1UpgradePlanChange.acceptance.test.ts

Source file `apps/zoebuild/src/lib/billing/v1UpgradePlanChange.acceptance.test.ts`

| # | Test | Original prerequisite | Production feature | Local coverage | Blocking for this case |
|---:|---|---|---|---|---|
| 79 | quotes or explicitly dispatches one same-subscription upgrade | approved Stripe test quote and subscription | Yes | confirmation route and upgrade journal tests only | Yes, Stripe test mode |
