import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import sharp from "sharp";
const f=vi.hoisted(()=>({generate:vi.fn(),optimize:vi.fn(),auth:vi.fn(),start:vi.fn(),quote:vi.fn(),settleQuote:vi.fn(),guard:vi.fn(),creditMode:vi.fn(),owner:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaProject:f.auth}));
vi.mock("./zoeProjectImageGeneration",()=>({generateZoeProjectImage:f.generate}));
vi.mock("./zoeMediaOptimizationServer",()=>({ensureZoePrivateMediaVariant:f.optimize}));
vi.mock("./prismaBuildMediaOptimizationClaims",()=>({requireLocalMediaOptimizationDatabase:f.guard}));
vi.mock("./managedBinaryPrismaPolicy",()=>({managedBinaryCatalogWritesEnabled:()=>true,managedBinaryWriteLane:()=>"general"}));
vi.mock("./v1LocalCreditMediaAdmission",()=>({authorizeLocalCreditMedia:f.auth,authorizeLocalCreditMediaStart:f.start,localCreditMediaMode:f.creditMode,localCreditMediaOwner:f.owner,localCreditMediaProviderConfigured:()=>true}));
vi.mock("./reviewedMediaPricing",()=>({resolveReviewedMediaQuote:f.quote,resolveReviewedImageSettlementQuote:f.settleQuote,mediaPricingShape:(request:unknown)=>request}));
import {agentImageRequest,createZoeAgentImagePort,createZoeAgentExistingImageOptimizer,localAgentImageOptimizer} from "./zoeAgentImageExecution";
const platformDescriptor=Object.getOwnPropertyDescriptor(process,"platform")!;
const requestId="a1234567-1234-4234-8234-123456789abc",assetId=`asset_${requestId.replaceAll("-","")}`;
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const intent={requestId,prompt:"A red silk dress",aspectRatio:"2:3" as const,usage:"image-card" as const};
const ready={id:requestId,assetId,state:"completed"};
const checkExecution=vi.fn(async()=>{});
const input={req:new Request("https://test.invalid/edit",{method:"POST"}),userId:scope.ownerId,buildProjectId:scope.buildProjectId,restored:false,checkExecution};
beforeEach(()=>{
  vi.resetAllMocks();Object.defineProperty(process,"platform",{...platformDescriptor,value:"darwin"});
  for(const key of ["ZOEBUILD_AGENT_MEDIA_GENERATION_ENABLED","ZOEBUILD_AGENT_MEDIA_REUSE_ENABLED","ZOEBUILD_MEDIA_OPTIMIZATION_PILOT"])vi.stubEnv(key,"1");
  vi.stubEnv("NODE_ENV","development");vi.stubEnv("ZOEBUILD_MEDIA_PILOT_OWNER_ID",scope.ownerId);
  f.creditMode.mockReturnValue(true);f.owner.mockReturnValue("paid");f.auth.mockResolvedValue({userId:scope.ownerId});f.start.mockResolvedValue(undefined);f.quote.mockReturnValue({pricingVersionId:"review"});f.settleQuote.mockReturnValue({});f.guard.mockResolvedValue(undefined);checkExecution.mockResolvedValue(undefined);
  f.generate.mockResolvedValue(ready);f.optimize.mockResolvedValue({state:"ready",variant:{sourceAssetId:assetId,profileId:"image-card-v1",sha256:"a".repeat(64)}});
});
afterEach(()=>{Object.defineProperty(process,"platform",platformDescriptor);vi.unstubAllEnvs();});
describe("canonical agent image composition",()=>{
  it("does not expose new paid tools before every exact quote and settlement rate is reviewed",async()=>{
    f.settleQuote.mockImplementationOnce(()=>{throw Error("unreviewed");});expect(await createZoeAgentImagePort(input)).toBeUndefined();expect(f.generate).not.toHaveBeenCalled();expect(f.optimize).not.toHaveBeenCalled();
    f.settleQuote.mockReturnValue({});expect(await createZoeAgentImagePort(input)).toBeTypeOf("function");expect(f.quote).toHaveBeenCalledTimes(4);expect(f.settleQuote).toHaveBeenCalledTimes(4);
  });
  it("uses the original identity on resume and never optimizes an unresolved image",async()=>{
    f.generate.mockResolvedValueOnce({...ready,state:"uncertain"});const port=await createZoeAgentImagePort(input);expect(await port!(intent)).toEqual({state:"paused"});expect(f.optimize).not.toHaveBeenCalled();
    const resumed=await createZoeAgentImagePort({...input,restored:true});expect(await resumed!(intent)).toEqual({state:"ready",assetId,reference:`__zoebuild_media/v1/${assetId}/image-card-v1/${"a".repeat(64)}.webp`});
    expect(f.generate).toHaveBeenCalledTimes(2);for(const call of f.generate.mock.calls)expect(await call[2]()).toEqual(agentImageRequest(intent));expect(f.optimize).toHaveBeenCalledTimes(1);
  });
  it("refuses operator funding, foreign ownership, and stopped execution",async()=>{
    f.start.mockRejectedValueOnce(Error("unfunded"));expect(await createZoeAgentImagePort(input)).toBeUndefined();f.auth.mockResolvedValue({userId:"foreign"});expect(await createZoeAgentImagePort(input)).toBeUndefined();f.auth.mockResolvedValue({userId:scope.ownerId});const port=await createZoeAgentImagePort(input);checkExecution.mockRejectedValue(Error("stopped"));await expect(port!(intent)).rejects.toThrow("stopped");expect(f.generate).not.toHaveBeenCalled();
  });
  it("preserves the pending image when derivative capacity is unavailable or the receipt differs",async()=>{
    const port=await createZoeAgentImagePort(input);f.optimize.mockResolvedValueOnce({state:"reserved_or_blocked"});expect(await port!(intent)).toEqual({state:"paused"});f.generate.mockResolvedValueOnce({...ready,assetId:"asset_wrong"});expect(await port!(intent)).toEqual({state:"paused"});expect(f.optimize).toHaveBeenCalledTimes(1);
  });
});
describe("local image codec through the shared optimization contract",()=>{
  it("produces verified bounded card and hero WebP assets and refuses tampered input",async()=>{
    // Uncompressed fixture makes the strict smaller-than-original invariant deterministic.
    const bytes=await sharp({create:{width:1800,height:1200,channels:3,background:"#234567"}}).png({compressionLevel:0}).toBuffer();const sha256=createHash("sha256").update(bytes).digest("hex");
    const source:Parameters<typeof localAgentImageOptimizer.optimize>[0]["source"]={id:assetId,scope,kind:"image",origin:"generated",visibility:"private",state:"ready",sha256,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,mimeType:"image/png",byteLength:bytes.length,width:1800,height:1200,durationMs:null,altText:null,providerId:"openai",modelId:"fixture-model"};
    for(const profileId of ["image-card-v1","image-hero-v1"] as const){const output=await localAgentImageOptimizer.optimize({scope,source,bytes,profileId});const meta=await sharp(output.bytes).metadata();expect(meta.format).toBe("webp");expect(meta.width).toBe(profileId==="image-card-v1"?800:1600);expect(output.bytes.length).toBeLessThan(bytes.length);expect(output.sha256).toBe(createHash("sha256").update(output.bytes).digest("hex"));}
    const bad=Buffer.from(bytes);bad[bad.length-1]^=1;await expect(localAgentImageOptimizer.optimize({scope,source,bytes:bad,profileId:"image-card-v1"})).rejects.toThrow("AGENT_MEDIA_OPTIMIZATION_SOURCE_INVALID");
  },30000);
});

