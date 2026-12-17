import {describe,expect,it} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {builderFreeStorageBytes,builderMonthlyCreditUnits,parseBuilderCommercialPolicy,readBuilderCommercialRevision,listBuilderCommercialHistory,publishBuilderCommercialRevision,reviewBuilderCommercialOffers} from "./platformBuilderCommercialPolicy";
import {BUILDER_PACKAGE_KEYS} from "./platformBuilderPlans";
const policy=()=>({schemaVersion:1,freeMonthlyCredits:"30",paidOffers:{basic:{monthlyCredits:"300",nativeStorageBytes:"10737418240",unitAmountMinor:1500},intermediate:{monthlyCredits:"1000",nativeStorageBytes:"26843545600",unitAmountMinor:3500},advanced:{monthlyCredits:"3000",nativeStorageBytes:"107374182400",unitAmountMinor:7900}}});
const revision=()=>({id:"revision-one",configuration:parseBuilderCommercialPolicy(policy())});
describe("editable Builder commercial policy",()=>{
 it("uses the shared credit conversion and accepts operator-changed whole allowances",()=>{
  expect(builderMonthlyCreditUnits(parseBuilderCommercialPolicy(policy()).freeMonthlyCredits)).toBe(30000n);
  expect(builderMonthlyCreditUnits(parseBuilderCommercialPolicy({...policy(),freeMonthlyCredits:"37"}).freeMonthlyCredits)).toBe(37000n);
 });
 it("retains historical Free storage and validates prospective storage policy",()=>{
  expect(builderFreeStorageBytes(parseBuilderCommercialPolicy(policy()))).toBe(1073741824n);
  const historical=policy();historical.paidOffers.basic.nativeStorageBytes="1024";
  expect(parseBuilderCommercialPolicy(historical)).toEqual(historical);
  const updated=parseBuilderCommercialPolicy({...policy(),freeNativeStorageBytes:"2147483648"});
  expect(builderFreeStorageBytes(updated)).toBe(2147483648n);
  expect(updated.freeNativeStorageBytes).toBe("2147483648");
  for(const freeNativeStorageBytes of [undefined,null,"0","1.5","10737418240","9223372036854775808"])expect(()=>parseBuilderCommercialPolicy({...policy(),freeNativeStorageBytes})).toThrow();
 });
 it("rejects unknown keys, invalid amounts, unsafe ranges and descending offers",()=>{
  for(const bad of [null,{}, {...policy(),schemaVersion:2},{...policy(),currency:"usd"},...([0,"0","1.5","9223372036854775807","400"] as const).map(freeMonthlyCredits=>({...policy(),freeMonthlyCredits})),{...policy(),paidOffers:{...policy().paidOffers,basic:{...policy().paidOffers.basic,unitAmountMinor:0}}},{...policy(),paidOffers:{...policy().paidOffers,advanced:{...policy().paidOffers.advanced,nativeStorageBytes:"1"}}}])expect(()=>parseBuilderCommercialPolicy(bad)).toThrow();
 });
 it("reads and validates the active revision and fails closed if missing",async()=>{
  let rows:unknown[]=[revision()];let product:unknown;
  const client={$queryRaw:async(_q:unknown,p:unknown)=>{product=p;return rows;}} as unknown as PrismaClient;
  expect(await readBuilderCommercialRevision(client)).toEqual(revision());expect(product).toBe("builder_commercial");
  rows=[];let failed=false;try{await readBuilderCommercialRevision(client)}catch{failed=true}expect(failed).toBe(true);
 });
 it("retains actor and time in the shared policy history",async()=>{
  const client={$queryRaw:async()=>[{...revision(),publishedBy:"admin",createdAt:new Date(0)}]} as unknown as PrismaClient;
  expect(await listBuilderCommercialHistory(client)).toEqual([{...revision(),publishedBy:"admin",createdAt:new Date(0).toISOString()}]);
 });
 it("uses a transactional compare-and-swap and rejects stale publications",async()=>{
  let stale=false;const calls:unknown[][]=[];
  const client={$transaction:async(fn:(tx:unknown)=>unknown)=>fn({$executeRaw:async(...args:unknown[])=>{calls.push(args);return stale&&calls.length%2===0?0:1;}})} as unknown as PrismaClient;
  const input={client,expectedRevisionId:"revision-one",actorId:"admin",configuration:policy()};
  expect((await publishBuilderCommercialRevision(input)).configuration).toEqual(policy());
  expect(calls).toHaveLength(2);expect(calls[0]).toContain("admin");expect(calls[1]).toContain("revision-one");
  stale=true;let failed=false;try{await publishBuilderCommercialRevision(input)}catch(e){failed=e instanceof Error&&e.message==="BUILDER_CAPABILITY_REVISION_CONFLICT"}expect(failed).toBe(true);
 });
 it("reviews changed offers against verified provider prices without granting sale authority",()=>{
  const configuration=parseBuilderCommercialPolicy({...policy(),paidOffers:{...policy().paidOffers,basic:{...policy().paidOffers.basic,monthlyCredits:"350",unitAmountMinor:1700}}});
  const priceIds={basic:"price_basic",intermediate:"price_intermediate",advanced:"price_advanced"};
  const catalog=BUILDER_PACKAGE_KEYS.map(key=>({product:"builder_ai" as const,tier:"subscription" as const,priceId:priceIds[key]}));
  const verifiedPrices=BUILDER_PACKAGE_KEYS.map(key=>({id:priceIds[key],active:true,currency:"usd",unit_amount:configuration.paidOffers[key].unitAmountMinor,recurring:{interval:"month",interval_count:1},nickname:null}));
  const input={revision:{id:"new-revision",configuration},priceIds,catalog,verifiedPrices};
  const plans=reviewBuilderCommercialOffers(input);expect(plans[0]?.monthlyCredits).toBe("350");expect(plans[0]?.unitAmountMinor).toBe(1700);expect(plans.every(p=>p.state==="draft")).toBe(true);
  expect(()=>reviewBuilderCommercialOffers({...input,verifiedPrices:verifiedPrices.map(p=>({...p,unit_amount:p.unit_amount+1}))})).toThrow("BUILDER_COMMERCIAL_OFFER_PRICE_MISMATCH");
 });
});
