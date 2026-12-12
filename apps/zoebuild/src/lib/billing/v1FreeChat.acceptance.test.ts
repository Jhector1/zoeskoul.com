import {describe,it,expect,vi} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {executeV1FreeChat,freeChatOperationKey} from "./v1FreeChat";
import {fundBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
vi.mock("server-only",()=>({}));
const enabled=process.env.ZOEBUILD_V1_FREE_CHAT_ACCEPTANCE==="ONE_REAL_FAST_CHAT";
describe.runIf(enabled)("V1 real local Free chat",()=>{
 it("consumes only monthly Free funding and restores one settled result on replay",async()=>{
  const userId=process.env.ZOEBUILD_V1_FREE_TEST_USER_ID??"";
  if(!userId.trim())throw Error("V1_FREE_CHAT_IDENTITY_REQUIRED");
  const client=getPrismaClient();
  try{
   const [identity]=await client.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});
   const operationId="4d677989-2a11-4ec2-a7cc-3dbe85342a1e";
   const idempotencyKey=freeChatOperationKey(userId,operationId);
   if(await client.aiCreditReservation.count({where:{userId}})!==0)throw Error("FREE_TEST_ACCOUNT_ALREADY_ATTEMPTED_NO_RETRY");
   const before=await fundBuilderFreeMonth({client,userId});
   expect(before.availableUnits).toBe("50000");
   expect(before.storageBytes).toBe("1073741824");
   const args={client,userId,operationId,prompt:"In one short sentence, explain what HTML is."};
   const answer=await executeV1FreeChat(args);
   expect(answer.model).toBe("gpt-6-luna");expect(answer.text.length).toBeGreaterThan(0);
   const reservation=await client.aiCreditReservation.findUniqueOrThrow({where:{idempotencyKey},include:{allocations:{include:{lot:true}},providerRequest:true}});
   expect(reservation.status).toBe("settled");expect(reservation.settledUnits).toBeGreaterThan(0n);
   expect(reservation.allocations).toHaveLength(1);expect(reservation.allocations[0]?.lot.kind).toBe("free_monthly");
   expect(reservation.providerRequest?.receiptRecordedAt).not.toBeNull();
   expect(BigInt(answer.availableUnits)).toBe(50000n-reservation.settledUnits);
   const ledgerCount=await client.aiCreditLedgerEntry.count({where:{userId}});
   const replay=await executeV1FreeChat(args);
   expect(replay).toEqual(answer);
   expect(await client.aiCreditLedgerEntry.count({where:{userId}})).toBe(ledgerCount);
   expect(await client.aiCreditReservation.count({where:{userId}})).toBe(1);
   console.log("V1_FREE_CHAT_LEDGER="+JSON.stringify({model:answer.model,beforeUnits:before.availableUnits,afterUnits:answer.availableUnits,deductedUnits:reservation.settledUnits.toString(),providerCostUsdNano:reservation.actualCostUsdNano,storageBytes:answer.storageBytes,replayedWithoutNewReservation:true}));
   console.log("V1_REAL_FREE_CHAT=PASS");
  }finally{await client.$disconnect();}
 },120000);
});