it("optimizes only the exact existing metered image identity without new generation",async()=>{
  const port=await createZoeAgentExistingImageOptimizer(input);expect(port).toBeDefined();
  expect(await port!(assetId,"image-card")).toBe(true);
  expect(f.optimize).toHaveBeenCalledWith(expect.objectContaining({userId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId,profileId:"image-card-v1",provider:localAgentImageOptimizer,creditImage:{request:input.req,requestId,checkExecution,reuseExisting:true}}));
  expect(await port!("asset_"+"a".repeat(32),"image-card")).toBe(false);
  expect(await port!("https://example.invalid/image.png","image-card")).toBe(false);
  f.optimize.mockResolvedValueOnce({state:"reserved_or_blocked"});expect(await port!(assetId,"image-hero")).toBe(false);
  f.auth.mockResolvedValueOnce({userId:"foreign"});expect(await port!(assetId,"image-card")).toBe(false);
  expect(f.optimize).toHaveBeenCalledTimes(2);expect(f.generate).not.toHaveBeenCalled();expect(f.quote).not.toHaveBeenCalled();expect(f.start).not.toHaveBeenCalled();
  checkExecution.mockRejectedValue(Error("stopped"));await expect(port!(assetId,"image-card")).rejects.toThrow("stopped");
});


