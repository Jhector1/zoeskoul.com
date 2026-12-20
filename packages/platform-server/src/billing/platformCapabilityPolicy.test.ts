import {describe,it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {withBuilderAvailabilityDraft,withBuilderBrandingDefaults,builderCapabilityConfigured,BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,parseBuilderCapabilityConfiguration,resolveBuilderCapability,readBuilderCapabilityRevision,listBuilderCapabilityHistory,publishBuilderCapabilityRevision} from "./platformCapabilityPolicy";
const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));
const config=()=>({schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(k=>[k,switches()]))});
const allowed=(value:unknown,eligible=true,operationReady=true)=>resolveBuilderCapability({configuration:parseBuilderCapabilityConfiguration(value),plan:"free",feature:"video",eligible,operationReady});
describe("Versioned capability switches",()=>{
 it("enables a configured operation only after eligibility and operational readiness",()=>{expect(allowed(config())).toBe(true);expect(allowed(config(),false)).toBe(false);expect(allowed(config(),true,false)).toBe(false);});
 it("lets a global switch override every plan",()=>{const c=config();c.global.video=false;expect(allowed(c)).toBe(false);});
 it("lets a plan disable a feature independently",()=>{const c=config();c.plans.free!.video=false;expect(allowed(c)).toBe(false);expect(resolveBuilderCapability({configuration:parseBuilderCapabilityConfiguration(c),plan:"basic",feature:"video",eligible:true,operationReady:true})).toBe(true);});
 it("rejects unknown, missing and nonboolean settings",()=>{for(const v of [null,{}, {...config(),extra:true},{...config(),global:{...switches(),video:"true"}},{...config(),global:{...switches(),newFeature:true}},{...config(),global:{chat:true}},{...config(),schemaVersion:2}])expect(()=>parseBuilderCapabilityConfiguration(v)).toThrow("BUILDER_CAPABILITY_CONFIGURATION_INVALID");});
 it("reads one validated revision and fails closed on missing or malformed configuration",async()=>{const query=vi.fn().mockResolvedValue([{id:"r1",configuration:config()}]);const client={$queryRaw:query} as unknown as PrismaClient;expect((await readBuilderCapabilityRevision(client)).id).toBe("r1");query.mockResolvedValue([]);await expect(readBuilderCapabilityRevision(client)).rejects.toThrow();query.mockResolvedValue([{id:"r2",configuration:{}}]);await expect(readBuilderCapabilityRevision(client)).rejects.toThrow();});
 it("reads validated bounded revision history with actor and timestamp",async()=>{const query=vi.fn().mockResolvedValue([{id:"r1",configuration:config(),publishedBy:"admin",createdAt:new Date(0)}]);const client={$queryRaw:query} as unknown as PrismaClient;expect(await listBuilderCapabilityHistory(client)).toEqual([{id:"r1",configuration:config(),publishedBy:"admin",createdAt:new Date(0).toISOString()}]);expect(query.mock.calls[0]?.[0].join(" ")).toContain("LIMIT 20");query.mockResolvedValue([{id:"r2",configuration:{},publishedBy:"admin",createdAt:new Date(0)}]);await expect(listBuilderCapabilityHistory(client)).rejects.toThrow();});
 it("publishes inside a single transaction and rejects stale revision",async()=>{const execute=vi.fn().mockResolvedValue(1);const client={$transaction:async(fn:(tx:unknown)=>unknown)=>fn({$executeRaw:execute})} as unknown as PrismaClient;const input={client,expectedRevisionId:"r1",actorId:"operator",configuration:config()};expect((await publishBuilderCapabilityRevision(input)).id).toMatch(/^[a-f0-9-]{36}$/);expect(execute).toHaveBeenCalledTimes(2);execute.mockResolvedValueOnce(1).mockResolvedValueOnce(0);await expect(publishBuilderCapabilityRevision(input)).rejects.toThrow("BUILDER_CAPABILITY_REVISION_CONFLICT");});
});

it("preserves old revisions, supports paid branding defaults and rejects partial or Free removal policy",()=>{
 const legacy=parseBuilderCapabilityConfiguration(config());
 expect(legacy.global.remove_branding).toBeUndefined();
 expect(builderCapabilityConfigured(legacy,"free","remove_branding")).toBe(false);
 expect(builderCapabilityConfigured(legacy,"basic","remove_branding")).toBe(true);
 const extended=withBuilderBrandingDefaults(legacy);
 expect(extended.plans.free.remove_branding).toBe(false);
 expect(builderCapabilityConfigured(extended,"advanced","remove_branding")).toBe(true);
 expect(builderCapabilityConfigured({...extended,global:{...extended.global,remove_branding:false}},"advanced","remove_branding")).toBe(false);
 expect(builderCapabilityConfigured({...extended,plans:{...extended.plans,basic:{...extended.plans.basic,remove_branding:false}}},"basic","remove_branding")).toBe(false);
 expect(()=>parseBuilderCapabilityConfiguration({...extended,plans:{...extended.plans,free:{...extended.plans.free,remove_branding:true}}})).toThrow();
 expect(()=>parseBuilderCapabilityConfiguration({...extended,plans:legacy.plans})).toThrow();
 expect(()=>parseBuilderCapabilityConfiguration({...legacy,plans:extended.plans})).toThrow();
});

it("persists explicit availability independently of global/plan eligibility",()=>{
 const initial=parseBuilderCapabilityConfiguration(config());
 const draft=withBuilderAvailabilityDraft(initial);
 expect(initial.availability).toBeUndefined();
 expect(draft.availability?.custom_domain).toBe("planned");
 expect(builderCapabilityConfigured(draft,"advanced","custom_domain")).toBe(false);
 const next=parseBuilderCapabilityConfiguration({...draft,availability:{...draft.availability,custom_domain:"available"}});
 expect(builderCapabilityConfigured(next,"advanced","custom_domain")).toBe(true);
 expect(builderCapabilityConfigured({...next,global:{...next.global,custom_domain:false}},"advanced","custom_domain")).toBe(false);
 expect(()=>parseBuilderCapabilityConfiguration({...draft,availability:{custom_domain:"available"}})).toThrow();
 expect(withBuilderBrandingDefaults(draft).availability).toEqual(draft.availability);
});
