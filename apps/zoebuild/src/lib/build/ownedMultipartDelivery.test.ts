import {createHash} from "node:crypto";
import {afterEach,it,expect,vi} from "vitest";
import {buildMediaObjectKey,parseBuildMediaAsset} from "@zoeskoul/build-application";
import {deliveryRoute} from "@zoeskoul/storage-client/protocol";
import {readOwnedMultipartResponse,readOwnedMultipartPrefix} from "./ownedMultipartDelivery";
const fake=vi.hoisted(()=>({findFirst:vi.fn(),local:vi.fn(()=>{throw Error("unexpected local R2")})}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildMediaMultipartUpload:{findFirst:fake.findFirst}}}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildOriginalMultipartStore:fake.local}));
const bytes=Buffer.from("fixture"),sha256=createHash("sha256").update(bytes).digest("hex");
const scope={ownerId:"owner",buildProjectId:"site"},id="asset_"+"b".repeat(32),writeId="c".repeat(32),uploadId="fixture";
const asset=parseBuildMediaAsset({id,scope,kind:"file",origin:"uploaded",visibility:"private",state:"ready",sha256,objectKey:buildMediaObjectKey(scope,id,sha256),mimeType:"application/pdf",originalFileName:"fixture.pdf",byteLength:bytes.length,width:null,height:null,durationMs:null,altText:null,providerId:null,modelId:null},scope);
const metadata={mimeType:asset.mimeType,filenameStem:id,requestId:"fixture",originalFileName:asset.originalFileName};
function setup(){
 fake.local.mockClear();fake.findFirst.mockReset();
 fake.findFirst.mockResolvedValue({phase:"ready",writeId,uploadId,asset:{...asset,byteLength:BigInt(bytes.length)},parts:[{partNumber:1,byteLength:bytes.length,sha256,etag:'"'+"d".repeat(32)+'"'}]});
 vi.stubEnv("ZOESTORAGE_INTERNAL_URL","http://zoestorage:8078");vi.stubEnv("ZOESTORAGE_BUILD_SECRET","a".repeat(64));vi.stubEnv("ZOESTORAGE_AI_SECRET","b".repeat(64));
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()});
it("uses remote delivery for downloads and verified prefixes without constructing R2 credentials",async()=>{
 setup();const requests:string[]=[];
 vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
  expect(url).toBe("http://zoestorage:8078"+deliveryRoute);
  const v=JSON.parse(String(init.body));requests.push(v.operation);
  expect({ownerId:v.ownerId,buildProjectId:v.buildProjectId,assetId:v.assetId,writeId:v.writeId,uploadId:v.uploadId,sha256:v.sha256,byteLength:v.byteLength}).toEqual({...scope,assetId:id,writeId,uploadId,sha256,byteLength:bytes.length});
  if(v.operation==="identity")return new Response(null,{status:204,headers:{"x-storage-digest":sha256}});
  const part=bytes.subarray(v.start,v.end+1);
  return new Response(Uint8Array.from(part),{status:200,headers:{"content-length":String(part.length),"x-storage-digest":sha256,"x-storage-range":`${v.start}-${v.end}`,"x-storage-range-digest":createHash("sha256").update(part).digest("hex")}});
 });
 const response=await readOwnedMultipartResponse(new Request("https://build.example.test/media",{headers:{range:"bytes=1-3"}}),asset,metadata);
 expect(response?.status).toBe(206);expect(Buffer.from(await response!.arrayBuffer())).toEqual(Buffer.from("ixt"));
 expect(Buffer.from((await readOwnedMultipartPrefix(asset,2))!)).toEqual(Buffer.from("fi"));
 expect(requests).toEqual(["identity","range","identity","range"]);
 expect(fake.local).not.toHaveBeenCalled();
});
it("never falls back to the local object adapter when delegated delivery fails",async()=>{
 setup();vi.stubGlobal("fetch",async()=>new Response(null,{status:503}));
 await expect(readOwnedMultipartPrefix(asset,2)).rejects.toThrow();
 expect(fake.local).not.toHaveBeenCalled();
});
