import { vi } from "vitest";
import { platformRoute } from "@zoeskoul/platform-server/payment";
const db = vi.hoisted(() => vi.fn());
vi.mock("@zoeskoul/db", () => ({ prisma: { $queryRaw: db } }));
const req = () => new Request("https://zoeskoul.test/api/billing/checkout", { method: "POST", body: "{}" });
const local = vi.fn(async () => new Response("legacy"));
const run = () => platformRoute("web", "billing/checkout", req(), local);
beforeEach(() => {
  vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "4");
  vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
  vi.stubEnv("PAYMENT_INTERNAL_ORIGIN", "https://payment.internal");
  vi.stubEnv("PAYMENT_KEY_WEB", "1a".repeat(32));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
test("holds admission across the local handler", async () => {
  db.mockResolvedValueOnce([{ owner: "legacy" }]).mockResolvedValueOnce([{ released: true }]);
  expect(await (await run()).text()).toBe("legacy");
  expect(db).toHaveBeenCalledTimes(2);
  expect(local.mock.invocationCallOrder[0]).toBeLessThan(db.mock.invocationCallOrder[1]);
});
test("failed admission blocks work even with blank delegation flags", async () => {
  db.mockRejectedValueOnce(Error("stale"));
  expect((await run()).status).toBe(503);
  expect(local).not.toHaveBeenCalled();
});
test("ambiguous response is never retried locally", async () => {
  db.mockResolvedValueOnce([{ owner: "delegate" }]);
  const send = vi.fn().mockRejectedValue(Error("lost response"));
  vi.stubGlobal("fetch", send);
  expect((await run()).status).toBe(503);
  expect(send).toHaveBeenCalledOnce();
  expect(local).not.toHaveBeenCalled();
});
