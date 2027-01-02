import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import { exchangeReturnUrl } from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import { retryBrowserRevocation, browserActive, newBrowserLogin } from "@zoeskoul/platform-server/auth/browserAuthority";
vi.mock("server-only", () => ({}));

// Only the central OAuth result is synthetic. Never navigate to Accounts or an external provider.
it.skipIf(!process.env.ZOEMAIL_SSO_FIXTURE)(
  "uses a one-time Accounts grant, persists across reload and revokes the old browser",
  async () => {
    const dir = process.env.ZOEMAIL_SSO_FIXTURE;
    expect(dir).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
    expect(process.env.DATABASE_URL).toBe(
      "postgresql://mail_a@localhost:55439/zoe_fresh_mail_test?host=" + dir,
    );
    expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL?.startsWith("redis://127.0.0.1:55440/")).toBe(true);
    const { chromium, expect: browserExpect } = await import("@playwright/test");
    const browser = await chromium.launch({ executablePath: process.env.ZOEMAIL_CHROMIUM });
    try {
      const config = { website: "http://localhost:3000", accounts: "http://127.0.0.1:3005" };
      const origin = "http://mail.localhost:3006";
      const page = await browser.newPage();
      const health = await page.request.get(origin + "/api/health");
      expect(health.status()).toBe(200);
      expect(await health.json()).toEqual({ ok: true, service: "zoemail" });
      const store = await getAccountsExchangeStore(config);
      let returned = false;
      let currentProof: Awaited<ReturnType<typeof newBrowserLogin>> | undefined;
      // Both browser bindings were made by a previous process before Redis restarted.
      const { independent, interrupted } = JSON.parse(readFileSync(dir + "/fixture-browsers","utf8"));
      const linked = "d".repeat(64);
      expect(await browserActive("owner-a",independent)).toBe(true);
      expect(await browserActive("owner-a",interrupted)).toBe(false);
      const retry = vi.fn(async (user:string,epoch:string,hashes:string[])=>{
        const { getPrismaClient } = await import("@zoeskoul/db");
        const [row] = await getPrismaClient().$queryRaw<{ok:boolean}[]>`SELECT public.mail_revoke_browser('tenant-a',${user},${epoch}::uuid,${JSON.stringify(hashes)}::jsonb) AS ok`;
        expect(row.ok).toBe(true);
      });
      expect(await retryBrowserRevocation("owner-b",interrupted,retry)).toBe(false);
      expect(await retryBrowserRevocation("owner-a",independent,retry)).toBe(false);
      expect(await retryBrowserRevocation("owner-a",interrupted,retry)).toBe(true);
      expect(await retryBrowserRevocation("owner-a",interrupted,retry)).toBe(false);
      expect(retry).toHaveBeenCalledExactlyOnceWith("owner-a",interrupted.epoch,[linked]);
      expect(await browserActive("owner-a",interrupted)).toBe(false);
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/api/auth/start") {
          const start = await route.fetch({ maxRedirects: 0 });
          if (start.status() !== 303) return route.fulfill({ response: start });
          const handoff = new URL(start.headers().location);
          if (handoff.origin !== config.accounts || handoff.pathname !== "/api/auth/central/start")
            return route.abort();
          const flow = handoff.searchParams.get("flow")!;
          const ticket = await store.issue(flow, {
            userId: "owner-a",
            provider: "google",
            authority: (currentProof = await newBrowserLogin("owner-a", "11111111-1111-4111-8111-111111111111", Date.now() + 180000)),
          });
          if (!ticket) return route.abort();
          returned = true;
          return route.fulfill({
            response: start,
            headers: {
              ...start.headers(),
              location: exchangeReturnUrl(config, flow, ticket, "zoemail").href,
            },
          });
        }
        if (url.pathname === "/api/auth/logout") {
          const response = await route.fetch({ maxRedirects: 0 });
          return route.fulfill({ response, headers: { ...response.headers(), location: origin } });
        }
        return route.continue();
      });
      await page.goto(origin);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("Continue with Google").click({ timeout: 45000 });
      await button("Connect your first mailbox").waitFor({ timeout: 35000 });
      expect(returned).toBe(true);
      await page.reload();
      await button("Connect your first mailbox").waitFor();
      await button("Email Studio").click();
      await browserExpect(page.getByLabel("Website project")).toHaveValue("build-a");
      await browserExpect(page.getByLabel("Website project").locator("option:checked")).toHaveText("A");
      await page.getByText("No approved published project images yet.", {exact:true}).waitFor({timeout:45000});
      const previewRequest = page.waitForResponse(r=>r.url()===origin+"/api/mail" &&
        r.request().postDataJSON().action==="design.preview",{timeout:45000});
      await button("Desktop preview").click();
      expect((await previewRequest).status()).toBe(200);
      const preview = page.frameLocator('iframe[title="Email preview"]');
      await preview.getByText("Explore the collection").first().waitFor({ timeout: 16000 });
      if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/studio.png"});
      await button("Mobile preview").click();
      await page.locator('iframe[title="Email preview"][style*="390px"]').waitFor();
      await button("Visual editor").click();
      await page.locator(".gjs-editor").first().waitFor({ timeout: 23000 });
      await page
        .frameLocator(".gjs-frame")
        .first()
        .getByText("Your brand")
        .first()
        .waitFor({ timeout: 15000 });
      const frame = page.frameLocator(".gjs-frame").first();
      await frame.getByText("Your brand").first().dblclick({ timeout: 6000 });
      const editable = frame.locator('[contenteditable="true"]').first();
      await editable.fill("Juniper Studio", { timeout: 6000 });
      await page.getByLabel("Preheader", { exact: true }).click();
      await button("Edit MJML").click();
      await page.getByText("Advanced · MJML source", {exact:true}).click();
      expect(await page.getByLabel("MJML source").inputValue()).toContain("Juniper Studio");
      await button("Save revision").click();
      await page.getByText("Saved.", { exact: true }).waitFor({ timeout: 10000 });
      await button("Campaigns").click();
      await button("Load campaigns and choices").click();
      await page.getByRole("button", { name: "analytics", exact: true }).first().click();
      await page
        .getByText(/accepted by transport/)
        .first()
        .waitFor();
      if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/campaigns.png"});
      await button("Website").click();
      await button("Refresh forms and inquiries").click();
      await page.getByText("Need a quote", { exact: false }).first().waitFor({ timeout: 11000 });
      if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/inquiries.png"});
      await button("Assistant").click();
      await page.getByLabel("Review or paste a ZoeBuild proposal").fill(
        JSON.stringify({
          action: "audience.create",
          fields: { name: "Reviewed segment", purpose: "offers" },
        }),
      );
      page.once("dialog", (dialog) => dialog.accept());
      await button("Review action").click();
      await page
        .getByText(/audienceId/)
        .first()
        .waitFor({ timeout: 9000 });
      await button("Administration").click();
      await button("Refresh usage").click();
      await page.getByText("marketingSends", { exact: true }).waitFor({ timeout: 9000 });
      if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/administration.png"});
      const stale = await browser.newContext({ storageState: await page.context().storageState() });
      const logout = page.waitForResponse((r) => r.url() === origin + "/api/auth/logout");
      await button("Sign out of Zoe apps").click({ noWaitAfter: true });
      expect((await logout).status()).toBe(303);
      expect(currentProof).toBeDefined();
      expect(await browserActive("owner-a", currentProof)).toBe(false);
      expect(await browserActive("owner-a", independent)).toBe(true);
      const replay = await stale.newPage();
      await replay.route("**/*", (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      await replay.goto(origin);
      await replay.getByText("Welcome to ZoeMail").waitFor();
    } finally {
      await browser.close();
    }
  },
  210000,
);
