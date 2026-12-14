import {it,expect} from "vitest";
import {confirmOriginalMultipartCancellation,type OriginalMultipartCancellationPort} from "./cancelOriginalMultipart";
import type {MultipartSession} from "./durableOriginalMultipart";
const s:MultipartSession={scope:{ownerId:"owner_test",buildProjectId:"build_test"},assetId:"asset_"+"a".repeat(32),key:"key",writeId:"b".repeat(32),name:"file.pdf",folderId:null,mimeType:"application/pdf",kind:"file",byteLength:123,sha256:"c".repeat(64),phase:"canceling",uploadId:"upload"};
function port(state:"matching"|"absent"|"different"="absent",uploadAbsent=true){
 const calls:string[]=[];
 const adapter:OriginalMultipartCancellationPort={async abort(){calls.push("abort");},async isUploadAbsent(){calls.push("upload");return uploadAbsent;},async committedIdentity(){calls.push("head");return state;},async removeNative(key){expect(key).toBe(s.key);calls.push("delete");state="absent";}};
 return {adapter,calls};
}
it("requires a durable cancel phase and proves the remote upload and object are absent",async()=>{
 const f=port();await expect(confirmOriginalMultipartCancellation({...s,phase:"ready"},f.adapter)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CANCELLATION_INVALID");expect(f.calls).toEqual([]);
 await confirmOriginalMultipartCancellation(s,f.adapter);expect(f.calls).toEqual(["abort","upload","head","head","upload"]);
});
it("deletes only a matching pending original and rechecks absence",async()=>{
 const f=port("matching");await confirmOriginalMultipartCancellation(s,f.adapter);expect(f.calls).toEqual(["abort","upload","head","delete","head","upload"]);
});
it("never deletes a foreign object or releases on uncertain upload absence",async()=>{
 const foreign=port("different");await expect(confirmOriginalMultipartCancellation(s,foreign.adapter)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CANCELLATION_UNVERIFIED");expect(foreign.calls).toEqual(["abort","upload","head"]);
 const pending=port("matching",false);await expect(confirmOriginalMultipartCancellation(s,pending.adapter)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CANCELLATION_UNVERIFIED");expect(pending.calls).toEqual(["abort","upload"]);
});

it("does not delete a committed object after losing the worker session",async()=>{const f=port("matching");let checks=0;await expect(confirmOriginalMultipartCancellation(s,f.adapter,async()=>{if(++checks===2)throw Error("ownership lost");})).rejects.toThrow("ownership lost");expect(f.calls).toEqual(["abort","upload","head"]);});
