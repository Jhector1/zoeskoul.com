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
    expect(route).toContain("actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership");
  });
  it("enforces origin, body limits, rate limit, trusted PNG decoder before writing to R2",()=>{
    const route=source("./route.ts");
    expect(route).toContain("enforceSameOriginPost(req)");
    expect(route).toContain("exceedsContentLength(req,MAX_UPLOAD_BYTES)");
    expect(route).toContain("await limited(userId,scope.buildProjectId)");
    expect(route).toContain("readPrivateMediaUpload(req)");
    expect(route).toContain("uploadedImageInspector(mimeType)");
    expect(route.indexOf("await inspector.inspect(bytes)")).toBeLessThan(route.indexOf("await reserveUploadedImage("));
    expect(route.indexOf("await reserveUploadedImage(")).toBeLessThan(route.indexOf("await ingestPrivateBuildMediaImage("));
    expect(route.indexOf("await settleUploadedImage(")).toBeGreaterThan(route.indexOf("await ingestPrivateBuildMediaImage("));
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
