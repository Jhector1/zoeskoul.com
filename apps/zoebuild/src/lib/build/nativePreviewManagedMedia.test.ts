import {createHash} from "node:crypto";
import {beforeEach,describe,expect,it,vi} from "vitest";
import {ZOEBUILD_PREVIEW_TRANSPORT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {createZoeBuildManagedBinaryChunkReader} from "./cloudflareR2MediaServer";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {resolveLargeNativePreviewMedia,matchesNativePreviewMediaHead,streamNativePreviewManagedMedia} from "./nativePreviewManagedMedia";
import type {ManagedBinaryBinding} from "./managedBinaryRevision";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:vi.fn(async(fn:(tx:unknown)=>unknown)=>fn({}))}}));
vi.mock("./readManagedBinaryRevisionInTransaction",()=>({readManagedBinaryRevisionInTransaction:vi.fn()}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaReadBudget:vi.fn()}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildManagedBinaryChunkReader:vi.fn()}));
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const sourceVersion=8,path="public/media/movie.mp4";
// Regression fixture: exact byte length of the reported 19 MiB video.
const bytes=Buffer.alloc(19_943_427,42);
const sha256=createHash("sha256").update(bytes).digest("hex");
const binding:ManagedBinaryBinding={...scope,nodeId:"node_movie",path,assetId:"asset_movie123",sha256,mimeType:"video/mp4",byteLength:bytes.length,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/asset_movie123/${sha256}`};
const record={kind:"managed",revision:{...scope,sourceVersion,bindings:[binding]},nativeAssetIds:[],snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion,workspace:{nodes:[{id:"folder_public",kind:"folder",name:"public",parentId:null},{id:"folder_media",kind:"folder",name:"media",parentId:"folder_public"},{id:binding.nodeId,kind:"file",name:"movie.mp4",parentId:"folder_media",content:""}]}}};
const head={status:200,headers:{"content-type":"video/mp4","content-length":String(bytes.length)},bodyBase64:"",setCookies:[]};
const request=()=>new Request("https://preview.example.test/media/movie.mp4");
function reader(data:Uint8Array){return {readChunks:vi.fn(async function*(key:string){expect(key).toBe(binding.objectKey);for(let offset=0;offset<data.byteLength;offset+=65536)yield data.subarray(offset,offset+65536);})};}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(readManagedBinaryRevisionInTransaction).mockResolvedValue(record as never);vi.mocked(requirePrivateMediaReadBudget).mockResolvedValue(undefined);});
describe("native preview oversized managed AV delivery",()=>{
 it("selects only the exact committed public media above the canonical frame body limit",async()=>{
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,path)).toEqual({scope,binding,fileName:"movie.mp4"});
  expect(readManagedBinaryRevisionInTransaction).toHaveBeenCalledWith({}, {scope,sourceVersion});
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,"public/media/missing.mp4")).toBeNull();
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,"public/media/Movie.mp4")).toBeNull();
  expect(await resolveLargeNativePreviewMedia(scope,0,path)).toBeNull();
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,"src/media/movie.mp4")).toBeNull();
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,"public/.hidden/movie.mp4")).toBeNull();
  vi.mocked(readManagedBinaryRevisionInTransaction).mockResolvedValueOnce({...record,revision:{...record.revision,bindings:[{...binding,byteLength:ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes}]}} as never);
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,path)).toBeNull();
  vi.mocked(readManagedBinaryRevisionInTransaction).mockResolvedValueOnce({kind:"legacy",workspace:record.snapshot.workspace} as never);
  expect(await resolveLargeNativePreviewMedia(scope,sourceVersion,path)).toBeNull();
  await expect(resolveLargeNativePreviewMedia({...scope,ownerId:"other_owner"},sourceVersion,path)).rejects.toThrow();
  await expect(resolveLargeNativePreviewMedia(scope,sourceVersion+1,path)).rejects.toThrow();
  expect(createZoeBuildManagedBinaryChunkReader).not.toHaveBeenCalled();
 });
 it("requires matching live HEAD metadata and refuses redirects or cookie-setting responses",async()=>{
  const media=(await resolveLargeNativePreviewMedia(scope,sourceVersion,path))!;
  expect(matchesNativePreviewMediaHead(media,head)).toBe(true);
  for(const response of [{...head,status:403},{...head,status:302},{...head,bodyBase64:"YQ=="},{...head,setCookies:["session=changed"]},{...head,headers:{...head.headers,"content-type":"text/html"}},{...head,headers:{...head.headers,"content-length":"1"}}])expect(matchesNativePreviewMediaHead(media,response)).toBe(false);
 });
 it("returns all 19,943,427 checksum-verified bytes as 200, without expanding the Runner cap",async()=>{
  const store=reader(bytes);
  vi.mocked(createZoeBuildManagedBinaryChunkReader).mockReturnValue(store as never);
  const media=(await resolveLargeNativePreviewMedia(scope,sourceVersion,path))!;
  const response=await streamNativePreviewManagedMedia(request(),media,"request-test");
  expect(response.status).toBe(200);expect(response.headers.get("content-length")).toBe(String(bytes.length));
  expect(response.headers.get("content-range")).toBeNull();expect(response.headers.get("content-type")).toBe("video/mp4");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(response.headers.get("cache-control")).toContain("private, no-store");
  expect(requirePrivateMediaReadBudget).toHaveBeenCalledWith(scope.ownerId,scope.buildProjectId);
  const hash=createHash("sha256");let total=0;const body=response.body!.getReader();
  for(;;){const {done,value}=await body.read();if(done)break;hash.update(value);total+=value.byteLength;}
  expect(total).toBe(bytes.length);expect(hash.digest("hex")).toBe(sha256);
  expect(store.readChunks).toHaveBeenCalledTimes(1);
 });
 it("fails closed on corrupt immutable bytes or exhausted read budget",async()=>{
  const media=(await resolveLargeNativePreviewMedia(scope,sourceVersion,path))!;
  vi.mocked(createZoeBuildManagedBinaryChunkReader).mockReturnValue(reader(bytes.subarray(0,-1)) as never);
  await expect(streamNativePreviewManagedMedia(request(),media,"request-test")).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  vi.mocked(createZoeBuildManagedBinaryChunkReader).mockClear();
  vi.mocked(requirePrivateMediaReadBudget).mockRejectedValueOnce(Error("busy"));
  await expect(streamNativePreviewManagedMedia(request(),media,"request-test")).rejects.toThrow("busy");
  expect(createZoeBuildManagedBinaryChunkReader).not.toHaveBeenCalled();
 });
});
