import { writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { browserActive, endBrowserLogin, newBrowserLogin } from "@zoeskoul/platform-server/auth/browserAuthority";

vi.mock("server-only", () => ({}));

it.skipIf(!process.env.ZOEMAIL_SSO_FIXTURE)("fences one browser before an interrupted SQL revoke", async () => {
  const dir = process.env.ZOEMAIL_SSO_FIXTURE;
  expect(dir).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
  expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL).toBe("redis://127.0.0.1:55440/0");
  const independent = await newBrowserLogin("owner-a", "11111111-1111-4111-8111-111111111111", Date.now() + 300000);
  const interrupted = await newBrowserLogin("owner-a", independent.epoch, independent.expiresAt);
  expect(await browserActive("owner-a",interrupted,"d".repeat(64))).toBe(true);
  expect(await browserActive("owner-a",independent,"e".repeat(64))).toBe(true);
  await expect(endBrowserLogin("owner-a",interrupted,async()=>{throw Error("interrupted");})).rejects.toThrow("interrupted");
  expect(await browserActive("owner-a",interrupted,"f".repeat(64))).toBe(false);
  writeFileSync(dir + "/fixture-browsers", JSON.stringify({ independent, interrupted }), { mode: 0o600, flag: "wx" });
});
