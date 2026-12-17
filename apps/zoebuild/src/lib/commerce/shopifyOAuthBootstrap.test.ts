import {beforeEach,describe,it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const mocks=vi.hoisted(()=>({session:vi.fn(),project:vi.fn(),reader:vi.fn()}));
vi.mock("server-only",()=>({}));
const shared=vi.hoisted(()=>vi.fn());
vi.mock("./shopifySharedCommerceBinding",()=>({requireSharedShopifyCommerceBinding:shared}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:mocks.session}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:mocks.reader}));
vi.mock("@zoeskoul/build-application",()=>({getBuildProjectCommand:mocks.project,parseProjectSpecification:(v:unknown)=>v}));
import {ensureShopifyOAuthOwnedStore,requireShopifyOAuthOwnedProject,requireShopifyOAuthOwnedStore} from "./shopifyOAuthRouteAccess";
import {boundShopifyPreviewRouting} from "./shopifyBoundPreviewRouting";
import {canConnectShopify,hasReactCommerceCapability} from "@/lib/build/reactCommerceCapability";
import {SHOPIFY_PREVIEW_CAPABILITIES} from "./shopifyPreviewRouting";
const project={stackId:"tanstack-start-v1",status:"draft",specification:{stackId:"tanstack-start-v1",requirements:{commerce:false}},codeProject:{title:"Website",currentVersion:1}};
const request=new Request("https://editor.example.com/");
function fixture(){
 type Store={id:string;status:string};
 let store:Store|null=null;
 const tx={buildProject:{findFirst:vi.fn(async()=>project as typeof project|null)},commerceStore:{findUnique:vi.fn(async()=>store),createMany:vi.fn(async()=>{store={id:"store",status:"draft"};return {count:1};})}};
 const db={...tx,$transaction:vi.fn(async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx))};
 return {db:db as unknown as PrismaClient,tx,setStore:(v:Store|null)=>{store=v;}};
}
beforeEach(()=>{vi.resetAllMocks();mocks.session.mockResolvedValue({userId:"owner"});mocks.project.mockResolvedValue(project);});
describe("Shopify OAuth bootstrap",()=>{
 it("opts into private initial workspace reads only for explicit test onboarding",async()=>{
   const f=fixture();
   mocks.reader.mockImplementation((_client,options)=>({allowUncommitted:options?.allowUncommitted===true}));
   mocks.project.mockImplementation(async ({reader})=>reader.allowUncommitted?{...project,sourceVersion:0}:null);
   await expect(requireShopifyOAuthOwnedProject(f.db,request,"project","test")).resolves.toMatchObject({project:{sourceVersion:0}});
   await expect(requireShopifyOAuthOwnedProject(f.db,request,"project","live")).rejects.toMatchObject({status:404});
   await expect(requireShopifyOAuthOwnedProject(f.db,request,"project")).rejects.toMatchObject({status:404});
   f.setStore({id:"store",status:"draft"});
   await expect(requireShopifyOAuthOwnedStore(f.db,request,"project","test")).resolves.toBe("store");
   await expect(requireShopifyOAuthOwnedStore(f.db,request,"project")).rejects.toMatchObject({status:404});
   expect(f.tx.commerceStore.createMany).not.toHaveBeenCalled();
 });
 it("never enables live OAuth from an uncommitted commerce specification",async()=>{
   const f=fixture(); f.setStore({id:"store",status:"draft"});
   f.tx.buildProject.findFirst.mockResolvedValueOnce({...project,codeProject:{title:"Website",currentVersion:0},specification:{...project.specification,requirements:{commerce:true},commerce:{storefrontRuntime:"tanstack-start"}}} as typeof project);
   await expect(ensureShopifyOAuthOwnedStore(f.db,{userId:"owner",buildProjectId:"project",environment:"live"})).rejects.toMatchObject({status:409});
   expect(f.tx.commerceStore.createMany).not.toHaveBeenCalled();
 });
 it("allows an eligible non-commerce project without enabling native commerce",async()=>{expect(canConnectShopify(project)).toBe(true);expect(hasReactCommerceCapability(project)).toBe(false);const f=fixture();expect((await requireShopifyOAuthOwnedProject(f.db,request,"project")).userId).toBe("owner");await expect(requireShopifyOAuthOwnedStore(f.db,request,"project")).rejects.toMatchObject({status:404});expect(f.tx.commerceStore.createMany).not.toHaveBeenCalled();});
 it("creates only the draft orchestration row on explicit test start and reuses it",async()=>{const f=fixture(),input={userId:"owner",buildProjectId:"project",environment:"test" as const};expect(await ensureShopifyOAuthOwnedStore(f.db,input)).toBe("store");expect(await ensureShopifyOAuthOwnedStore(f.db,input)).toBe("store");expect(f.tx.commerceStore.createMany).toHaveBeenCalledExactlyOnceWith({data:[{buildProjectId:"project",status:"draft",name:"Website",defaultCurrency:"USD"}],skipDuplicates:true});expect(f.tx.buildProject.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:"project",status:{not:"archived"},codeProject:{ownerId:"owner",archivedAt:null}}}));});
 it("rejects unauthenticated, foreign, archived and unsupported projects",async()=>{const f=fixture();mocks.session.mockResolvedValueOnce({userId:null});await expect(requireShopifyOAuthOwnedProject(f.db,request,"project")).rejects.toMatchObject({status:401});for(const p of [null,{...project,status:"archived"},{...project,stackId:"react-vite-v1"}]){mocks.project.mockResolvedValueOnce(p);await expect(requireShopifyOAuthOwnedProject(f.db,request,"project")).rejects.toMatchObject({status:404});}f.tx.buildProject.findFirst.mockResolvedValueOnce(null);await expect(ensureShopifyOAuthOwnedStore(f.db,{userId:"owner",buildProjectId:"project",environment:"test"})).rejects.toMatchObject({status:404});expect(f.tx.commerceStore.createMany).not.toHaveBeenCalled();});
 it("cannot create a live store or revive suspended state",async()=>{const f=fixture(),input={userId:"owner",buildProjectId:"project",environment:"live" as const};await expect(ensureShopifyOAuthOwnedStore(f.db,input)).rejects.toMatchObject({status:409});f.setStore({id:"store",status:"draft"});await expect(ensureShopifyOAuthOwnedStore(f.db,input)).rejects.toMatchObject({status:409});f.setStore({id:"store",status:"suspended"});await expect(ensureShopifyOAuthOwnedStore(f.db,{...input,environment:"test"})).rejects.toMatchObject({status:404});await expect(requireShopifyOAuthOwnedStore(f.db,request,"project")).rejects.toMatchObject({status:404});expect(f.tx.commerceStore.createMany).not.toHaveBeenCalled();});
});
describe("bound Shopify preview",()=>{
 it("requires the same shared test binding and every route",async()=>{
 const connection={id:"conn",storeId:"store",environment:"test",provider:"shopify",status:"active",externalAccountRef:"binding",credentialsSecretRef:null,storefrontSecretRef:null};
 const routes=()=>SHOPIFY_PREVIEW_CAPABILITIES.map(capability=>({capability,provider:"shopify",connectionId:"conn",connection:{...connection}}));
 const valid={id:"store",status:"draft",providerRoutes:routes()};
 const findUnique=vi.fn(async()=>valid as typeof valid|null),db={commerceStore:{findUnique}} as unknown as PrismaClient;
 shared.mockResolvedValue({bindingId:"binding"});
 expect(await boundShopifyPreviewRouting(db,"project")).toBe(true);
 shared.mockResolvedValueOnce({bindingId:"other"});expect(await boundShopifyPreviewRouting(db,"project")).toBe(false);
 shared.mockRejectedValueOnce(Error("revoked"));expect(await boundShopifyPreviewRouting(db,"project")).toBe(false);
 expect(await boundShopifyPreviewRouting(db,"project",{storeId:"store",connectionId:"other"})).toBe(false);
 for(const row of [null,{...valid,status:"suspended"},{...valid,providerRoutes:routes().slice(1)},{...valid,providerRoutes:[...routes(),routes()[0]!]},{...valid,providerRoutes:routes().map(r=>({...r,connection:{...r.connection,credentialsSecretRef:"old-project-secret" as unknown as null}}))},{...valid,providerRoutes:routes().map(r=>({...r,connection:{...r.connection,environment:"live"}}))},{...valid,providerRoutes:routes().map(r=>({...r,connection:{...r.connection,storeId:"foreign"}}))}]){findUnique.mockResolvedValueOnce(row);expect(await boundShopifyPreviewRouting(db,"project")).toBe(false);}
 });
});
