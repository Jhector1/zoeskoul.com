import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {verifyOriginalMultipartObject} from "./verifyOriginalMultipartObject";
const bytes=new Uint8Array(16*1024*1024+3).fill(7),sha256=createHash("sha256").update(bytes).digest("hex");
const id={key:`project-media/user_test1/build_test1/asset_test001/${sha256}`,writeId:"b".repeat(32),uploadId:"remote-id",byteLength:bytes.length};
function port(){const ranges:number[]=[];return {ranges,async committedIdentity(){return "matching" as const;},async readRange(r:{start:number;end:number}){ranges.push(r.end-r.start+1);return bytes.slice(r.start,r.end+1);}};}
describe("multipart original full digest verification",()=>{
  it("hashes sequential bounded ranges, including the tail",async()=>{const p=port();expect(await verifyOriginalMultipartObject(p,id)).toEqual({byteLength:bytes.length,sha256});expect(p.ranges).toEqual([16*1024*1024,3]);});
  it("rejects a changed final chunk even if the committed identity and length match",async()=>{const p=port();await expect(verifyOriginalMultipartObject({...p,async readRange(r){const b=await p.readRange(r);if(r.start)b[0]^=1;return b;}},id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH");});
  it("rejects short reads and changed remote identity",async()=>{const p=port();await expect(verifyOriginalMultipartObject({...p,async readRange(){return new Uint8Array(1);}},id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_LENGTH_MISMATCH");let n=0;await expect(verifyOriginalMultipartObject({...p,async committedIdentity(){return ++n===1?"matching":"different";}},id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_COMMIT_UNVERIFIED");});
});

it("stops bounded readback when the owning worker session is lost",async()=>{const p=port();let checks=0;await expect(verifyOriginalMultipartObject(p,id,async()=>{if(++checks===3)throw Error("ownership lost");})).rejects.toThrow("ownership lost");expect(p.ranges).toEqual([16*1024*1024]);});
