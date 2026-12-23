import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {isQuickSupportAdmin,isQuickSupportEditablePath,assertQuickSupportActor,customerFundedSupportMediaEnabled,recordCustomerFundedSupportMedia,readDurableSupportActor} from "./quickSupport";
import type {PrismaClient,Prisma} from "@zoeskoul/db";
const db=(roles:string[])=>({user:{findUnique:async()=>({roles})}} as unknown as PrismaClient);
describe("quick support authorization",()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it("fails closed without an allowlist and requires canonical admin role",async()=>{
    vi.stubEnv("ZOEBUILD_SUPPORT_ADMIN_IDS","");
    expect(await isQuickSupportAdmin(db(["admin"]),"admin1")).toBe(false);
    vi.stubEnv("ZOEBUILD_SUPPORT_ADMIN_IDS","admin1");
    expect(await isQuickSupportAdmin(db(["student"]),"admin1")).toBe(false);
    expect(await isQuickSupportAdmin(db(["admin"]),"other")).toBe(false);
    expect(await isQuickSupportAdmin(db(["admin"]),"admin1")).toBe(true);
    await expect(assertQuickSupportActor(db(["admin"]),{userId:"admin1",reason:""})).rejects.toThrow("SUPPORT_ACCESS_DENIED");
  });
  it("keeps the new funding policy explicitly off by default",()=>{
    expect(customerFundedSupportMediaEnabled({})).toBe(false);
    expect(customerFundedSupportMediaEnabled({ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING:"true"})).toBe(false);
    expect(customerFundedSupportMediaEnabled({ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING:"1"})).toBe(true);
  });
  it("requires an exact active delegated actor for a customer-credit audit",async()=>{
    const actor={userId:"admin",targetId:"customer",sessionHash:"ab".repeat(32),reason:"approved customer support"};
    const execute=vi.fn().mockResolvedValue(1);
    const client={$executeRaw:execute} as unknown as Pick<Prisma.TransactionClient,"$executeRaw">;
    const input={kind:"image",jobId:"job",reservationId:"hold"} as const;
    await recordCustomerFundedSupportMedia(client,actor,input);
    expect(execute.mock.calls[0]).toContain("customer-credit media image job=job reservation=hold");
    expect(execute.mock.calls[0]).toContain(actor.sessionHash);
    execute.mockResolvedValueOnce(0);
    await expect(recordCustomerFundedSupportMedia(client,actor,input)).rejects.toThrow("SUPPORT_ACCESS_DENIED");
    await expect(recordCustomerFundedSupportMedia(client,{...actor,sessionHash:undefined},input)).rejects.toThrow("SUPPORT_ACCESS_DENIED");
  });
  it("does not reconstruct an absent or foreign support actor",async()=>{
    const query=vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{actorId:"admin",targetId:"foreign",reason:"support"}]);
    const client={user:{},$queryRaw:query} as unknown as PrismaClient;
    expect(await readDurableSupportActor(client,"customer","ab".repeat(32))).toBeUndefined();
    await expect(readDurableSupportActor(client,"customer","ab".repeat(32))).rejects.toThrow("SUPPORT_ACCESS_DENIED");
  });
  it("permits presentation files, not credentials, runtime or install controls",()=>{
    expect(isQuickSupportEditablePath("src/components/Header.tsx")).toBe(true);
    expect(isQuickSupportEditablePath("src/routes/index.tsx")).toBe(true);
    expect(isQuickSupportEditablePath("src/styles.css")).toBe(true);
    for(const path of ["package.json","src/server/db.ts","src/routes/api.health.ts","src/routes/auth.tsx","src/lib/database.ts","src/router.tsx","src/routes/../secret.tsx"])expect(isQuickSupportEditablePath(path)).toBe(false);
  });
});
