import {it,expect} from "vitest";
import {verifyCompletedOriginalPurge,type CompletedOriginalPurgePort} from "./verifyCompletedOriginalPurge";
const id={key:"project-media/owner/project/asset/digest",writeId:"a".repeat(32),uploadId:"upload",byteLength:64};
function fixture(state:"matching"|"absent"|"different"="matching"){
 const calls:string[]=[];
 const port:CompletedOriginalPurgePort={async isUploadAbsent(input){expect(input).toEqual(id);calls.push("upload");return true;},async recoverStartedUpload(input){expect(input).toEqual({key:id.key,writeId:id.writeId,byteLength:id.byteLength});calls.push("list");return null;},async committedIdentity(input){expect(input).toEqual(id);calls.push("head");return state;},async removeNative(key){expect(key).toBe(id.key);calls.push("delete");state="absent";}};
 return {port,calls};
}
const check=async()=>{};
it("verifies no open upload and exact committed identity before deleting, and verifies both absences afterward",async()=>{
 const f=fixture();await verifyCompletedOriginalPurge(id,f.port,check);
 expect(f.calls).toEqual(["upload","list","head","delete","head","upload","list"]);
});
it("replays a previously completed deletion without issuing another delete",async()=>{
 const f=fixture("absent");await verifyCompletedOriginalPurge(id,f.port,check);expect(f.calls).not.toContain("delete");
});
it("preserves a foreign or uncertain remote identity",async()=>{
 const f=fixture("different");await expect(verifyCompletedOriginalPurge(id,f.port,check)).rejects.toThrow("BUILD_MEDIA_PURGE_UNVERIFIED");expect(f.calls).not.toContain("delete");
});
it("blocks an active upload, including a second exact-key upload or uncertain listing",async()=>{
 for(const overrides of [{isUploadAbsent:async()=>false},{recoverStartedUpload:async()=>id},{recoverStartedUpload:async()=>{throw Error("uncertain list");}}]){
  const f=fixture();await expect(verifyCompletedOriginalPurge(id,{...f.port,...overrides},check)).rejects.toThrow();expect(f.calls).not.toContain("delete");
 }
});
it("cannot settle on a lost delete response or unverified post-delete absence",async()=>{
 for(const removeNative of [async()=>{throw Error("lost response");},async()=>{}]){const f=fixture();await expect(verifyCompletedOriginalPurge(id,{...f.port,removeNative},check)).rejects.toThrow();}
});
it("rejects a new multipart identity after deletion instead of reporting verified cleanup",async()=>{
 const f=fixture();let lists=0;await expect(verifyCompletedOriginalPurge(id,{...f.port,recoverStartedUpload:async()=>++lists===1?null:id},check)).rejects.toThrow("BUILD_MEDIA_PURGE_UNVERIFIED");expect(f.calls).toContain("delete");
});
it("does not issue a delete after ownership loss",async()=>{
 const f=fixture();let checks=0;await expect(verifyCompletedOriginalPurge(id,f.port,async()=>{if(++checks===2)throw Error("lost ownership");})).rejects.toThrow("lost ownership");expect(f.calls).not.toContain("delete");
});
