import {describe,it,expect} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
const enabled=process.env.ZOEBUILD_V1_FREE_CHAT_ACCEPTANCE==="READ_EXISTING_FREE_GRANT";
describe.runIf(enabled)("V1 existing Free grant readback",()=>{
 it("reads the previously settled synthetic Free account without allocating or dispatching",async()=>{
  const url=new URL(process.env.DATABASE_URL??""),userId="zoebuild-free-v1-acceptance";
  if(!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");
  const db=getPrismaClient();try{
   const [identity]=await db.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});
   const user=await db.user.findUniqueOrThrow({where:{id:userId}});expect(user.email).toBe("zoebuild-free-v1@example.invalid");
   const count=await db.aiCreditLedgerEntry.count({where:{userId}});
   const reservations=await db.aiCreditReservation.count({where:{userId}});expect(reservations).toBe(1);
   const status=await readBuilderFreeMonth({client:db,userId});expect(status).toMatchObject({kind:"active",availableUnits:"49995",storageBytes:"1073741824"});
   expect(await db.aiCreditLedgerEntry.count({where:{userId}})).toBe(count);expect(await db.aiCreditReservation.count({where:{userId}})).toBe(reservations);
   console.log("V1_FREE_PRESENTATION="+JSON.stringify(status));console.log("V1_FREE_PRESENTATION_READBACK=PASS");
  }finally{await db.$disconnect();}
 },30000);
});
