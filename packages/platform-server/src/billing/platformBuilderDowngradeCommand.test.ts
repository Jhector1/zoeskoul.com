import {describe,it,expect,vi} from "vitest";
import {assertBuilderDowngradePeriod,matchesBuilderDowngradeCommand,reserveBuilderDowngradeCommand,reserveBuilderUpgradeCommand,type BuilderDowngradeExpectation} from "./platformBuilderUpgradeCommand";
import type {ReviewedBuilderPackage} from "./platformBuilderPlans";
const m=vi.hoisted(()=>({access:vi.fn(),risk:vi.fn(),catalog:vi.fn()}));
vi.mock("./platformBuilderPaidAccess",()=>({readBuilderPaidAccess:m.access}));
vi.mock("./platformBuilderPaidPeriod",()=>({readReviewedBuilderCatalog:m.catalog}));
vi.mock("./platformBuilderPaymentRiskBarrier",()=>({assertBuilderPaymentRiskClearInTransaction:m.risk}));
const periodStart=Date.parse("2026-12-01T00:00:00Z")/1000,periodEnd=Date.parse("2027-01-01T00:00:00Z")/1000,now=new Date("2026-12-15T00:00:00Z");
const revisionId="a".repeat(64);
const plan=(key:ReviewedBuilderPackage["key"],amount:number,units:string,storage:string):ReviewedBuilderPackage=>({key,label:key,priceId:`price_${key}`,unitAmountMinor:amount,monthlyCredits:units,monthlyCreditUnits:units,nativeStorageBytes:storage,features:[],state:"draft",currency:"usd",interval:"month",intervalCount:1});
const plans=[plan("basic",1500,"500000","10"),plan("intermediate",3500,"2000000","25"),plan("advanced",7900,"6000000","100")];
const expected:BuilderDowngradeExpectation={userId:"owner",customerId:"cus_owner",subscriptionId:"sub_owner",itemId:"si_owner",currentPriceId:plans[1]!.priceId,targetPriceId:plans[0]!.priceId,revisionId,periodStart,periodEnd,latestInvoiceId:"in_original",targetAmountMinor:1500};
type Row=NonNullable<Parameters<typeof assertBuilderDowngradePeriod>[0]>;
const original=()=>({invoiceId:"in_original",paymentIntentId:"pi_original",customerId:expected.customerId,subscriptionId:expected.subscriptionId,priceId:expected.currentPriceId,periodStart:new Date(periodStart*1000),periodEnd:new Date(periodEnd*1000),lot:{userId:"owner"},upgrade:null,upgradeCommand:null,downgradeCommand:null}) as unknown as Row;
const reserved=()=>({originalInvoiceId:"in_original",latestInvoiceId:expected.latestInvoiceId,itemId:expected.itemId,currentPriceId:expected.currentPriceId,targetPriceId:expected.targetPriceId,revisionId,targetAmountMinor:1500n,createdAt:now});
function fixture(){
 vi.resetAllMocks();m.catalog.mockReturnValue(plans);m.risk.mockResolvedValue(undefined);m.access.mockResolvedValue({revisionId,packageKey:"intermediate",periodEnd:new Date(periodEnd*1000)});
 const row=original(),find=vi.fn().mockResolvedValue(row),create=vi.fn().mockResolvedValue({count:1}),upgradeCreate=vi.fn().mockResolvedValue({count:1}),fence=vi.fn().mockResolvedValue(null),lock=vi.fn().mockResolvedValue([{userId:"owner"}]);
 const tx={platformBuilderPeriodPayment:{findUnique:find},platformBuilderCatalogPriceBinding:{findUnique:vi.fn(async({where}:{where:{priceId:string}})=>{const p=plans.find(x=>x.priceId===where.priceId);return p?{revisionId,packageKey:p.key,revision:{id:revisionId}}:null;})},platformBuilderDowngradeCommand:{createMany:create,findUnique:fence},platformBuilderUpgradeCommand:{createMany:upgradeCreate},platformBuilderUpgradePayment:{findUnique:vi.fn().mockResolvedValue(null)},subscription:{findUnique:vi.fn().mockResolvedValue({userId:"owner",stripeCustomerId:expected.customerId,priceId:expected.currentPriceId,billingProduct:"builder_ai",status:"active",cancelAtPeriodEnd:false,currentPeriodEnd:new Date(periodEnd*1000)})},$queryRaw:lock};
 const client={...tx,$transaction:vi.fn(async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx))} as unknown as Parameters<typeof reserveBuilderDowngradeCommand>[0]["client"];
 return {client,tx,row,find,create,upgradeCreate,fence,lock};
}
describe("durable paid downgrade authorization",()=>{
 it("accepts an ordinary paid period without a prior upgrade",()=>{const row=original();expect(assertBuilderDowngradePeriod(row,expected)).toBe(row);});
 it("accepts only a settled upgrade tied to its exact command",()=>{
  const row=original(),prorationDate=now;row.priceId=plans[0]!.priceId;
  row.upgrade={invoiceId:"in_upgrade",targetPriceId:expected.currentPriceId,itemId:expected.itemId,amountMinor:1000n,prorationDate,paymentIntentId:"pi_upgrade"} as Row["upgrade"];
  row.upgradeCommand={targetPriceId:expected.currentPriceId,itemId:expected.itemId,amountMinor:1000n,prorationDate} as Row["upgradeCommand"];
  const e={...expected,latestInvoiceId:"in_upgrade"};expect(assertBuilderDowngradePeriod(row,e)).toBe(row);
  expect(()=>assertBuilderDowngradePeriod({...row,upgrade:null},e)).toThrow();expect(()=>assertBuilderDowngradePeriod(row,expected)).toThrow();
 });
 it("rejects changed owner, period, current price, and latest invoice",()=>{for(const e of [{...expected,userId:"other"},{...expected,periodEnd:periodEnd+1},{...expected,currentPriceId:"price_other"},{...expected,latestInvoiceId:"in_other"}])expect(()=>assertBuilderDowngradePeriod(original(),e)).toThrow();});
 it("requires an exact command to recognize a completed schedule",()=>{const row=original();expect(matchesBuilderDowngradeCommand(row,expected)).toBe(false);row.downgradeCommand=reserved();expect(matchesBuilderDowngradeCommand(row,expected)).toBe(true);expect(matchesBuilderDowngradeCommand(row,{...expected,targetAmountMinor:1})).toBe(false);});
 it("locks ownership and re-reads payment before reserving the downgrade",async()=>{const f=fixture();await expect(reserveBuilderDowngradeCommand({client:f.client,expected,now})).resolves.toEqual({idempotencyKey:"zoebuild-v1-downgrade:in_original"});expect(f.find).toHaveBeenCalledTimes(2);expect(f.create).toHaveBeenCalledWith({data:[expect.objectContaining({originalInvoiceId:"in_original",targetPriceId:expected.targetPriceId,targetAmountMinor:1500n})],skipDuplicates:true});expect(f.lock.mock.invocationCallOrder[0]!).toBeLessThan(f.find.mock.invocationCallOrder[1]!);expect(m.risk.mock.invocationCallOrder[0]!).toBeLessThan(f.lock.mock.invocationCallOrder[0]!);});
 it("refuses a downgrade when a conflicting command appears while waiting for the lock",async()=>{const f=fixture();f.find.mockResolvedValueOnce(f.row).mockResolvedValueOnce({...f.row,downgradeCommand:reserved()});await expect(reserveBuilderDowngradeCommand({client:f.client,expected,now})).rejects.toThrow("BUILDER_DOWNGRADE_PERIOD_ALREADY_RESERVED");expect(f.create).not.toHaveBeenCalled();});
 it("refuses a pending upgrade before creating a downgrade command",async()=>{const f=fixture();f.find.mockResolvedValue({...f.row,upgradeCommand:{}});await expect(reserveBuilderDowngradeCommand({client:f.client,expected,now})).rejects.toThrow("BUILDER_DOWNGRADE_PAYMENT_NOT_SETTLED");expect(f.create).not.toHaveBeenCalled();});
 it("refuses wrong binding, lost access, payment risk, or a duplicate insert",async()=>{
  for(const kind of ["price","access","risk","duplicate"]){const f=fixture();if(kind==="access")m.access.mockResolvedValue(null);if(kind==="risk")m.risk.mockRejectedValue(Error("risk"));if(kind==="duplicate")f.create.mockResolvedValue({count:0});await expect(reserveBuilderDowngradeCommand({client:f.client,expected:kind==="price"?{...expected,targetAmountMinor:1}:expected,now})).rejects.toThrow();if(kind!=="duplicate")expect(f.create).not.toHaveBeenCalled();}
 });
 it("also denies an upgrade when a downgrade reservation already exists",async()=>{const f=fixture();f.fence.mockResolvedValue(reserved());await expect(reserveBuilderUpgradeCommand({client:f.client,revisionId,now,expected:{...expected,originalInvoiceId:"in_original",productId:"prod_owner",current:plans[1]!,target:plans[2]!,prorationDate:now.getTime()/1000,expectedAmountMinor:1000}})).rejects.toThrow("BUILDER_UPGRADE_PERIOD_ALREADY_CHANGED");expect(f.upgradeCreate).not.toHaveBeenCalled();});
});
