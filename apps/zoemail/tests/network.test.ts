import { it, expect, vi } from "vitest";
import { endpoint } from "../src/network";
const resolve = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup: resolve }));
it("rejects mixed answers and rechecks DNS on the next connection while keeping TLS name verification", async () => {
  const name = "mail.example.org";
  resolve
    .mockResolvedValueOnce([{ address: "8.8.8.8" }, { address: "127.0.0.1" }])
    .mockResolvedValueOnce([{ address: "8.8.8.8" }])
    .mockResolvedValueOnce([{ address: "169.254.169.254" }]);
  await expect(endpoint(name, 993)).rejects.toThrow("HOST_DENIED");
  const pinned = await endpoint(name, 587);
  expect(pinned).toMatchObject({
    host: "8.8.8.8",
    port: 587,
    tls: { servername: name, rejectUnauthorized: true, minVersion: "TLSv1.2" },
  });
  await expect(endpoint(name, 587)).rejects.toThrow("HOST_DENIED");
  expect(resolve).toHaveBeenCalledTimes(3);
});
