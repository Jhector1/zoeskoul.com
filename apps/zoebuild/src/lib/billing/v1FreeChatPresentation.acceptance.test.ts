import {disposable,isolatedBillingClient} from "../../../../../packages/platform-server/src/billing/isolatedBillingClient.fixture";
import {describe,it,expect,beforeAll} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
const enabled=disposable||process.env.ZOEBUILD_V1_FREE_CHAT_ACCEPTANCE==="READ_EXISTING_FREE_GRANT";
describe.runIf(enabled)("V1 existing Free grant readback",()=>{
 beforeAll(async()=>{
   if(!disposable)return;
   const db=await isolatedBillingClient();
   const {fundBuilderFreeMonth,reserveAiCredits,settleAiCredits}=await import("@zoeskoul/platform-server/ai-credits/ledger");
   const {readBuilderCommercialRevision,publishBuilderCommercialRevision}=await import("@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy");
   const userId="zoebuild-free-v1-acceptance",now=new Date(),idempotencyKey="zb:free-chat:readback";
   try{
    await db.user.create({data:{id:userId,email:"zoebuild-free-v1@example.invalid"}});
    const original=await readBuilderCommercialRevision(db);
    const revised=await publishBuilderCommercialRevision({client:db,actorId:"fixture",expectedRevisionId:original.id,configuration:{...original.configuration,freeMonthlyCredits:"50"}});
    try{
      await fundBuilderFreeMonth({client:db,userId,now});
      await reserveAiCredits({client:db,userId,idempotencyKey,now,maximumUnits:"10",pricingVersionId:"test",fundingScope:"free_chat",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"}});
      expect(await settleAiCredits({client:db,userId,idempotencyKey,now,pricedUsage:{pricingVersionId:"test",costUsdNano:"50000"}})).toMatchObject({settledUnits:"5"});
    }finally{await publishBuilderCommercialRevision({client:db,actorId:"fixture",expectedRevisionId:revised.id,configuration:original.configuration})}
   }finally{await db.$disconnect()}
 },30000);
 it("reads the previously settled synthetic Free account without allocating or dispatching",async()=>{
  const url=new URL(process.env.DATABASE_URL??""),userId="zoebuild-free-v1-acceptance";
  if(!disposable){if(!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");}
  const db=disposable?await isolatedBillingClient():getPrismaClient();try{
   if(!disposable){
   const [identity]=await db.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});}
   const user=await db.user.findUniqueOrThrow({where:{id:userId}});expect(user.email).toBe("zoebuild-free-v1@example.invalid");
   const count=await db.aiCreditLedgerEntry.count({where:{userId}});
   const reservations=await db.aiCreditReservation.count({where:{userId}});expect(reservations).toBe(1);
   const status=await readBuilderFreeMonth({client:db,userId});expect(status).toMatchObject({kind:"active",availableUnits:"49995",storageBytes:"1073741824"});
   expect(await db.aiCreditLedgerEntry.count({where:{userId}})).toBe(count);expect(await db.aiCreditReservation.count({where:{userId}})).toBe(reservations);
   console.log("V1_FREE_PRESENTATION="+JSON.stringify(status));console.log("V1_FREE_PRESENTATION_READBACK=PASS");
  }finally{await db.$disconnect();}
 },30000);
});
