import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
const mocks=vi.hoisted(()=>({project:vi.fn(),provider:vi.fn(),connection:vi.fn(),binding:vi.fn(),lock:vi.fn(),transaction:vi.fn(),execute:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:mocks.project},commerceProviderConnection:{findUnique:mocks.connection},connectorProjectBinding:{findFirst:mocks.binding},$queryRaw:mocks.lock,$transaction:mocks.transaction}}));
// Mock the database boundary, not the authority policy. Copies emulate
// separate processes reading and claiming the same persisted grant row.
vi.mock("./candidateCommerceGrantStore",()=>{
 const rows=new Map<string,any>();let serial=0;
 const key=(scope:unknown)=>JSON.stringify(scope);
 const get=(scope:unknown)=>{const row=rows.get(key(scope));return row&&row.expires>Date.now()?row:null;};
 return {
  createCandidateGrant:async(scope:unknown,ownerId:string,binding:string,productRequired:boolean)=>{const id=key(scope);if(get(scope))throw Error("duplicate");const row={id,nonce:String(++serial),ownerId,binding,productRequired,expires:Date.now()+900000,requests:0,reads:0,successfulReads:0,observedMethods:{},images:[],busyToken:null};rows.set(id,row);return structuredClone(row);},
  readCandidateGrant:async(scope:unknown)=>structuredClone(get(scope)),
  claimCandidateGrant:async(scope:unknown,read:boolean)=>{const row=get(scope);if(!row||row.busyToken||row.requests>=160||(read&&row.reads>=40))return null;row.requests++;if(read)row.reads++;row.busyToken=String(++serial);return structuredClone(row);},
  finishCandidateGrant:async(g:any,observed?:any)=>{const row=rows.get(g.id);if(!row||row.nonce!==g.nonce||row.busyToken!==g.busyToken||row.expires<=Date.now())return false;if(observed)Object.assign(row,structuredClone(observed));row.busyToken=null;return true;},
  closeCandidateGrant:async(g:any)=>{if(rows.get(g.id)?.nonce===g.nonce)rows.delete(g.id);},
  sameCandidateGrant:(a:any,b:any)=>!!a&&a.id===b.id&&a.nonce===b.nonce,
 };
});
vi.mock("./commerceProviderResolver",()=>({resolveCommerceProvider:mocks.provider}));
vi.mock("./commercePreviewOperations",()=>({executePreviewCommerce:mocks.execute}));
import {sharedShopifyTestFixture} from "./sharedShopifyTestFixture";
import {withCandidateCommerceGrant,resolveCandidateCommerceAuthority,parseCandidateCommerceRead,collectCandidateCommerceImages,candidateCommerceGrantCurrent,candidateCommerceEvidenceCurrent} from "./candidateCommerceAuthority";
const owner="merchant-a";
const scope={actorKey:"u:"+createHash("sha256").update(owner).digest("hex"),projectId:"project-a",sourceVersion:2,verificationId:"00000000-0000-4000-8000-000000000000",snapshotSha256:"b".repeat(64)};
const connection={storeId:"store-a",provider:"shopify",environment:"test",connection:{id:"connection-a",externalAccountRef:"binding-1",credentialsSecretRef:null,config:{}}};
const url="https://cdn.shopify.com/s/files/1/a.jpg?v=2";
const read=(method="products.list",input:Record<string,unknown>={})=>({kind:"commerce-read",bodyBase64:Buffer.from(JSON.stringify({method,input})).toString("base64")});
const call=(frame:unknown,change:Record<string,unknown>={})=>resolveCandidateCommerceAuthority({scope:{...scope,...change},frame});
beforeEach(()=>{
 const f=sharedShopifyTestFixture({projectId:scope.projectId,storeId:"store-a",connectionId:"connection-a",ownerId:owner,hostname:"shop.myshopify.com"});
 mocks.project.mockReset().mockResolvedValue(f.project);
 mocks.provider.mockReset().mockResolvedValue(connection);
 mocks.connection.mockReset().mockImplementation(f.findUnique);
 mocks.binding.mockReset().mockImplementation(f.findBinding);
 mocks.lock.mockReset().mockImplementation(f.client.$queryRaw);
 mocks.transaction.mockReset().mockImplementation(async(fn:any)=>fn({connectorProjectBinding:{findFirst:mocks.binding},$queryRaw:mocks.lock}));
 mocks.execute.mockReset().mockResolvedValue([{imageUrl:url,title:"actual provider product"}]);
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe("candidate-bound catalog and media authority",()=>{
 it("denies ungranted, cross-project, wrong-version, wrong-owner and wrong-snapshot reads",async()=>{
  expect(await call(read())).toBeNull();
  await withCandidateCommerceGrant(scope,owner,async()=>{
   for(const change of [{projectId:"project-b"},{sourceVersion:3},{actorKey:"u:"+"c".repeat(64)},{snapshotSha256:"c".repeat(64)},{verificationId:"00000000-0000-4000-8000-000000000001"}])expect(await call(read(),change)).toBeNull();
   expect(mocks.execute).not.toHaveBeenCalled();
   expect(await call(read())).toMatchObject({status:200,contentType:"application/json"});
   expect(mocks.execute).toHaveBeenCalledWith(scope.projectId,"products.list",{},null);
  });
  expect(await call(read())).toBeNull();
 });
 it("denies cart, checkout, Admin discovery and arbitrary provider fields",async()=>{
  await withCandidateCommerceGrant(scope,owner,async()=>{
   for(const frame of [read("cart.get",{cartId:"x"}),read("cart.add",{merchandiseId:"x",quantity:1}),read("checkout.begin",{cartId:"x"}),read("files.list"),read("products.list",{provider:"shopify"})])expect(await call(frame)).toBeNull();
   expect(mocks.execute).not.toHaveBeenCalled();
  });
 });
 it("authorizes media only after observed provider response and rejects SVG",async()=>{
  const fetchMock=vi.fn().mockImplementation(async()=>new Response(Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]),{status:200,headers:{"content-type":"image/png"}}));vi.stubGlobal("fetch",fetchMock);
  await withCandidateCommerceGrant(scope,owner,async()=>{
   expect(await call({kind:"commerce-image",url})).toBeNull();expect(fetchMock).not.toHaveBeenCalled();
   expect(await call(read())).not.toBeNull();
   expect(await call({kind:"commerce-image",url:url+"&other=1"})).toBeNull();
   expect(await call({kind:"commerce-image",url})).toMatchObject({contentType:"image/png"});
   expect(fetchMock).toHaveBeenCalledTimes(1);expect(fetchMock).toHaveBeenCalledWith(url,expect.objectContaining({redirect:"error",cache:"no-store"}));
   fetchMock.mockImplementation(async()=>new Response("<svg/>",{headers:{"content-type":"image/svg+xml"}}));expect(await call({kind:"commerce-image",url})).toBeNull();
  });
 });
 it("rechecks provider binding after the read and closes on revocation",async()=>{
  await expect(withCandidateCommerceGrant(scope,owner,async()=>{
   mocks.execute.mockImplementationOnce(async()=>{mocks.provider.mockResolvedValue({...connection,connection:{...connection.connection,id:"changed"}});return [];});
   expect(await call(read())).toBeNull();
  })).rejects.toThrow();
  expect(await call(read())).toBeNull();
 });
 it("expires grants and never treats descriptions as image grants",async()=>{
  let now=Date.now();vi.spyOn(Date,"now").mockImplementation(()=>now);
  await expect(withCandidateCommerceGrant(scope,owner,async()=>{now+=16*60_000;expect(await call(read())).toBeNull();})).rejects.toThrow();
  const images=new Set<string>();collectCandidateCommerceImages({description:url,fields:[{value:url}]},images);expect(images.size).toBe(0);
  expect(()=>parseCandidateCommerceRead(read("checkout.begin",{cartId:"x"}).bodyBase64)).toThrow();
 });
});


