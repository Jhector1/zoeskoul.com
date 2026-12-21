import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {isQuickSupportAdmin,isQuickSupportEditablePath,assertQuickSupportActor} from "./quickSupport";
import type {PrismaClient} from "@zoeskoul/db";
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
  it("permits presentation files, not credentials, runtime or install controls",()=>{
    expect(isQuickSupportEditablePath("src/components/Header.tsx")).toBe(true);
    expect(isQuickSupportEditablePath("src/routes/index.tsx")).toBe(true);
    expect(isQuickSupportEditablePath("src/styles.css")).toBe(true);
    for(const path of ["package.json","src/server/db.ts","src/routes/api.health.ts","src/routes/auth.tsx","src/lib/database.ts","src/router.tsx","src/routes/../secret.tsx"])expect(isQuickSupportEditablePath(path)).toBe(false);
  });
});
