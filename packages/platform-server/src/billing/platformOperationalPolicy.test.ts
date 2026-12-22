import {describe,expect,it} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {ZOE_BUILD_OPERATIONAL_DEFAULTS,parseZoeBuildOperationalConfiguration,readZoeBuildOperationalConfiguration,listZoeBuildOperationalHistory,publishZoeBuildOperationalRevision} from "./platformOperationalPolicy";
const policy=()=>({schemaVersion:1,maxZipImportBytes:4_294_967_296,supportSessionDurationMinutes:120,supportSessionExtensionMinutes:120,adminEntitlementOverride:true});
const revision=()=>({id:"revision-one",configuration:parseZoeBuildOperationalConfiguration(policy())});
describe("ZoeBuild operational policy",()=>{
  it("uses the 4 GiB / 120-minute defaults and accepts valid overrides",()=>{
    expect(ZOE_BUILD_OPERATIONAL_DEFAULTS.maxZipImportBytes).toBe(4_294_967_296);
    expect(ZOE_BUILD_OPERATIONAL_DEFAULTS.supportSessionDurationMinutes).toBe(120);
    expect(parseZoeBuildOperationalConfiguration(policy())).toEqual(policy());
    expect(parseZoeBuildOperationalConfiguration({...policy(),maxZipImportBytes:8*1024*1024}).maxZipImportBytes).toBe(8*1024*1024);
  });
  it("rejects unknown keys, non-integers, unsafe ranges and non-boolean overrides",()=>{
    for(const bad of [null,{}, {...policy(),schemaVersion:2},{...policy(),extra:true},...([0,-1,"4294967296",1.5,16*1024*1024*1024+1] as const).map(maxZipImportBytes=>({...policy(),maxZipImportBytes})),...([0,1441,"120"] as const).map(supportSessionDurationMinutes=>({...policy(),supportSessionDurationMinutes})),{...policy(),adminEntitlementOverride:"yes"}])expect(()=>parseZoeBuildOperationalConfiguration(bad)).toThrow();
  });
  it("reads the active revision or falls back to defaults when unpublished",async()=>{
    let rows:unknown[]=[revision()];let product:unknown;
    const client={$queryRaw:async(_q:unknown,p:unknown)=>{product=p;return rows;}} as unknown as PrismaClient;
    expect(await readZoeBuildOperationalConfiguration(client)).toEqual(revision().configuration);expect(product).toBe("builder_operational");
    rows=[];expect(await readZoeBuildOperationalConfiguration(client)).toEqual(ZOE_BUILD_OPERATIONAL_DEFAULTS);
  });
  it("retains actor and time in the shared policy history",async()=>{
    const client={$queryRaw:async()=>[{...revision(),publishedBy:"admin",createdAt:new Date(0)}]} as unknown as PrismaClient;
    expect(await listZoeBuildOperationalHistory(client)).toEqual([{...revision(),publishedBy:"admin",createdAt:new Date(0).toISOString()}]);
  });
  it("uses the transactional compare-and-swap and rejects stale publications",async()=>{
    let stale=false;const calls:unknown[][]=[];
    const client={$transaction:async(fn:(tx:unknown)=>unknown)=>fn({$executeRaw:async(...args:unknown[])=>{calls.push(args);return stale&&calls.length%2===0?0:1;}})} as unknown as PrismaClient;
    const input={client,expectedRevisionId:"revision-one",actorId:"admin",configuration:policy()};
    expect((await publishZoeBuildOperationalRevision(input)).configuration).toEqual(policy());
    expect(calls).toHaveLength(2);expect(calls[0]).toContain("admin");expect(calls[1]).toContain("revision-one");
    stale=true;let failed=false;try{await publishZoeBuildOperationalRevision(input)}catch(e){failed=e instanceof Error&&e.message==="BUILDER_CAPABILITY_REVISION_CONFLICT"}expect(failed).toBe(true);
  });
});
