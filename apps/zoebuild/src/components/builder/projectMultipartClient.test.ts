import {createHash} from "node:crypto";
import {it,expect} from "vitest";
import {ProjectUploadDigest,projectUploadReplayId} from "./projectUploadDigest";
import {uploadMultipartProjectOriginal,cancelMultipartProjectOriginal,listPendingProjectUploads,canCancelPendingProjectUpload,purgeCompletedProjectOriginal} from "./projectMultipartClient";
import {multipartOriginalMime,largeOriginalMime,MULTIPART_PART_ENVELOPE} from "@/lib/build/originalMultipartPolicy";
const projectId="project-001",base=`/api/build/projects/${projectId}/media`,assetId="asset_"+"a".repeat(32);
it("matches Node SHA-256 across padding and independently supplied block boundaries",()=>{
 for(const size of [0,1,55,56,57,63,64,65,127,128,129,1024*1024+3]){
  const bytes=Uint8Array.from({length:size},(_,i)=>i%251),hash=new ProjectUploadDigest();
  for(let i=0;i<size;i+=37)hash.update(bytes.subarray(i,i+37));
  expect(hash.hex()).toBe(createHash("sha256").update(bytes).digest("hex"));
 }
});
it("uses stable replay identities, changing only after an explicit released attempt",()=>{
 const h="a".repeat(64),a=projectUploadReplayId(projectId,null,"file.pdf",1,h);
 expect(a).toBe(projectUploadReplayId(projectId,null,"file.pdf",1,h));
 expect(a===projectUploadReplayId(projectId,null,"file.pdf",1,h,1)).toBe(false);
 expect(a===projectUploadReplayId(projectId,"folder_"+"a".repeat(32),"file.pdf",1,h)).toBe(false);
});
it("admits supported large originals without treating processing limits as storage quotas",()=>{
 const size=100*1024**3;
 expect(largeOriginalMime("film.mp4",size)).toBe("video/mp4");expect(largeOriginalMime("report.pdf",size)).toBe("application/pdf");
 expect(largeOriginalMime("big.json",size)).toBe("application/json");expect(largeOriginalMime("huge.png",size)).toBe("image/png");expect(largeOriginalMime("huge.svg",size)).toBeNull();
});
it("resumes durable receipts, sends only missing parts, then polls server-owned completion",async()=>{
 const file=new File([new Uint8Array(20*1024**2+3)],"large.pdf",{type:"application/pdf"});
 const session={assetId,phase:"uploading",byteLength:file.size,partBytes:MULTIPART_PART_ENVELOPE,partCount:2,receivedParts:[1]};
 const calls:string[]=[];let admission:Record<string,unknown>|undefined;
 const transport:typeof fetch=async(input,init)=>{
  const url=new URL(String(input),"https://test.invalid"),action=url.searchParams.get("action")!;calls.push(action);
  if(action==="admit"){admission=JSON.parse(String(init?.body));return Response.json({ok:true,session});}
  if(action==="part"){expect(url.searchParams.get("part")).toBe("2");expect((init?.body as Blob).size).toBe(file.size-MULTIPART_PART_ENVELOPE);return Response.json({ok:true,partNumber:2,byteLength:file.size-MULTIPART_PART_ENVELOPE});}
  if(action==="finish")return Response.json({ok:true,session:{...session,phase:"completing",receivedParts:[1,2]}});
  return Response.json({ok:true,session:{...session,phase:"ready",receivedParts:[1,2]},asset:{id:assetId}});
 };
 const result=await uploadMultipartProjectOriginal({base,projectId,file,mimeType:"application/pdf",signal:new AbortController().signal,transport});
 expect(result).toEqual({id:assetId});expect(calls).toEqual(["admit","part","finish","status"]);
 expect(admission?.sha256).toBe(createHash("sha256").update(new Uint8Array(file.size)).digest("hex"));
});
it("does not report cancellation as released until the server says so",async()=>{
 expect(await cancelMultipartProjectOriginal(base,assetId,async()=>Response.json({ok:true,session:{assetId,phase:"canceling"}}))).toBe("canceling");
 await expect(cancelMultipartProjectOriginal(base,assetId,async()=>Response.json({ok:true,session:{assetId:"other",phase:"canceled"}}))).rejects.toThrow("Cancellation not confirmed");
});

