import { describe, expect, it, vi } from "vitest";
import { resolveAccountsEntry } from "./entry";
import { resolveAccountsOrigin } from "@zoeskoul/app-config/accounts";
const get = (callbackUrl: string | string[], extra: Parameters<typeof resolveAccountsEntry>[0]["query"] = {}) => new URL(resolveAccountsEntry({ locale: "fr", environment: "production", query: { callbackUrl, ...extra } }).href!);
describe("Accounts compatibility entry", () => {
  it("preserves an authorized deep link and locale", () => { const link = get("https://build.zoeskoul.com/fr/projects/a?tab=files#media"); expect(link.origin).toBe("https://zoeskoul.com"); expect(link.pathname).toBe("/fr/authenticate"); expect(link.searchParams.get("callbackUrl")).toBe("https://build.zoeskoul.com/fr/projects/a?tab=files#media"); });
  it("preserves the established ZoeBuild ticket issuer", () => { const callback = "https://zoeskoul.com/api/auth/build-handoff/issue?state=" + "a".repeat(64) + "&returnTo=%2Ffr%2Fprojects"; expect(get(callback).searchParams.get("callbackUrl")).toBe(callback); });
  it.each(["//evil.example", "/\\evil.example", "https://evil.example", "https://accounts.zoeskoul.com/fr/authenticate", "/fr/authenticate", "/fr/%61uthenticate", "/api/auth/logout", "http://localhost:3004/en"])("rejects unsafe or ambiguous returns: %s", callback => { expect(get(callback).searchParams.get("callbackUrl")).toBe("https://zoeskoul.com/fr"); });
  it("does not admit configured HTTP callbacks in production",()=>{
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS","http://localhost:3000");
    try {expect(get("http://localhost:3000/fr/profile").searchParams.get("callbackUrl")).toBe("https://zoeskoul.com/fr");}
    finally {vi.unstubAllEnvs();}
  });
  it("rejects multiple callback values", () => { expect(get(["/en", "https://evil.example"]).searchParams.get("callbackUrl")).toBe("https://zoeskoul.com/fr"); });
  it("preserves bounded invite context", () => { const link = get("/fr", { reason: "course_invite", resource: "Course 1" }); expect(link.searchParams.get("reason")).toBe("course_invite"); expect(link.searchParams.get("resource")).toBe("Course 1"); });
  it("preserves Accounts Spanish locale while mapping the legacy Web entry to an available locale", () => {
    const entry = resolveAccountsEntry({locale:"es", environment:"production", query:{callbackUrl:"https://build.zoeskoul.com/es/projects"}});
    expect(entry.locale).toBe("es");const link=new URL(entry.href!);expect(link.pathname).toBe("/en/authenticate");expect(link.searchParams.get("callbackUrl")).toBe("https://build.zoeskoul.com/es/projects");
  });
  it("does not silently route a preview to production", () => { expect(resolveAccountsEntry({ locale: "en", environment: "preview", query: {} }).href).toBeNull(); });
  it("rejects self-routing and invalid production authority", () => { for (const websiteOrigin of ["https://accounts.zoeskoul.com", "https://evil.example", "not an origin"]) expect(resolveAccountsEntry({ locale: "en", environment: "production", query: {}, websiteOrigin }).href).toBeNull(); });
  it("uses the dedicated local port and canonical production hostname", () => { expect(resolveAccountsOrigin("development")).toBe("http://localhost:3005"); expect(resolveAccountsOrigin("production")).toBe("https://accounts.zoeskoul.com"); expect(resolveAccountsOrigin("production", "https://evil.example")).toBeNull(); });
});
