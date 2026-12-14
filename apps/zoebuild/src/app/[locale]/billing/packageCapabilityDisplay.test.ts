import {describe,expect,it} from "vitest";
import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,parseBuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {packageCapabilityDisplay} from "./packageCapabilityDisplay";
const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(key=>[key,true]));
const config=()=>({schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(plan=>[plan,switches()]))});
const revision=(value:ReturnType<typeof config>)=>({id:"fixture",configuration:parseBuilderCapabilityConfiguration(value)});
describe("published package capability presentation",()=>{
 it("shows credit-funded capabilities on every configured plan",()=>{
  const r=revision(config());
  for(const plan of BUILDER_CAPABILITY_PLANS)for(const feature of ["chat","website","image","video","full_stack","ai_edit","live_preview"] as const)expect(packageCapabilityDisplay(r,plan,feature)).toBe("configured");
 });
 it("honors global overrides and independent per-package switches",()=>{
  const c=config();c.global.video=false;c.plans.free!.database=false;
  const r=revision(c);
  for(const plan of BUILDER_CAPABILITY_PLANS)expect(packageCapabilityDisplay(r,plan,"video")).toBe("disabled");
  expect(packageCapabilityDisplay(r,"free","database")).toBe("disabled");
  expect(packageCapabilityDisplay(r,"intermediate","database")).toBe("configured");
 });
 it("does not present planned features as ready",()=>{
  const c=config();expect(packageCapabilityDisplay(revision(c),"advanced","team")).toBe("planned");
  c.global.team=false;expect(packageCapabilityDisplay(revision(c),"advanced","team")).toBe("disabled");
  expect(packageCapabilityDisplay(revision(c),"advanced","advanced_deploy")).toBe("planned");
  expect(packageCapabilityDisplay(revision(c),"basic","custom_domain")).toBe("planned");
 });
 it("reports unknown instead of inventing membership without a policy",()=>{expect(packageCapabilityDisplay(null,"free","website")).toBe("unknown");});
});
