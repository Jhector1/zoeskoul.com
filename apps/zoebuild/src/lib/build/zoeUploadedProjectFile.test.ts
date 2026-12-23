import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({owner:vi.fn(),reserve:vi.fn(),settle:vi.fn(),store:vi.fn(),ingest:vi.fn(),inspect:vi.fn(),ingestImage:vi.fn(),imageId:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:()=>({ownership:{getActiveProjectOwnerId:f.owner},catalog:{}})}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:f.store}));
vi.mock("./zoeUploadedImage",()=>({reserveUploadedProjectAsset:f.reserve,settleUploadedProjectAsset:f.settle,uploadedImageInspector:()=>({inspect:f.inspect}),uploadedImageId:f.imageId}));
vi.mock("@zoeskoul/build-application",async(importOriginal)=>({...await importOriginal<typeof import("@zoeskoul/build-application")>(),ingestPrivateBuildProjectFile:f.ingest,ingestPrivateBuildMediaImage:f.ingestImage}));
import {uploadOwnedProjectFile,uploadOwnedProjectImage,uploadOwnedProjectVideo,retainOwnedGeneratedProjectFile,generatedProjectFileId} from "./zoeUploadedProjectFile";
const input={userId:"owner_test",buildProjectId:"project_test",bytes:new TextEncoder().encode("name,quantity\napple,3"),mimeType:"text/csv",originalFileName:"Inventory.csv"};
beforeEach(()=>{
 vi.resetAllMocks();f.owner.mockResolvedValue(input.userId);f.store.mockReturnValue({});
 f.reserve.mockResolvedValue(undefined);f.settle.mockResolvedValue(undefined);
 f.ingest.mockImplementation(async(value:{assetId:string;bytes:Uint8Array})=>({id:value.assetId,sha256:"a".repeat(64),byteLength:value.bytes.length}));
 f.ingestImage.mockImplementation(async(value:{assetId:string;bytes:Uint8Array})=>({id:value.assetId,sha256:"b".repeat(64),byteLength:value.bytes.length}));
 f.inspect.mockResolvedValue({mimeType:"image/png",width:2,height:2});f.imageId.mockReturnValue("asset_"+"b".repeat(32));
});
describe("shared private project file upload",()=>{
 it("reserves and settles the same storage identity and preserves idempotent named upload",async()=>{
  const a=await uploadOwnedProjectFile(input);const b=await uploadOwnedProjectFile(input);
  expect(a.id).toMatch(/^asset_[a-f0-9]{32}$/);expect(b).toEqual(a);
  expect(f.reserve).toHaveBeenCalledWith(input.userId,a.id,input.bytes.length);
  expect(f.settle).toHaveBeenCalledWith(input.userId,input.buildProjectId,a.id,a.sha256,input.bytes.length,"file");
  expect(f.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.ingest.mock.invocationCallOrder[0]);
  expect(f.ingest.mock.invocationCallOrder[0]).toBeLessThan(f.settle.mock.invocationCallOrder[0]);
 });
 it("never reserves on malformed or foreign input",async()=>{
  await expect(uploadOwnedProjectFile({...input,originalFileName:"unsafe.pdf",mimeType:"application/pdf"})).rejects.toThrow();
  f.owner.mockResolvedValue("other_owner");await expect(uploadOwnedProjectFile(input)).rejects.toThrow();
  expect(f.reserve).not.toHaveBeenCalled();expect(f.store).not.toHaveBeenCalled();expect(f.ingest).not.toHaveBeenCalled();
 });
 it("never declares an upload complete if reservation, immutable storage or settlement fail",async()=>{
  f.reserve.mockRejectedValueOnce(Error("capacity"));await expect(uploadOwnedProjectFile(input)).rejects.toThrow("capacity");expect(f.ingest).not.toHaveBeenCalled();
  f.ingest.mockRejectedValueOnce(Error("storage unknown"));await expect(uploadOwnedProjectFile(input)).rejects.toThrow("storage unknown");expect(f.settle).not.toHaveBeenCalled();
  f.settle.mockRejectedValueOnce(Error("settlement unknown"));await expect(uploadOwnedProjectFile(input)).rejects.toThrow("settlement unknown");
 });
});

it("uses a distinct stable reservation for a named file initially uploaded into a folder",async()=>{
 const folderId=`folder_${"a".repeat(32)}`;
 const root=await uploadOwnedProjectFile(input);
 const nested=await uploadOwnedProjectFile({...input,folderId});
 expect(nested.id).not.toBe(root.id);
 expect(await uploadOwnedProjectFile({...input,folderId})).toEqual(nested);
 expect(f.reserve).toHaveBeenCalledWith(input.userId,nested.id,input.bytes.length);
});

it("shares storage admission and settlement for decoded image uploads",async()=>{
 const {originalFileName:_,...base}=input;
 const img={...base,mimeType:"image/png"};
 const asset=await uploadOwnedProjectImage(img);
 expect(f.inspect.mock.invocationCallOrder[0]).toBeLessThan(f.reserve.mock.invocationCallOrder[0]);
 expect(f.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.ingestImage.mock.invocationCallOrder[0]);
 expect(f.ingestImage.mock.invocationCallOrder[0]).toBeLessThan(f.settle.mock.invocationCallOrder[0]);
 expect(f.settle).toHaveBeenCalledWith(input.userId,input.buildProjectId,asset.id,asset.sha256,input.bytes.length,"image");
 f.reserve.mockClear();f.inspect.mockRejectedValueOnce(Error("bad image"));
 await expect(uploadOwnedProjectImage(img)).rejects.toThrow("bad image");expect(f.reserve).not.toHaveBeenCalled();
});

 it("retains generated documents in the same private storage and charges storage once per task",async()=>{
 const document={...input,operationId:"document-operation",originalFileName:"resume.pdf",mimeType:"application/pdf",bytes:new TextEncoder().encode("%PDF-1.4\n")};
 const a=await retainOwnedGeneratedProjectFile(document);
 expect(a.id).toBe(generatedProjectFileId(document));
 expect(generatedProjectFileId({...document,operationId:"another-operation"})).not.toBe(a.id);
 expect(f.reserve).toHaveBeenCalledWith(input.userId,a.id,document.bytes.length);
 expect(f.settle).toHaveBeenCalledWith(input.userId,input.buildProjectId,a.id,a.sha256,document.bytes.length,"file");
 expect(f.ingest.mock.calls[0][0]).toMatchObject({originalFileName:"resume.pdf",mimeType:"application/pdf"});
 });

it("rejects oversized buffered uploads before decoding, storage holds or writes",async()=>{
 const bytes=new Uint8Array(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1);
 await expect(uploadOwnedProjectImage({...input,originalFileName:"test.png",mimeType:"image/png",bytes})).rejects.toMatchObject({status:413,code:"BUILD_MEDIA_REQUEST_TOO_LARGE"});
 await expect(uploadOwnedProjectVideo({...input,originalFileName:"test.mp4",mimeType:"video/mp4",bytes})).rejects.toMatchObject({status:413,code:"BUILD_MEDIA_REQUEST_TOO_LARGE"});
 expect(f.inspect).not.toHaveBeenCalled();expect(f.reserve).not.toHaveBeenCalled();expect(f.store).not.toHaveBeenCalled();
});
