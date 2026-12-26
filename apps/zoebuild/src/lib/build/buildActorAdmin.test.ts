import {readFileSync} from "node:fs";
import {describe,expect,it,vi} from "vitest";
import type {Prisma} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
import {isBuildActorAdmin} from "./buildActorAdmin";

const db=(findUnique:ReturnType<typeof vi.fn>)=>({user:{findUnique}} as unknown as Pick<Prisma.TransactionClient,"user">);
const owner={userId:"customer"};
const source=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");

describe("canonical ZoeBuild actor administrator role",()=>{
  it("requires a current admin role, not a paid or ordinary account",async()=>{
    const lookup=vi.fn().mockResolvedValueOnce({roles:["student"]}).mockResolvedValueOnce({roles:["admin","student"]}).mockResolvedValueOnce(null);
    expect(await isBuildActorAdmin(db(lookup),owner)).toBe(false);
    expect(await isBuildActorAdmin(db(lookup),owner)).toBe(true);
    expect(await isBuildActorAdmin(db(lookup),owner)).toBe(false);
    expect(lookup).toHaveBeenCalledWith({where:{id:"customer"},select:{roles:true}});
  });
  it("requires an authenticated subject and never queries an empty actor",async()=>{
    const lookup=vi.fn();
    expect(await isBuildActorAdmin(db(lookup),{userId:null,supportActor:{userId:"admin"}})).toBe(false);
    expect(await isBuildActorAdmin(db(lookup),{...owner,supportActor:{userId:" "}})).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
  it("checks the authenticated support actor rather than the customer role",async()=>{
    const lookup=vi.fn().mockResolvedValueOnce({roles:["admin"]}).mockResolvedValueOnce({roles:["student"]});
    const access={...owner,supportActor:{userId:"operator"}};
    expect(await isBuildActorAdmin(db(lookup),access)).toBe(true);
    expect(await isBuildActorAdmin(db(lookup),access)).toBe(false);
    expect(lookup).toHaveBeenCalledWith({where:{id:"operator"},select:{roles:true}});
  });
  it("propagates role authority errors instead of granting access",async()=>{
    await expect(isBuildActorAdmin(db(vi.fn().mockRejectedValue(new Error("unavailable"))),owner)).rejects.toThrow("unavailable");
  });
});

describe("admin ZIP import boundary",()=>{
  it("gates the server-rendered button without changing ordinary project creation",()=>{
    const page=source("../../app/[locale]/projects/page.tsx");
    expect(page).toContain("const canImportZip=await isBuildActorAdmin(prisma,access).catch(()=>false)");
    expect(page).toContain("{canImportZip?<QuickZipImport locale={locale}/>:null}");
    expect(page).toContain("<CreateBuildProjectClient />");
  });
  it("checks role before rate limits, ZIP reading or writes, and rechecks before saving",()=>{
    const route=source("../../app/api/build/projects/import/route.ts");
    const markers=["if (!enforceBuildMutationOrigin(req))","loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})","assertCanCreateBuildProject(access)","if(!await isBuildActorAdmin(prisma,access))throw new BuildAccessError(\"BUILD_ACCESS_DENIED\"","await rateLimit(","await readBoundedImportBody(req)","await prisma.$transaction(","if(access.supportActor)await assertQuickSupportActor(tx,access.supportActor)","if(!await isBuildActorAdmin(tx,access))throw new BuildAccessError(\"BUILD_ACCESS_DENIED\"","await saveCodeProjectInTransaction(tx"].map(x=>route.indexOf(x));
    expect(markers.every((n,i)=>n>=0&&(i===0||n>markers[i-1]!))).toBe(true);
    expect(route).toContain('error.code==="BUILD_AUTH_REQUIRED"?401:403');
  });
});