it("lists pending uploads after a browser reload using exact bytes and no remote credentials",async()=>{
 const row={assetId,phase:"uploading",name:"large.pdf",folderId:null,mimeType:"application/pdf",byteLength:80*1024**3,receivedBytes:16*1024**2};
 const data=await listPendingProjectUploads(base,null,async(input,init)=>{
  expect(String(input)).toBe(base+"/multipart?action=list");expect(init?.method).toBe("POST");expect(init?.credentials).toBe("same-origin");
  return Response.json({ok:true,sessions:[{...row,uploadId:"hidden",writeId:"hidden"}],nextCursor:null});
 });
 expect(data).toEqual({sessions:[row],nextCursor:null});
 expect(canCancelPendingProjectUpload("uploading")).toBe(true);expect(canCancelPendingProjectUpload("starting")).toBe(false);expect(canCancelPendingProjectUpload("completing")).toBe(false);expect(canCancelPendingProjectUpload("canceling")).toBe(false);
});
it("rejects mismatched pending receipt identities, progress, cursors and unsupported formats",async()=>{
 const row={assetId,phase:"uploading",name:"large.pdf",folderId:null,mimeType:"application/pdf",byteLength:80*1024**3,receivedBytes:16*1024**2};
 for(const patch of [{assetId:"foreign"},{receivedBytes:row.byteLength+1},{folderId:"foreign"},{phase:"ready"},{mimeType:"image/png"}]){
  await expect(listPendingProjectUploads(base,null,async()=>Response.json({ok:true,sessions:[{...row,...patch}],nextCursor:null}))).rejects.toThrow("Invalid pending upload receipt.");
 }
 await expect(listPendingProjectUploads(base,assetId,async()=>Response.json({ok:true,sessions:[row],nextCursor:null}))).rejects.toThrow("Invalid pending upload receipt.");
 await expect(listPendingProjectUploads(base,null,async()=>Response.json({ok:true,sessions:[row],nextCursor:assetId}))).rejects.toThrow("Invalid pending upload cursor.");
 expect(await listPendingProjectUploads(base,null,async()=>Response.json({ok:false,code:"BUILD_MEDIA_MULTIPART_NOT_ACTIVATED"},{status:503}))).toBeNull();
});

it("uses the durable multipart path for small supported originals too",()=>{
 expect(multipartOriginalMime("notes.json",10)).toBe("application/json");expect(largeOriginalMime("notes.json",10)).toBeNull();expect(multipartOriginalMime("photo.png",10)).toBe("image/png");expect(multipartOriginalMime("notes.json",0)).toBeNull();
});
it("requires an exact owner-scoped permanent deletion receipt and distinguishes queued from completed",async()=>{
 const trashedAt="2026-12-14T19:00:00.000Z";
 expect(await purgeCompletedProjectOriginal(base,assetId,trashedAt,async(input,init)=>{
  expect(String(input)).toBe(base+"/multipart?action=purge&assetId="+assetId);expect(init?.credentials).toBe("same-origin");expect(JSON.parse(String(init?.body))).toEqual({trashedAt});return Response.json({ok:true,session:{assetId,phase:"purging"}});
 })).toBe("purging");
 await expect(purgeCompletedProjectOriginal(base,assetId,trashedAt,async()=>Response.json({ok:true,session:{assetId:"other",phase:"purged"}}))).rejects.toThrow("Permanent deletion was not confirmed");
 await expect(purgeCompletedProjectOriginal(base,assetId,trashedAt,async()=>Response.json({ok:false,code:"BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN"},{status:409}))).rejects.toThrow("retained history");
 const row={assetId,phase:"purging",name:"notes.json",folderId:null,mimeType:"application/json",byteLength:10,receivedBytes:10};
 expect(await listPendingProjectUploads(base,null,async()=>Response.json({ok:true,sessions:[row],nextCursor:null}))).toEqual({sessions:[row],nextCursor:null});expect(canCancelPendingProjectUpload("purging")).toBe(false);
});

it("stops polling a definitively rejected upload and leaves verified cleanup to the server",async()=>{
 const file=new File([new Uint8Array(100)],"bad.png",{type:"image/png"});
 const calls:string[]=[];
 const transport:typeof fetch=async(input)=>{
  const action=new URL(String(input),"https://test.invalid").searchParams.get("action")!;calls.push(action);
  return Response.json({ok:true,session:{assetId,phase:"rejected",byteLength:file.size,partBytes:MULTIPART_PART_ENVELOPE,partCount:1,receivedParts:[1]}});
 };
 await expect(uploadMultipartProjectOriginal({base,projectId,file,mimeType:"image/png",signal:new AbortController().signal,transport})).rejects.toThrow("verified cleanup");
 expect(calls).toEqual(["admit"]);
});