it("requires the exact current grant and successful read for durable hybrid completion",async()=>{
 expect(await candidateCommerceGrantCurrent(scope,owner)).toBe(false);
 await withCandidateCommerceGrant(scope,owner,async()=>{
  expect(await candidateCommerceGrantCurrent(scope,owner)).toBe(true);
  expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);
  expect(await candidateCommerceGrantCurrent(scope,"wrong",true)).toBe(false);
  expect(await call(read("products.page",{first:5}))).not.toBeNull();
  expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(true);
  expect(await candidateCommerceGrantCurrent({...scope,sourceVersion:3},owner,true)).toBe(false);
 });
 expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);
 await expect(withCandidateCommerceGrant(scope,owner,async()=>{
  await call(read());mocks.provider.mockResolvedValue({...connection,connection:{...connection.connection,id:"changed"}});
  expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);
 })).rejects.toThrow();
});

it("requires a real product read for a commerce-required candidate, not CMS or missing product evidence",async()=>{
 mocks.project.mockResolvedValue({id:scope.projectId,codeProject:{ownerId:owner},specification:{requirements:{commerce:true}}});
 const report=await withCandidateCommerceGrant(scope,owner,async()=>{
  mocks.execute.mockResolvedValueOnce({nodes:[],pageInfo:{hasNextPage:false,endCursor:null}});
  expect(await call(read("collections.list"))).not.toBeNull();expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);
  mocks.execute.mockResolvedValueOnce(null);expect(await call(read("collections.products",{handle:"missing"}))).not.toBeNull();expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);
  mocks.execute.mockResolvedValueOnce({nodes:[],pageInfo:{hasNextPage:false,endCursor:null}});expect(await call(read("products.page"))).not.toBeNull();expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(true);
 });expect(report.successfulReads).toBe(1);
});
it("allows a trusted proposal to require product reads even before commerce specification is persisted",async()=>{
 const report=await withCandidateCommerceGrant(scope,owner,async()=>{expect(await call(read("collections.list"))).not.toBeNull();expect(await candidateCommerceGrantCurrent(scope,owner,true)).toBe(false);}, {requireProducts:true});
 expect(report.successfulReads).toBe(0);
});

