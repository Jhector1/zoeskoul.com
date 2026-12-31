import {it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {reconcilePendingDomain} from "./hostedCustomDomain";
vi.mock("server-only",()=>({}));

function fixture(winner:boolean){
 const row={hostname:"www.example.com",providerHostnameId:null,buildProjectId:"site",
  operationId:"old",ownerId:"owner",updatedAt:new Date(0)};
 const updateMany=vi.fn().mockResolvedValue({count:winner?1:0});
 const client={buildCustomDomain:{findFirst:vi.fn(async()=>row),updateMany,findUniqueOrThrow:vi.fn(async()=>row)}};
 const provider={find:vi.fn(async()=>null),create:vi.fn(),remove:vi.fn(),read:vi.fn()};
 return {client:client as unknown as PrismaClient,provider,updateMany};
}
it("does no provider work when another claimant or the owner wins",async()=>{
 const f=fixture(false);
 await reconcilePendingDomain(f.client,f.provider);
 expect(f.updateMany.mock.calls[0][0].where).toMatchObject({updatedAt:new Date(0),operationId:"old",ownerId:"owner",
  buildProject:{codeProject:{ownerId:"owner",archivedAt:null}}});
 expect(f.provider.find).not.toHaveBeenCalled();
});
it("resolves an unknown create outcome by lookup and never recreates or deletes",async()=>{
 const f=fixture(true);
 await reconcilePendingDomain(f.client,f.provider);
 expect(f.provider.find).toHaveBeenCalledWith("www.example.com");
 expect(f.updateMany.mock.calls[1][0]).toMatchObject({where:{operationId:"old",removedAt:null},
  data:{providerStatus:"missing",sslStatus:"missing",operationStatus:"failed"}});
 expect(f.provider.create).not.toHaveBeenCalled();
 expect(f.provider.remove).not.toHaveBeenCalled();
});
it("cannot overwrite a concurrent domain operation after a provider read",async()=>{
 const f=fixture(true);
 f.updateMany.mockResolvedValueOnce({count:1}).mockResolvedValueOnce({count:0});
 await expect(reconcilePendingDomain(f.client,f.provider)).rejects.toThrow("CUSTOM_DOMAIN_CONFLICT");
 expect(f.updateMany).toHaveBeenCalledTimes(2);
});
