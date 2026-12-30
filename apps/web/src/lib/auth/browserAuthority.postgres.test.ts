import { expect, test, vi } from "vitest";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { encode, getToken } from "next-auth/jwt";
import {
  issueAccountsSessionAuthority,
  readActiveAccountsIdentity,
} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import { endBrowserLogin } from "@zoeskoul/platform-server/auth/browserAuthority";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {
  ACCOUNTS_START_PATH,
  exchangeHash,
  exchangeOpaque,
  flowUrl,
} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import { beginLogout, logoutBinding } from "@zoeskoul/platform-server/auth/globalLogout";
import { withAuthority } from "@zoeskoul/platform-server/payment/admission";
import {
  renewBuildHandoffSession,
  issueBuildHandoff,
  exchangeBuildHandoff,
  readBuildHandoffSession,
} from "./buildHandoffStore";

import { isolatedOidc } from "./isolatedOidc.fixture";
test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22")(
  "browser-scoped SSO, account switching and global logout",
  async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect([url.host, url.username, url.pathname, url.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_app",
      "/zoeskoul",
      "",
    ]);
    expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL).toBe("redis://127.0.0.1:16522/0");
    const { chromium } = await import("@playwright/test");
    const { GET: start } = await import("../../../../accounts/src/app/api/auth/central/start/route");
    const config = { website: "https://zoeskoul.com", accounts: "https://accounts.zoeskoul.com" };
    const { tenantId, other } = JSON.parse(process.env.V22_FIXTURE!);
    const secret = randomBytes(40).toString("hex"),
      salt = "__Secure-authjs.session-token";
    vi.stubEnv("NODE_ENV", "production");
    for (const [name, value] of Object.entries({
      AUTH_URL: config.accounts,
      AUTH_SECRET: secret,
      ZOESKOUL_ACCOUNTS_ENTRY_ENABLED: "true",
      ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY: "reauthenticate",
    }))
      vi.stubEnv(name, value);
    expect(await withAuthority("platform", "product", async (owner) => owner)).toBe("delegate");
    const store = await getAccountsExchangeStore(config);
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--host-resolver-rules=MAP * ~NOTFOUND", "--disable-background-networking"],
    });
    const oidc = await isolatedOidc(secret, async (req, user) => {
      const prior = await readActiveAccountsIdentity(
        await getToken({ req, secret, secureCookie: true }),
        "accounts",
      );
      if (prior) expect(await endBrowserLogin(prior.userId, prior.authority)).toBe(true);
      return issueAccountsSessionAuthority(user);
    });
    try {
      async function windowFixture() {
        const context = await browser.newContext({ serviceWorkers: "block" });
        const page = await context.newPage();
        let cookie = "";
        await context.route("**/*", async (route) => {
          const request = route.request();
          if (!["accounts.invalid", "web.invalid", "builder.invalid"].includes(new URL(request.url()).host))
            return route.abort();
          cookie = (await request.allHeaders()).cookie ?? "";
          await route.fulfill({
            status: 200,
            contentType: "text/html",
            body: "<main>Isolated authentication fixture</main>",
          });
        });
        await context.route("**/*", oidc.handle);
        const tab = await context.newPage();
        async function visit(host: string) {
          await (host === "builder" ? tab : page).goto("https://" + host + ".invalid/");
          expect(await page.evaluate(() => document.cookie)).toBe("");
          return cookie;
        }
        async function claims(host: "accounts" | "web") {
          return readActiveAccountsIdentity(
            await getToken({
              req: { headers: new Headers({ cookie: await visit(host) }) },
              secret,
              secureCookie: true,
            }),
            host === "web" ? "website" : "accounts",
          );
        }
        async function login(userId: string, provider: "google" | "keycloak" = "google") {
          await oidc.login(page, provider, userId);
          const authenticated = await claims("accounts");
          expect(authenticated).toMatchObject({ userId, provider });
          const authority = authenticated!.authority;
          const jwt = (audience: string) =>
            encode({
              secret,
              salt,
              token: {
                uid: userId,
                provider,
                accounts_audience: audience,
                accounts_authority: authority,
              },
            });
          const set = async (host: string, name: string, value: string) =>
            context.addCookies([
              {
                url: "https://" + host + ".invalid/",
                name,
                value,
                secure: true,
                httpOnly: true,
                sameSite: "Lax",
              },
            ]);

          expect(await claims("web")).toBeNull();
          const flow = await store.begin({
            provider,
            locale: "en",
            callbackUrl: config.website + "/en/profile",
          });
          const response = await start(
            new NextRequest(flowUrl(config, ACCOUNTS_START_PATH, flow.flowId), {
              headers: { host: "accounts.zoeskoul.com", cookie: await visit("accounts") },
            }),
          );
          const ticket = new URL(response.headers.get("location")!).searchParams.get("ticket")!;
          const grant = await store.redeem(flow.flowId, ticket, flow.browserState);
          expect(grant?.userId).toBe(userId);
          expect(await store.redeem(flow.flowId, ticket, flow.browserState)).toBeNull();
          await set("web", salt, await jwt("website"));
          const identity = (await claims("web"))!;
          const state = exchangeHash(exchangeOpaque()),
            session = exchangeOpaque();
          const handoff = await issueBuildHandoff({
            userId: identity.userId,
            state,
            expectedGenerationEpoch: identity.authority.epoch,
            proof: identity.authority,
            logoutBinding: logoutBinding(identity),
          });
          expect(
            await exchangeBuildHandoff({ ticket: handoff, state, sessionHash: exchangeHash(session) }),
          ).toBe(true);
          await set("builder", "__Host-zoebuild-session", session);
          return session;
        }
        async function builder() {
          const raw = await visit("builder");
          expect(raw).not.toContain(salt);
          return (await readBuildHandoffSession(exchangeHash(raw.split("=")[1] ?? ""))).user?.id;
        }
        async function reconcile() {
          // Simulate independent, still valid product leases after a partial cookie restore.
          const previous = exchangeOpaque();
          const proof = (await issueAccountsSessionAuthority(other))!;
          const oldState = exchangeHash(exchangeOpaque());
          const oldTicket = await issueBuildHandoff({
            userId: other, state: oldState, proof, expectedGenerationEpoch: proof.epoch,
            logoutBinding: logoutBinding({ userId: other, provider: "keycloak", authority: proof }),
          });
          expect(await exchangeBuildHandoff({
            ticket: oldTicket, state: oldState, sessionHash: exchangeHash(previous),
          })).toBe(true);
          await context.addCookies([{
            url: "https://builder.invalid/", name: "__Host-zoebuild-session", value: previous,
            secure: true, httpOnly: true, sameSite: "Lax",
          }]);
          expect(await builder()).toBe(other);
          const handoff = createRequire(import.meta.url)("/private/tmp/zoe22c/lab/handoff.cjs");
          const operations = new Map([
            ["exchange", (await import("../../app/api/auth/build-handoff/exchange/route")).POST],
            ["session", (await import("../../app/api/auth/build-handoff/session/route")).POST],
            ["revoke", (await import("../../app/api/auth/build-handoff/revoke/route")).POST],
          ]);
          const host = "https://build.zoeskoul.com";
          const headers = () => ({ host: "build.zoeskoul.com", "x-forwarded-proto": "https", cookie });
          const begin = await handoff.start(new NextRequest(host + "/api/auth/handoff/start", { headers: headers() }));
          const login = new URL(begin.headers.get("location"));
          expect(login.origin).toBe(config.website);
          const callback = new URL(login.searchParams.get("callbackUrl")!);
          expect(callback.origin + callback.pathname).toBe(config.website + "/api/auth/build-handoff/issue");
          const state = callback.searchParams.get("state")!;
          const verifier = begin.cookies.get("__Host-zoebuild-handoff");
          expect(exchangeHash(verifier.value)).toBe(state);
          await context.addCookies([{
            url: "https://builder.invalid/", name: verifier.name, value: verifier.value,
            secure: verifier.secure, httpOnly: verifier.httpOnly, sameSite: "Lax",
          }]);
          const identity = (await claims("web"))!;
          expect(identity.userId).toBe(tenantId);
          const ticket = await issueBuildHandoff({
            userId: identity.userId, proof: identity.authority, state,
            expectedGenerationEpoch: identity.authority.epoch, logoutBinding: logoutBinding(identity),
          });
          await visit("builder");
          const request = new NextRequest(host + "/api/auth/handoff/callback?" +
            new URLSearchParams({ ticket, state, returnTo: "/en/projects" }), { headers: headers() });
          vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
            expect(url.origin).toBe(config.website);
            const op = url.pathname.split("/").at(-1)!;
            expect(url.pathname).toBe("/api/auth/build-handoff/" + op);
            return operations.get(op)!(new Request(url, init));
          });
          try {
            const result = await handoff.finish(request);
            expect(result.headers.get("location")).toBe(host + "/en/projects");
            const next = result.cookies.get("__Host-zoebuild-session");
            expect(next).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
            await context.clearCookies({ name: verifier.name });
            await context.addCookies([{
              url: "https://builder.invalid/", name: next.name, value: next.value,
              secure: next.secure, httpOnly: next.httpOnly, sameSite: "Lax",
            }]);
            expect(await builder()).toBe(identity.userId);
            expect((await renewBuildHandoffSession(exchangeHash(previous))).authenticated).toBe(false);
            expect(await exchangeBuildHandoff({
              ticket, state, sessionHash: exchangeHash(exchangeOpaque()),
            })).toBe(false);
            expect(await endBrowserLogin(other, proof)).toBe(true);
            return next.value as string;
          } finally {
            vi.unstubAllGlobals();
          }
        }
        async function legacy() {
          const value = await encode({
            secret,
            salt,
            token: { uid: other, provider: "google", accounts_audience: "website" },
          });
          await context.addCookies([
            { url: "https://web.invalid/", name: salt, value, secure: true, httpOnly: true },
          ]);
          expect(await claims("web")).toBeNull();
          const state = exchangeHash(exchangeOpaque());
          const ticket = await issueBuildHandoff({ userId: other, state });
          expect(
            await exchangeBuildHandoff({ ticket, state, sessionHash: exchangeHash(exchangeOpaque()) }),
          ).toBe(false);
        }
        async function support() {
          vi.stubEnv("ZOEBUILD_ADMIN_SUPPORT_ENABLED", "1");
          const api = await import("./buildSupportStore");
          const token = exchangeOpaque(),
            hash = exchangeHash(token);
          await expect(api.issueSupportTicket(other, tenantId, "test forbidden")).rejects.toThrow();
          const ticket = await api.issueSupportTicket(tenantId, other, "isolated support read");
          expect(await api.exchangeSupportTicket(ticket, hash)).toBe(true);
          expect(await api.exchangeSupportTicket(ticket, hash)).toBe(false);
          await context.addCookies([
            {
              url: "https://builder.invalid/",
              name: "__Host-zoebuild-support",
              value: token,
              secure: true,
              httpOnly: true,
            },
          ]);
          const raw = await visit("builder");
          const observed = new NextRequest("https://builder.invalid", {
            headers: { cookie: raw },
          }).cookies.get("__Host-zoebuild-support")?.value;
          expect(await api.readSupportSession(exchangeHash(observed!), "GET /en/projects")).toMatchObject({
            actorId: tenantId,
            targetId: other,
            session: { user: { id: other }, roles: [], capabilities: [] },
          });
          await api.revokeSupportSession(hash);
          expect(await api.readSupportSession(hash, "GET /en/projects")).toBeNull();
          await context.clearCookies({ name: "__Host-zoebuild-support" });
        }
        return { claims, login, builder, legacy, support, reconcile };
      }
      const a = await windowFixture(),
        b = await windowFixture();
      await a.legacy();
      const old = await a.login(tenantId);
      await b.login(tenantId);
      await b.support();
      expect(await a.builder()).toBe(tenantId);
      expect((await renewBuildHandoffSession(exchangeHash(old))).user?.id).toBe(tenantId);
      const aligned = await a.reconcile();
      const fresh = await a.login(other, "keycloak");
      expect((await renewBuildHandoffSession(exchangeHash(aligned))).authenticated).toBe(false);
      expect((await renewBuildHandoffSession(exchangeHash(old))).authenticated).toBe(false);
      expect((await readBuildHandoffSession(exchangeHash(old))).authenticated).toBe(false);
      expect(await a.builder()).toBe(other);
      const identity = (await a.claims("web"))!;
      const renewing = renewBuildHandoffSession(exchangeHash(fresh));
      expect(
        await beginLogout(
          config,
          { product: "website", locale: "en" },
          other,
          identity.authority.epoch,
          logoutBinding(identity),
          identity.authority,
        ),
      ).toBeTruthy();
      await renewing;
      expect((await renewBuildHandoffSession(exchangeHash(fresh))).authenticated).toBe(false);
      expect(await a.claims("accounts")).toBeNull();
      expect(await a.claims("web")).toBeNull();
      expect(await a.builder()).toBeUndefined();
      expect(await b.builder()).toBe(tenantId);
      expect((await b.claims("web"))?.userId).toBe(tenantId);
    } finally {
      oidc.close();
      await browser.close();
      vi.unstubAllEnvs();
    }
  },
  60000,
);

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22")(
  "paid balance and bounded spend reservation under product identity",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_app",
      "/zoeskoul",
      "",
    ]);
    const { prisma: client } = await import("@zoeskoul/db");
    const { getAiCreditBalance, reserveAiCredits, releaseUnusedAiReservation } =
      await import("@zoeskoul/platform-server/ai-credits/ledger");
    const { readBuilderPaidAccess } =
      await import("@zoeskoul/platform-server/billing/platformBuilderPaidAccess");
    const { ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET: commercial } =
      await import("@zoeskoul/platform-server/ai-credits/math");
    const userId = JSON.parse(process.env.V22_FIXTURE!).tenantId;
    expect(await readBuilderPaidAccess({ client, userId })).toMatchObject({ packageKey: "basic" });
    const before = await getAiCreditBalance({ client, userId });
    expect(before.subscriptionAvailableUnits).toBe("500000");
    const args = {
      client,
      userId,
      idempotencyKey: exchangeOpaque(),
      pricingVersionId: "zb-v1-price-fixture",
      maximumUnits: "50",
      conversion: commercial.conversion,
    };
    await expect(reserveAiCredits(args)).rejects.toThrow();
    const approved = { ...args, checkTextAuthorization: () => "1000000000" };
    expect((await reserveAiCredits(approved)).created).toBe(true);
    expect((await reserveAiCredits(approved)).created).toBe(false);
    expect((await getAiCreditBalance({ client, userId })).subscriptionAvailableUnits).toBe("499950");
    await releaseUnusedAiReservation({ ...args, providerNotBilledConfirmed: true });
    expect(await getAiCreditBalance({ client, userId })).toEqual(before);
    await expect(
      client.subscription.updateMany({ where: { userId }, data: { cancelAtPeriodEnd: true } }),
    ).rejects.toThrow();
  },
);

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22" && process.env.V22_TLS === "1")(
  "real private TLS and production Payments Admin routes",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_app",
      "/zoeskoul",
      "",
    ]);
    expect(process.env.PAYMENT_INTERNAL_ORIGIN).toBe("https://127.0.0.1:19722");
    expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL).toBe("redis://127.0.0.1:16522/0");
    const { GET: commercial } = await import("../../app/api/admin/builder-plans/commercial/route");
    const { GET: topups } = await import("../../app/api/admin/builder-credit-topups/route");
    const { GET: activation } = await import("../../app/api/admin/builder-plans/activation/route");
    const { tenantId, other } = JSON.parse(process.env.V22_FIXTURE!);
    const salt = "__Secure-authjs.session-token";
    vi.stubEnv("NODE_ENV", "production");
    async function session(uid: string) {
      const proof = await issueAccountsSessionAuthority(uid);
      const jwt = await encode({
        secret: process.env.AUTH_SECRET!,
        salt,
        token: { uid, sub: uid, provider: "google", accounts_audience: "website", accounts_authority: proof },
      });
      return {
        proof,
        request: () =>
          new Request("https://zoeskoul.com/api/admin/builder-credit-topups", {
            headers: { cookie: salt + "=" + jwt, origin: "https://zoeskoul.com" },
          }),
      };
    }
    const admin = await session(tenantId),
      customer = await session(other);
    try {
      expect((await commercial(customer.request())).status).toBe(403);
      const policy = await commercial(admin.request());
      expect(policy.status).toBe(200);
      expect((await policy.json()).active.configuration.paidOffers.basic.monthlyCredits).toBe("500");
      const state = await topups(admin.request());
      expect(state.status).toBe(200);
      expect(process.env.LEARNOIR_STRIPE_SECRET_KEY).toBeUndefined();
      expect(process.env.STRIPE_WEBHOOK_SECRET).toBeUndefined();
      const details = await state.json();
      expect(details).toMatchObject({
        providerConfigured: true,
        publicationAllowed: true,
        fundingEnabled: true,
        review: { ready: true },
        sales: { enabled: true },
      });
      const current = await (await activation(admin.request())).json();
      expect(current).toMatchObject({
        publicationAllowed: true,
        activeCatalogRevisionId: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      const { GET: plans } = await import("../../app/api/admin/builder-plans/route");
      const listed = await (await plans(admin.request())).json();
      expect(listed.priceIds).toEqual(process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS!.split(","));
      expect(
        listed.revisions
          .find((r: { id: string }) => r.id === current.activeCatalogRevisionId)
          .plans.map((p: { priceId: string }) => p.priceId),
      ).toEqual(listed.priceIds);
      const discovered = await topups(
        new Request(admin.request().url + "?view=prices", { headers: admin.request().headers }),
      );
      expect(discovered.status).toBe(200);
      expect(await discovered.json()).toMatchObject({
        reviewRevisionId: details.review.revision.id,
        prices: [{ priceId: process.env.V22_PACK, amountUsdMinor: 500 }],
      });
      const {adminBrowser}=await import("./adminBrowser.fixture");
      await adminBrowser(admin.request().headers.get("cookie")!,current.activeCatalogRevisionId,listed.priceIds,process.env.V22_PACK!);
      const {POST:recover}=await import("../../app/api/admin/builder-plans/refund-recovery/route");
      const recovery=(who:typeof admin)=>new Request("https://zoeskoul.com/api/admin/builder-plans/refund-recovery",{method:"POST",headers:{origin:"https://zoeskoul.com",cookie:who.request().headers.get("cookie")!,"content-type":"application/json"},body:JSON.stringify({userId:tenantId,eventId:"evt_absent",confirm:"reconcile-existing-refund"})});
      expect((await recover(recovery(customer))).status).toBe(403);
      expect((await recover(recovery(admin))).status).toBe(409);
      const historical=()=>new Request(admin.request().url.replace(/api\/.*/,"api/admin/builder-plans/refund-recovery"),{
        method:"POST",headers:{origin:"https://zoeskoul.com",cookie:admin.request().headers.get("cookie")!,
        "content-type":"application/json"},body:JSON.stringify({userId:JSON.parse(process.env.V22_FIXTURE!).other,
        eventId:"evt_historical22c",confirm:"reconcile-existing-refund"})});
      const recovered=await recover(historical());
      const recoveryBody=await recovered.json();
      expect(recovered.status,JSON.stringify(recoveryBody)).toBe(200);
      expect(recoveryBody.kind).toBe("reconciled");
      expect(await (await recover(historical())).json()).toMatchObject({kind:"not_restricted"});
      const { POST: activate } = await import("../../app/api/admin/builder-plans/activation/route");
      const command = {
        expectedRevisionId: current.selection.id,
        commercialRevisionId: current.commercialRevisionId,
        catalogRevisionId: current.activeCatalogRevisionId,
      };
      const post = (user: typeof admin) =>
        new Request(user.request().url, {
          method: "POST",
          headers: {
            origin: "https://zoeskoul.com",
            cookie: user.request().headers.get("cookie")!,
            "content-type": "application/json",
          },
          body: JSON.stringify(command),
        });
      expect((await activate(post(customer))).status).toBe(403);
      const confirmed = await activate(post(admin));
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({
        activeCatalogRevisionId: current.activeCatalogRevisionId,
      });
      expect((await activate(post(admin))).status).toBe(409);
      const rawSession = exchangeOpaque(),
        sessionHash = exchangeHash(rawSession),
        nonce = exchangeHash(exchangeOpaque());
      const handoff = await issueBuildHandoff({
        userId: tenantId,
        state: nonce,
        expectedGenerationEpoch: admin.proof!.epoch,
        proof: admin.proof!,
      });
      expect(await exchangeBuildHandoff({ ticket: handoff, state: nonce, sessionHash })).toBe(true);
      const { POST: catalog } = await import("../../app/api/billing/zoebuild-ai-credits/route");
      const offers = await catalog(
        new Request("https://zoeskoul.com/api/billing/zoebuild-ai-credits", {
          method: "POST",
          headers: {
            authorization: "Bearer " + process.env.ZOESKOUL_BUILD_HANDOFF_SECRET,
            "content-type": "application/json",
          },
          body: JSON.stringify({ sessionHash, action: "catalog" }),
        }),
      );
      expect(offers.status).toBe(200);
      expect(await offers.json()).toMatchObject({
        available: true,
        mode: "live",
        packs: [{ priceId: process.env.V22_PACK, creditUnits: "500000" }],
      });
      const { applicationPayments } =
        await import("../../../../../packages/provider-contracts/src/application");
      const {sendPayment}=await import("@zoeskoul/platform-server/payment");
      const options=await sendPayment("zoebuild","/internal/merchant",new Request("https://payment.invalid",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"options",sessionHash,projectId:JSON.parse(process.env.V22_FIXTURE!).projectId})}));
      expect(options.status).toBe(200);
      const configured=await options.json();
      expect(configured.providers).toContain("stripe");
      expect(configured.connections).toContainEqual(expect.objectContaining({id:JSON.parse(process.env.V22_FIXTURE!).connectionId,status:"active"}));
      expect(JSON.stringify(configured)).not.toMatch(/secret|encrypted|token|sk_live_/i);
      const { platformRoute } = await import("@zoeskoul/platform-server/payment");
      const sdk = applicationPayments(
        JSON.parse(process.env.V22_APP_SCOPE!),
        process.env.V22_APP_REQUEST!,
        async (url, init) => {
          expect(String(url)).toBe("https://payments.zoeskoul.com/v2/applications");
          return fetch("https://127.0.0.1:19722/v2/applications", init);
        },
      );
      const subscriber = exchangeHash(exchangeOpaque());
      const issue = async (operation: "revoke" | "share") =>
        new URL((await sdk.subscription({ operation, parameters: { subscriber } })).url).hash.slice(1);
      const origin = "https://build.zoeskoul.com";
      const submit = (token: string, challenge?: string, cookie = "__Host-zoebuild-session=" + rawSession) =>
        platformRoute(
          "zoebuild",
          "billing/application",
          new Request(origin + "/api/billing/application", {
            method: "POST",
            headers: { origin, cookie, "content-type": "application/json" },
            body: JSON.stringify({ token, challenge }),
          }),
        );
      await expect(sdk.subscription({ operation: "cancel", parameters: {} })).rejects.toThrow();
      await expect(sdk.entitlement(subscriber)).rejects.toThrow();
      const grant = await issue("share");
      expect(
        (
          await submit(
            grant,
            undefined,
            "__Host-zoebuild-session=" + rawSession + "; __Host-zoebuild-support=x",
          )
        ).status,
      ).toBe(403);
      const consent = await submit(grant);
      expect(consent.status).toBe(200);
      const { challenge } = await consent.json();
      expect(challenge).toMatch(/^[a-f0-9]{64}$/);
      expect(
        (await submit(grant, challenge, "__Host-zoebuild-session=" + rawSession + "; another=1")).status,
      ).toBe(403);
      expect((await submit(grant, challenge)).status).toBe(200);
      expect((await submit(grant, challenge)).status).toBe(403);
      expect(await sdk.entitlement(subscriber)).toMatchObject({ funded: true, plan: "basic", version: 1 });
      const revoke = await issue("revoke");
      expect((await submit(revoke, (await (await submit(revoke)).json()).challenge)).status).toBe(200);
      expect(await sdk.entitlement(subscriber)).toMatchObject({ funded: false, plan: null, version: 2 });
      const stale = await issue("share"),
        proof = (await (await submit(stale)).json()).challenge;
      expect(await endBrowserLogin(tenantId, admin.proof)).toBe(true);
      expect((await submit(stale, proof)).status).toBe(403);
      expect((await commercial(admin.request())).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  },
  30000,
);
