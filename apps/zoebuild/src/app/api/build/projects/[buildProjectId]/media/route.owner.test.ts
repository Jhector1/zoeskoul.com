import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe,expect,it} from "vitest";

const source=(name:string)=>readFileSync(fileURLToPath(new URL(name,import.meta.url)),"utf8");
describe("AI4B4A media route authorization and isolation",()=>{
  it("enforces current session authority, owner scope and read budgets before listing",()=>{
    const route=source("./route.ts");const helper=source("../../../../../../lib/build/privateBuildMediaHttp.ts");
    expect(helper).toContain("loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})");
    expect(helper).toContain("authorizeBuildMediaOwner({");
    expect(helper).toContain("requirePrivateMediaReadBudget");
    expect(route).toContain("await requirePrivateMediaProject(req,buildProjectId)");
    expect(route).toContain("await requirePrivateMediaReadBudget(userId,scope.buildProjectId)");
    expect(route).not.toContain("ownerId:req");
    expect(source("../../../../../../lib/build/zoeUploadedProjectFile.ts")).toContain("actorUserId:userId,buildProjectId,ownership:bound.ownership");
  });
  it("enforces origin, body limits, rate limit, trusted PNG decoder before writing to R2",()=>{
    const route=source("./route.ts");
    expect(route).toContain("enforceSameOriginPost(req)");
    expect(route).toContain("exceedsContentLength(req,MAX_UPLOAD_BYTES)");
    expect(route).toContain("await limited(userId,scope.buildProjectId)");
    expect(route).toContain("readPrivateMediaUpload(req)");
    const upload=source("../../../../../../lib/build/zoeUploadedProjectFile.ts");
    expect(route).toContain("await uploadOwnedProjectImage(");
    expect(upload).toContain("uploadedImageInspector(mimeType)");
    expect(upload.indexOf("await inspector.inspect(bytes)")).toBeLessThan(upload.lastIndexOf("return retainOwnedUpload("));
    expect(upload.indexOf("await reserveUploadedProjectAsset(")).toBeLessThan(upload.indexOf("await ingest("));
    expect(upload.indexOf("await settleUploadedProjectAsset(")).toBeGreaterThan(upload.indexOf("await ingest("));
    expect(route).not.toContain("prisma.buildMediaAsset.create(");
  });
  it("returns only scoped, integrity-verified bytes with private response headers",()=>{
    const route=source("./[assetId]/route.ts");
    expect(route).toContain("readPrivateBuildMedia({");
    expect(route).toContain("actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership");
    expect(source("../../../../../../lib/build/privateMediaTransport.ts")).toContain("Cache-Control\":\"private, no-store");
    expect(source("../../../../../../lib/build/privateMediaTransport.ts")).toContain("Content-Security-Policy");
    expect(route).not.toContain("getSignedUrl");
    expect(route).not.toContain("r2.dev");
  });
});

it("keeps documents on the authenticated shared upload endpoint and all-assets list",()=>{
  const route=source("./route.ts");
  expect(route.indexOf("await requirePrivateMediaProject(req,buildProjectId)",route.indexOf("export async function POST"))).toBeLessThan(route.indexOf("await uploadOwnedProjectFile("));
  expect(route).toContain('createPrismaBuildMediaCatalog("all")');
  expect(source("../../../../../../lib/build/zoeUploadedProjectFile.ts")).toContain("projectFileMimeForName(originalFileName)!==mimeType");
  expect(route).toContain('await uploadOwnedProjectFile({...input,originalFileName:originalFileName??""})');
  const delivery=source("./[assetId]/route.ts");
  expect(delivery).toContain('originalFileName:asset.kind==="file"?asset.originalFileName:undefined');
  expect(delivery).toContain("const asset=await bound.catalog.find(scope,assetId)");
  expect(delivery.indexOf("await requirePrivateMediaProject(req,buildProjectId)")).toBeLessThan(delivery.indexOf("const asset=await bound.catalog.find(scope,assetId)"));
  expect(delivery.indexOf("await requirePrivateMediaReadBudget(userId,scope.buildProjectId)")).toBeLessThan(delivery.indexOf("await readOwnedMultipartResponse(req,asset,metadata)"));
  expect(delivery.indexOf('if(!asset||asset.visibility!=="private")')).toBeLessThan(delivery.indexOf("await readOwnedMultipartResponse(req,asset,metadata)"));
  expect(delivery).toContain('asset.origin==="uploaded"?await readOwnedMultipartResponse(req,asset,metadata):null');
  expect(delivery).toContain("privateMediaBytesResponse(req,{...metadata,bytes:image.bytes})");
});

it("keeps organization on the same current-owner media authority",()=>{
 const route=source("./organization/route.ts"),listing=source("./route.ts");
 expect(route).toContain("enforceSameOriginPost(req)");
 expect(route).toContain("await requirePrivateMediaProject(req,buildProjectId)");
 expect(route).toContain('organizeOwnedProjectFile(scope,await body(req),undefined,req.headers.get("Idempotency-Key")??undefined,access?.supportActor)');
 expect(route).toContain("size>limit");
 const inventory=source("../../../../../../lib/build/projectFileInventory.ts");
 expect(listing).toContain("await listOwnedProjectFilePage(scope,");
 expect(inventory).toContain('createPrismaBuildMediaCatalog("all",input.folderId,');
 expect(inventory).toContain("await requireOwnedProjectFolder(scope,input.folderId)");
 expect(inventory).toContain("row.folderId!==input.folderId");
});

it("uses the same owner-authorized catalog for destination uploads and reversible trash",()=>{
 const route=source("./route.ts");
 expect(route).toContain('req.headers.get("x-zoe-upload-folder")');
 expect(route).toContain('await requireOwnedProjectFolder(scope,folderId)');
 const inventory=source("../../../../../../lib/build/projectFileInventory.ts");
 expect(inventory).toContain('trash:input.trash===true');
 expect(inventory).toContain('Boolean(row.trashedAt)!==Boolean(input.trash)');
 expect(route).not.toContain('deleteObject');
});