it("read-only routing admission can construct the canonical tool without sending a generation or optimization request",async()=>{
  expect(await createZoeAgentImagePort(input)).toBeTypeOf("function");
  expect(f.auth).toHaveBeenCalled();expect(f.start).toHaveBeenCalled();expect(f.guard).not.toHaveBeenCalled();
  expect(f.generate).not.toHaveBeenCalled();expect(f.optimize).not.toHaveBeenCalled();
  f.start.mockRejectedValueOnce(Error("funding unavailable"));expect(await createZoeAgentImagePort(input)).toBeUndefined();
  expect(f.generate).not.toHaveBeenCalled();
});

it("classifies only known pre-dispatch credit and storage refusals, not unknown or optimizer failures",async()=>{
  const port=await createZoeAgentImagePort(input);
  f.generate.mockRejectedValueOnce(Object.assign(new Error("shortage"),{code:"INSUFFICIENT_CREDITS"}));
  expect(await port!(intent)).toEqual({state:"not-dispatched",reason:"INSUFFICIENT_CREDITS"});
  const {MediaGenerationError}=await import("./zoeMediaGeneration");
  f.generate.mockRejectedValueOnce(new MediaGenerationError("MEDIA_STORAGE_CAPACITY_REQUIRED",409));
  expect(await port!(intent)).toEqual({state:"not-dispatched",reason:"MEDIA_STORAGE_CAPACITY_REQUIRED"});
  f.generate.mockRejectedValueOnce(new Error("unknown"));
  expect(await port!(intent)).toEqual({state:"paused"});
  expect(f.optimize).not.toHaveBeenCalled();
  f.optimize.mockRejectedValueOnce(Object.assign(new Error("shortage"),{code:"INSUFFICIENT_CREDITS"}));
  expect(await port!(intent)).toEqual({state:"paused"});
});

it("makes bounded thumbnail and website derivatives from a 66MP private original",async()=>{
 const width=9151,height=7259;
 const bytes=await sharp({create:{width,height,channels:4,background:"#345678"},limitInputPixels:false}).png().toBuffer();
 const sha256=createHash("sha256").update(bytes).digest("hex");
 const source:Parameters<typeof localAgentImageOptimizer.optimize>[0]["source"]={id:assetId,scope,kind:"image",origin:"uploaded",visibility:"private",state:"ready",sha256,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,mimeType:"image/png",byteLength:bytes.length,width,height,durationMs:null,altText:null,providerId:null,modelId:null};
 for(const [profileId,edge] of [["image-thumb-v1",320],["image-card-v1",800],["image-hero-v1",1600]] as const){
  const output=await localAgentImageOptimizer.optimize({scope,source,bytes,profileId});const meta=await sharp(output.bytes).metadata();
  expect(meta.width).toBe(edge);expect(meta.height).toBe(Math.round(height*edge/width));expect(output.bytes.length).toBeLessThan(bytes.length);
 }
 vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","0");
 await expect(localAgentImageOptimizer.optimize({scope,source,bytes,profileId:"image-thumb-v1"})).rejects.toThrow("RESOURCE_UNAVAILABLE");
},30000);
