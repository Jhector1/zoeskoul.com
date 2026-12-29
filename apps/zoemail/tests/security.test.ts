import { it, expect, vi } from "vitest";
import { hostname, publicIP } from "../src/network";
import { attachment, parse, profile, scan, displayError } from "../src/provider";
import { open, seal } from "../src/vault";
import { source } from "./fixture";

it.each([
  "127.0.0.1",
  "169.254.169.254",
  "10.0.0.1",
  "192.168.1.2",
  "172.31.0.1",
  "0.0.0.0",
  "100.64.0.1",
  "224.0.0.1",
  "192.0.2.3",
  "198.51.100.55",
  "::1",
  "fe80::1",
  "::ffff:127.0.0.1",
  "fc00::2",
  "2001:db8::1",
  "64:ff9b::a00:1",
])("denies restricted address %s", (ip) => expect(publicIP(ip)).toBe(false));
it.each([
  "localhost",
  "localhost.",
  "imap.local",
  "a..org",
  "https://example.org",
  "127.1",
  "169.254.169.254",
  "user@host.org",
  "host.org:443",
])("rejects unsafe input %s", (name) => expect(() => hostname(name)).toThrow());
it("permits public numeric destinations only after a hostname lookup", () => {
  expect(publicIP("8.8.8.8")).toBe(true);
  expect(() => hostname("8.8.8.8")).toThrow();
});
it("ignores HTML, scripts and remote images and exposes only attachment metadata", async () => {
  const { fields } = await parse(Buffer.from(source));
  expect(fields.body).toContain("Hello there");
  expect(JSON.stringify(fields)).not.toMatch(/tracker|script|alert|aGVsbG8/);
  expect(fields.attachments[0].size).toBe(5);
});
it("binds a sealed password to the tenant and both server names", () => {
  const box = {
    id: "a",
    tenantId: "one",
    userId: "user",
    imap: "a.org",
    smtp: "b.org",
    email: "a@a.org",
    port: 465,
  };
  vi.stubEnv("ZOEMAIL_KEY_ID", "a");
  vi.stubEnv("ZOEMAIL_KEY_a", "af".repeat(32));
  try {
    const sealed = seal(box, "private");
    expect(open(box, sealed)).toBe("private");
    expect(() => open({ ...box, tenantId: "two" }, sealed)).toThrow();
    expect(() => open({ ...box, smtp: "c.org" }, sealed)).toThrow();
    expect(displayError(Error("private"))).not.toContain("private");
  } finally {
    vi.unstubAllEnvs();
  }
});
it("blocks dangerous downloads and requires a scan", async () => {
  expect(() => attachment("../a.txt", Buffer.from("abc"), 4)).toThrow();
  expect(() => attachment("a.pdf", Buffer.from("exe"), 4)).toThrow();
  expect(() => attachment("a.txt", Buffer.from("excess"), 4)).toThrow();
  vi.stubEnv("ZOEMAIL_CLAMD_SOCKET", "");
  try {
    await expect(scan(Buffer.from("hello"))).rejects.toThrow("SCANNER_UNAVAILABLE");
  } finally {
    vi.unstubAllEnvs();
  }
});
it("does not guess a server for an unknown organization", () =>
  expect(profile("other.example.org")).toBeNull());

import { bounded } from "../src/provider";
it("sheds excess work independently and returns slots on failure", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  const scan = bounded(1, async (wait: boolean) => {
    if (wait) await pending;
    else throw Error("rejected");
  });
  const other = bounded(1, async () => 42);
  const first = scan(true);
  await expect(scan(true)).rejects.toThrow("BUSY");
  expect(await other()).toBe(42);
  release();
  await first;
  await expect(scan(false)).rejects.toThrow("rejected");
  await scan(true);
});
