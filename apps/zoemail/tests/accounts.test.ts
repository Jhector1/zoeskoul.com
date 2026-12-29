import { expect, it, vi } from "vitest";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import { exchangeReturnUrl } from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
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
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({ executablePath: process.env.ZOEMAIL_CHROMIUM });
    try {
      const config = { website: "http://localhost:3000", accounts: "http://127.0.0.1:3005" };
      const origin = "http://mail.localhost:3006";
      const page = await browser.newPage();
      const store = await getAccountsExchangeStore(config);
      let returned = false;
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
            authority: { epoch: "11111111-1111-4111-8111-111111111111", expiresAt: Date.now() + 180000 },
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
      const stale = await browser.newContext({ storageState: await page.context().storageState() });
      const logout = page.waitForResponse((r) => r.url() === origin + "/api/auth/logout");
      await button("Sign out everywhere").click({ noWaitAfter: true });
      expect((await logout).status()).toBe(303);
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
  135000,
);