it("revalidates a short-lived receipt's exact persisted commerce binding without opening a browser grant",async()=>{
 const report=await withCandidateCommerceGrant(scope,owner,async()=>{expect(await call(read())).not.toBeNull();});
 expect(report.commerceEvidence).toEqual({bindingSha256:expect.stringMatching(/^[a-f0-9]{64}$/),productRequired:false});
 const next={...scope,verificationId:"00000000-0000-4000-8000-000000000001"};
 expect(await candidateCommerceEvidenceCurrent(next,owner,report.commerceEvidence,false)).toBe(true);
 expect(await call(read(),{verificationId:next.verificationId})).toBeNull();
 expect(await candidateCommerceEvidenceCurrent(next,owner,report.commerceEvidence,true)).toBe(false);
 expect(await candidateCommerceEvidenceCurrent(next,owner,{...report.commerceEvidence,unexpected:true},false)).toBe(false);
 mocks.connection.mockResolvedValue({id:"connection-a",status:"active",externalAccountRef:"different-binding",credentialsSecretRef:null,storefrontSecretRef:null});
 expect(await candidateCommerceEvidenceCurrent(next,owner,report.commerceEvidence,false)).toBe(false);
 mocks.connection.mockResolvedValue(null);
 expect(await candidateCommerceEvidenceCurrent(next,owner,report.commerceEvidence,false)).toBe(false);
 mocks.project.mockResolvedValue(null);
 expect(await candidateCommerceEvidenceCurrent(next,owner,report.commerceEvidence,false)).toBe(false);
});
it("does not retain qualifying commerce evidence without an authorized successful product read",async()=>{
 const result=await withCandidateCommerceGrant(scope,owner,async()=>{await call(read("collections.list"));},{requireProducts:true});
 expect(result.successfulReads).toBe(0);expect(result.commerceEvidence).toBeUndefined();
});
