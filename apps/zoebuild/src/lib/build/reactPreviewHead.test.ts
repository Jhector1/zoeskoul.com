import {beforeEach,describe,expect,it,vi} from "vitest";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requireOwnedReactPreviewHead} from "./reactPreviewServer";
import {parseProjectSpecification} from "@zoeskoul/build-application";
vi.mock("server-only",()=>({}));
const shared=vi.hoisted(()=>vi.fn());
vi.mock("../commerce/shopifySharedCommerceBinding",()=>({requireSharedShopifyCommerceBinding:shared}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:vi.fn()},commerceStore:{findUnique:vi.fn()}}}));
vi.mock("@zoeskoul/build-application",()=>({
 BuildAccessError:class BuildAccessError extends Error{code="BUILD_AUTH_REQUIRED";},
 assertAuthenticatedBuildUser:(access:{userId:string|null})=>{if(!access.userId)throw Error("unauthenticated");return access.userId;},
 parseProjectSpecification:vi.fn(),
}));
vi.mock("@zoeskoul/build-preparation",()=>({}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>{throw Error("Full workspace read forbidden");}}));
vi.mock("./buildWorkspaceMutation",()=>({}));
vi.mock("./previewSourceIdentity",()=>({}));
const args={access:{userId:"owner",entitlements:[]},buildProjectId:"project"};
beforeEach(()=>{vi.resetAllMocks();vi.mocked(parseProjectSpecification).mockReturnValue({stackId:"tanstack-start-v1"} as never);vi.mocked(prisma.buildProject.findFirst).mockResolvedValue({stackId:"tanstack-start-v1",specification:{},codeProject:{currentVersion:60}} as never);});
describe("metadata-only preview head",()=>{
 it("reads only owner-scoped current version and stack, not workspace",async()=>{
   expect(await requireOwnedReactPreviewHead(args)).toEqual({sourceVersion:60,commerceEnabled:false});
   expect(prisma.commerceStore.findUnique).not.toHaveBeenCalled();
   expect(prisma.buildProject.findFirst).toHaveBeenCalledWith({where:{id:"project",status:{not:"archived"},codeProject:{ownerId:"owner",archivedAt:null}},select:{stackId:true,specification:true,codeProject:{select:{currentVersion:true}}}});
 });
 it("reports the exact saved commerce capability",async()=>{
   vi.mocked(parseProjectSpecification).mockReturnValueOnce({stackId:"tanstack-start-v1",requirements:{commerce:true},commerce:{storefrontRuntime:"tanstack-start"}} as never);
   expect(await requireOwnedReactPreviewHead(args)).toEqual({sourceVersion:60,commerceEnabled:true});
 });
 it("admits only fully bound Shopify preview routing on a non-commerce saved source",async()=>{
   const connection={id:"conn",storeId:"store",environment:"test",provider:"shopify",status:"active",externalAccountRef:"binding",credentialsSecretRef:null,storefrontSecretRef:null};
   const providerRoutes=["catalog","inventory","cart","orders","checkout","payments"].map(capability=>({capability,provider:"shopify",connectionId:"conn",connection}));
   vi.mocked(prisma.commerceStore.findUnique).mockResolvedValue({id:"store",status:"draft",providerRoutes} as never);
   shared.mockResolvedValue({bindingId:"binding"});
   expect(await requireOwnedReactPreviewHead({...args,shopifyPreview:true})).toEqual({sourceVersion:60,commerceEnabled:true});
   shared.mockRejectedValueOnce(Error("revoked"));
   expect(await requireOwnedReactPreviewHead({...args,shopifyPreview:true})).toEqual({sourceVersion:60,commerceEnabled:false});
   providerRoutes.pop();
   expect(await requireOwnedReactPreviewHead({...args,shopifyPreview:true})).toEqual({sourceVersion:60,commerceEnabled:false});
 });
 it("rejects missing or archived ownership, unsupported stack and invalid version",async()=>{
   vi.mocked(prisma.buildProject.findFirst).mockResolvedValueOnce(null);
   await expect(requireOwnedReactPreviewHead(args)).rejects.toMatchObject({status:404});
   vi.mocked(parseProjectSpecification).mockReturnValueOnce({stackId:"other"} as never);
   await expect(requireOwnedReactPreviewHead(args)).rejects.toMatchObject({status:409});
   vi.mocked(prisma.buildProject.findFirst).mockResolvedValueOnce({stackId:"tanstack-start-v1",specification:{},codeProject:{currentVersion:0}} as never);
   await expect(requireOwnedReactPreviewHead(args)).rejects.toMatchObject({status:409});
 });
});
