import {beforeEach,describe,expect,it,vi} from "vitest";
import sharp from "sharp";
const f=vi.hoisted(()=>({transaction:vi.fn(),asset:vi.fn(),hold:vi.fn(),ensure:vi.fn(),reserve:vi.fn(),finish:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction,buildMediaAsset:{findFirst:f.asset},platformResourceReservation:{findUnique:f.hold}}}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({MANAGED_BINARY_RESOURCE:"build_managed_binary_bytes",ensureManagedBinaryResourceAccount:f.ensure,reservePlatformResourceInTransaction:f.reserve,finishPlatformResourceInTransaction:f.finish}));
import {uploadedImageInspector,uploadedImageId,reserveUploadedProjectAsset,settleUploadedProjectAsset,hasSettledUploadedImage} from "./zoeUploadedImage";
const owner="owner_test",project="project_test",id=uploadedImageId(owner,project,Uint8Array.of(1)),key={userId:owner,resource:"build_managed_binary_bytes",operationKey:`media-upload:${id}`};
beforeEach(()=>{vi.resetAllMocks();f.transaction.mockImplementation(async fn=>fn({buildMediaAsset:{findFirst:f.asset}}));f.asset.mockResolvedValue({id,byteLength:12n});f.hold.mockResolvedValue({state:"settled",maximumUnits:12n,settledUnits:12n});f.reserve.mockResolvedValue({kind:"reserved",state:"reserved"});});
describe("private owner-scoped raster ingestion",()=>{
 it("decodes actual PNG, JPEG and WebP and rejects a spoofed content type",async()=>{
   const raster=()=>sharp({create:{width:40,height:20,channels:3,background:"#234567"}});
   for(const [mime,bytes] of [["image/png",await raster().png().toBuffer()],["image/jpeg",await raster().jpeg().toBuffer()],["image/webp",await raster().webp().toBuffer()]] as const){
     expect(await uploadedImageInspector(mime).inspect(bytes)).toEqual({mimeType:mime,width:40,height:20});
     await expect(uploadedImageInspector(mime==="image/png"?"image/jpeg":"image/png").inspect(bytes)).rejects.toThrow("BUILD_MEDIA_IMAGE_DECODE_INVALID");
   }
   await expect(uploadedImageInspector("image/png").inspect(Uint8Array.of(1,2,3))).rejects.toThrow();
 });
 it("binds byte identity to each exact owner and project",()=>{
   expect(uploadedImageId(owner,project,Uint8Array.of(1))).toBe(id);
   expect(uploadedImageId(owner,project,Uint8Array.of(2))).not.toBe(id);
   expect(uploadedImageId("foreign",project,Uint8Array.of(1))).not.toBe(id);
   expect(uploadedImageId(owner,"other",Uint8Array.of(1))).not.toBe(id);
 });
 it("reuses a reservation identity rather than creating a second storage charge",async()=>{
   await reserveUploadedProjectAsset(owner,id,12);
   f.reserve.mockResolvedValueOnce({kind:"existing",state:"settled"});await reserveUploadedProjectAsset(owner,id,12);
   expect(f.reserve).toHaveBeenCalledTimes(2);
   for(const call of f.reserve.mock.calls)expect(call[1]).toEqual({...key,maximumUnits:12n});
   f.reserve.mockResolvedValueOnce({kind:"capacity_required"});await expect(reserveUploadedProjectAsset(owner,id,12)).rejects.toThrow("MEDIA_STORAGE_CAPACITY_REQUIRED");
 });
 it("requires an exact retained catalog receipt before settlement",async()=>{
   const sha="a".repeat(64);await settleUploadedProjectAsset(owner,project,id,sha,12,"image");
   expect(f.asset).toHaveBeenCalledWith({where:{id,ownerId:owner,buildProjectId:project,origin:"uploaded",kind:"image",visibility:"private",state:"ready",sha256:sha,byteLength:12n},select:{id:true}});
   expect(f.finish.mock.calls[0]?.[1]).toEqual({...key,outcome:"settled",actualUnits:12n});
   f.asset.mockResolvedValueOnce(null);await expect(settleUploadedProjectAsset(owner,project,id,sha,12,"image")).rejects.toThrow("BUILD_MEDIA_UPLOAD_RECEIPT_REQUIRED");expect(f.finish).toHaveBeenCalledTimes(1);
 });
 it("cannot select an unsettled upload, a mismatched charge or absent scope",async()=>{
   expect(await hasSettledUploadedImage(owner,project,id)).toBe(true);
   f.hold.mockResolvedValueOnce({state:"reserved",maximumUnits:12n,settledUnits:0n});expect(await hasSettledUploadedImage(owner,project,id)).toBe(false);
   f.hold.mockResolvedValueOnce({state:"settled",maximumUnits:14n,settledUnits:12n});expect(await hasSettledUploadedImage(owner,project,id)).toBe(false);
   f.asset.mockResolvedValueOnce(null);expect(await hasSettledUploadedImage(owner,project,id)).toBe(false);
 });
});

it("keeps root upload identity while binding folder uploads to their exact initial destination and name",()=>{
 const folderId=`folder_${"a".repeat(32)}`,bytes=Uint8Array.of(1);
 const destination={folderId,name:"logo.png"};
 const a=uploadedImageId(owner,project,bytes,destination);
 expect(a).not.toBe(id);
 expect(a).toBe(uploadedImageId(owner,project,bytes,destination));
 expect(a).not.toBe(uploadedImageId(owner,project,bytes,{...destination,name:"other.png"}));
 expect(a).not.toBe(uploadedImageId(owner,project,bytes,{...destination,folderId:`folder_${"b".repeat(32)}`}));
});
