import { afterEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { observeReleaseFlags } from "@zoeskoul/build-executor-contracts";
import { GET } from "./route";
vi.mock("server-only",()=>({}));
const auth=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:auth}));
const secret="a".repeat(64);
const request=new Request("https://zoeskoul.com/api/admin/zoebuild/feature-flags?origin=https://untrusted.invalid");
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();auth.mockReset();});
describe("Admin release flag API",()=>{
  it("requires the existing full Admin permission before accessing service secrets",async()=>{
    const transport=vi.fn();vi.stubGlobal("fetch",transport);vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);
    for(const status of [401,403]){auth.mockResolvedValue(NextResponse.json({error:"denied"},{status}));expect((await GET(request)).status).toBe(status);}
    expect(transport).not.toHaveBeenCalled();
  });
  it("shows all known settings as unknown when the monitor is not configured",async()=>{
    auth.mockResolvedValue(null);vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET","");const transport=vi.fn();vi.stubGlobal("fetch",transport);
    const result=await (await GET(request)).json();expect(result.flags.length).toBeGreaterThan(50);expect(result.flags.every((row:{gate:string})=>row.gate==="unknown")).toBe(true);expect(transport).not.toHaveBeenCalled();
  });
  it("uses a fixed private address, no redirects and only known status fields",async()=>{
    auth.mockResolvedValue(null);vi.stubEnv("ZOEBUILD_ADMIN_MONITOR_SECRET",secret);
    const report=observeReleaseFlags("zoebuild",{ZOEBUILD_MANAGED_R2_READS:"1"},"production");
    const transport=vi.fn(async (_url:unknown,_options:unknown)=>Response.json({ok:true,zoebuild:{...report,privateValue:"do-not-leak"},arbitrary:secret}));vi.stubGlobal("fetch",transport);
    const result=await GET(request);expect(result.status).toBe(200);const text=await result.text();expect(text).not.toContain(secret);expect(text).not.toContain("do-not-leak");
    expect(transport.mock.calls[0]?.[0]).toBe("http://zoebuild:3004/api/internal/admin/feature-flags");expect(transport.mock.calls[0]?.[1]).toMatchObject({redirect:"error",cache:"no-store"});
  });
});
