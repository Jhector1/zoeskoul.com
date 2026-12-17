import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({job:vi.fn(),ensure:vi.fn(),db:vi.fn(),authorize:vi.fn(),start:vi.fn(),creditMode:vi.fn(),check:vi.fn(),uploadAuth:vi.fn(),uploadSettled:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildMediaGenerationJob:{findFirst:m.job}}}));
vi.mock("@zoeskoul/build-application",()=>({ensurePrivateBuildMediaVariant:m.ensure,resolveBuildAccess:()=>({canEditWithAi:true})}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:()=>({ownership:{},catalog:{}})}));
vi.mock("./prismaBuildMediaVariantCatalog",()=>({createPrismaBuildMediaVariantCatalog:()=>({})}));
vi.mock("./prismaBuildMediaOptimizationClaims",()=>({createPrismaBuildMediaOptimizationClaims:()=>({}),requireLocalMediaOptimizationDatabase:m.db}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({}),createZoeBuildPrivateR2VariantStore:()=>({})}));
vi.mock("./v1LocalCreditMediaAdmission",()=>({authorizeLocalCreditMedia:m.authorize,authorizeLocalCreditMediaStart:m.start,localCreditMediaMode:m.creditMode}));
vi.mock("./buildAccessSnapshot",()=>({loadBuildAccessSnapshot:vi.fn()}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaProject:m.uploadAuth}));
vi.mock("./zoeUploadedImage",()=>({hasSettledUploadedImage:m.uploadSettled,hasSettledUploadedAsset:m.uploadSettled}));
import {ensureZoePrivateMediaVariant} from "./zoeMediaOptimizationServer";
const descriptor=Object.getOwnPropertyDescriptor(process,"platform")!;
const userId="owner_test",buildProjectId="project_test",requestId="a1234567-1234-4234-8234-123456789abc",assetId=`asset_${requestId.replaceAll("-","")}`;
const request=new Request("https://test.invalid/edit",{method:"POST"});
const input:Parameters<typeof ensureZoePrivateMediaVariant>[0]={userId,buildProjectId,assetId,profileId:"image-card-v1",provider:{optimize:vi.fn()},inspector:{inspect:vi.fn()},creditImage:{request,requestId,checkExecution:m.check,reuseExisting:true}};
beforeEach(()=>{
  vi.resetAllMocks();Object.defineProperty(process,"platform",{...descriptor,value:"darwin"});vi.stubEnv("NODE_ENV","development");
  vi.stubEnv("ZOEBUILD_AGENT_MEDIA_REUSE_ENABLED","1");vi.stubEnv("ZOEBUILD_AGENT_MEDIA_GENERATION_ENABLED","0");vi.stubEnv("ZOEBUILD_MEDIA_OPTIMIZATION_PILOT","1");vi.stubEnv("ZOEBUILD_MEDIA_PILOT_OWNER_ID",userId);
  m.creditMode.mockReturnValue(true);m.authorize.mockResolvedValue({userId});m.uploadAuth.mockResolvedValue({userId});m.job.mockResolvedValue({id:requestId});m.ensure.mockResolvedValue({state:"ready"});
});
afterEach(()=>{Object.defineProperty(process,"platform",descriptor);vi.unstubAllEnvs();});
describe("existing image optimization admission",()=>{
  it("requires the exact completed, settled owner/project image job and reuses the shared optimizer",async()=>{
    expect(await ensureZoePrivateMediaVariant(input)).toEqual({state:"ready"});
    expect(m.authorize).not.toHaveBeenCalled();expect(m.start).not.toHaveBeenCalled();
    expect(m.job).toHaveBeenCalledWith({where:{id:requestId,assetId,ownerId:userId,buildProjectId,kind:"image",funding:"credit-metered",state:"completed",creditReservationId:{not:null},creditReservation:{is:{status:"settled"}}},select:{id:true}});
    expect(m.ensure).toHaveBeenCalledWith(expect.objectContaining({actorUserId:userId,buildProjectId,assetId,profileId:"image-card-v1",provider:input.provider,inspector:input.inspector}));
    const admitted=m.ensure.mock.calls[0]![0] as {authorizeOptimization:()=>Promise<void>};m.job.mockResolvedValueOnce(null);
    await expect(admitted.authorizeOptimization()).rejects.toThrow("MEDIA_OPTIMIZATION_COMPLETED_IMAGE_REQUIRED");
  });
  it("denies unavailable jobs, changed owner or scope, absent metered source and funding loss",async()=>{
    m.job.mockResolvedValueOnce(null);await expect(ensureZoePrivateMediaVariant(input)).rejects.toThrow("MEDIA_OPTIMIZATION_COMPLETED_IMAGE_REQUIRED");
    await expect(ensureZoePrivateMediaVariant({...input,assetId:"asset_"+"b".repeat(32)})).rejects.toThrow("MEDIA_OPTIMIZATION_COMPLETED_IMAGE_REQUIRED");
    m.uploadAuth.mockResolvedValueOnce({userId:"foreign"});await expect(ensureZoePrivateMediaVariant(input)).rejects.toThrow("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
    await expect(ensureZoePrivateMediaVariant({...input,creditImage:undefined})).rejects.toThrow("MEDIA_OPTIMIZATION_NOT_ADMITTED");
    m.start.mockRejectedValueOnce(Error("funding unavailable"));await expect(ensureZoePrivateMediaVariant({...input,creditImage:{...input.creditImage!,reuseExisting:undefined}})).rejects.toThrow("funding unavailable");
    expect(m.ensure).not.toHaveBeenCalled();
  });
});

it("uses local optimization for an exact settled owned upload without admitting a paid model call",async()=>{
  m.uploadAuth.mockResolvedValue({userId});m.uploadSettled.mockResolvedValue(true);
  const upload={...input,creditImage:undefined,uploadedImage:{request,checkExecution:m.check}};
  expect(await ensureZoePrivateMediaVariant(upload)).toEqual({state:"ready"});
  expect(m.uploadSettled).toHaveBeenCalledWith(userId,buildProjectId,assetId);
  expect(m.authorize).not.toHaveBeenCalled();expect(m.start).not.toHaveBeenCalled();expect(m.job).not.toHaveBeenCalled();
  m.uploadAuth.mockResolvedValueOnce({userId:"foreign"});await expect(ensureZoePrivateMediaVariant(upload)).rejects.toThrow("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
  m.uploadSettled.mockResolvedValueOnce(false);await expect(ensureZoePrivateMediaVariant(upload)).rejects.toThrow("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
  expect(m.ensure).toHaveBeenCalledTimes(1);
});

it("reuses an exact settled owned video without re-admitting a video provider operation",async()=>{
  const video={...input,profileId:"video-desktop-v1" as const,creditImage:undefined,creditVideo:{request,requestId,checkExecution:m.check}};
  expect(await ensureZoePrivateMediaVariant(video)).toEqual({state:"ready"});
  expect(m.authorize).not.toHaveBeenCalled();expect(m.start).not.toHaveBeenCalled();
  expect(m.job).toHaveBeenCalledWith({where:{id:requestId,assetId,ownerId:userId,buildProjectId,kind:"video",funding:"credit-metered",state:"completed",creditReservationId:{not:null},creditReservation:{is:{status:"settled"}}},select:{id:true}});
  m.job.mockResolvedValueOnce(null);await expect(ensureZoePrivateMediaVariant(video)).rejects.toThrow("MEDIA_OPTIMIZATION_COMPLETED_VIDEO_REQUIRED");
  m.uploadAuth.mockResolvedValueOnce({userId:"foreign"});await expect(ensureZoePrivateMediaVariant(video)).rejects.toThrow("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
  expect(m.ensure).toHaveBeenCalledTimes(1);
});

 it("admits only a settled owner-uploaded video to the existing optimizer",async()=>{
  const video={...input,profileId:"video-desktop-v1" as const,creditImage:undefined,uploadedVideo:{request,checkExecution:m.check}};
  m.uploadSettled.mockResolvedValue(true);
  expect(await ensureZoePrivateMediaVariant(video)).toEqual({state:"ready"});
  expect(m.uploadSettled).toHaveBeenCalledWith(userId,buildProjectId,assetId,"video");
  expect(m.job).not.toHaveBeenCalled();expect(m.authorize).not.toHaveBeenCalled();expect(m.start).not.toHaveBeenCalled();
  m.uploadSettled.mockResolvedValueOnce(false);await expect(ensureZoePrivateMediaVariant(video)).rejects.toThrow("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
  await expect(ensureZoePrivateMediaVariant({...video,profileId:"image-card-v1"})).rejects.toThrow("MEDIA_OPTIMIZATION_NOT_ADMITTED");
 });
