import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({authorize:vi.fn(),budget:vi.fn(),find:vi.fn(),read:vi.fn(),extract:vi.fn(),render:vi.fn(),store:vi.fn()}));
vi.mock("@/lib/build/privateBuildMediaHttp",()=>({
 requirePrivateMediaProject:f.authorize,requirePrivateMediaReadBudget:f.budget,
 mediaJson:(_id:string,body:object,status=200)=>Response.json(body,{status}),
 handleMediaError:()=>Response.json({ok:false},{status:404})
}));
vi.mock("@zoeskoul/build-application",()=>({buildMediaObjectKey:()=>"",readPrivateBuildMedia:f.read}));
vi.mock("@/lib/build/cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:f.store}));
vi.mock("@/lib/build/projectDocumentExtraction",()=>({extractProjectDocument:f.extract,renderProjectPdfPage:f.render,PROJECT_DOCUMENT_INPUT_BUDGET:20*1024*1024}));
import {GET} from "./route";
const scope={ownerId:"owner",buildProjectId:"project"};
const asset={kind:"file",visibility:"private",mimeType:"application/pdf",byteLength:100,sha256:"a".repeat(64)};
const ctx={params:Promise.resolve({buildProjectId:scope.buildProjectId,assetId:"asset_"+"a".repeat(32)})};
const request=(query="")=>new Request("https://build.example/api/document-preview"+query);
beforeEach(()=>{
 vi.resetAllMocks();
 f.authorize.mockResolvedValue({scope,userId:scope.ownerId,bound:{catalog:{find:f.find},ownership:{}}});
 f.find.mockResolvedValue(asset);
 f.read.mockResolvedValue({asset,bytes:new Uint8Array([1,2,3])});
 f.extract.mockResolvedValue({state:"text",text:"sample",truncated:false,consumed:6});
 f.render.mockResolvedValue(Buffer.from([137,80,78,71,13,10,26,10]));
});
describe("private document preview",()=>{
 it("requires owner admission before reading any bytes",async()=>{
  f.authorize.mockRejectedValueOnce(Error("not owner"));
  expect((await GET(request(),ctx)).status).toBe(404);
  expect(f.find).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();expect(f.extract).not.toHaveBeenCalled();
 });
 it("does not fetch unsupported or oversized files",async()=>{
  f.find.mockResolvedValueOnce({...asset,mimeType:"application/zip"});
  expect((await GET(request(),ctx)).status).toBe(415);
  f.find.mockResolvedValueOnce({...asset,byteLength:21*1024*1024});
  expect(await (await GET(request(),ctx)).json()).toMatchObject({state:"extraction-unavailable"});
  expect(f.read).not.toHaveBeenCalled();
 });
 it("returns inert PNG pixels or extracted text from integrity-checked private bytes",async()=>{
  const page=await GET(request("?page=1"),ctx);
  expect(page.headers.get("Content-Type")).toBe("image/png");
  expect(page.headers.get("Cache-Control")).toBe("private, no-store");
  expect(f.render).toHaveBeenCalledWith(new Uint8Array([1,2,3]),1);
  expect(await (await GET(request(),ctx)).json()).toMatchObject({state:"text",text:"sample"});
  expect(f.budget).toHaveBeenCalledWith(scope.ownerId,scope.buildProjectId);
  expect((await GET(request("?page=41"),ctx)).status).toBe(400);
 });
});
