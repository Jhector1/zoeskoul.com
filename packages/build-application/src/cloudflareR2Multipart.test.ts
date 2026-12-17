/// <reference types="node" />
import {createHmac,createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {createCloudflareR2OriginalMultipartStore,planR2Multipart,r2MultipartPartBytes,R2_MULTIPART_OBJECT_MAX_BYTES,type R2MultipartIdentity} from "./cloudflareR2ObjectStore";
const MiB=1024*1024;
const config={accountId:"a".repeat(32),bucket:"zoebuild-media-dev",accessKeyId:"B".repeat(32),secretAccessKey:"C".repeat(64)};
const key=`project-media/user_test1/build_test1/asset_test001/${"a".repeat(64)}`;
const writeId="b".repeat(32),uploadId="a+b/c==&?";
const id:R2MultipartIdentity={key,writeId,uploadId,byteLength:16*MiB+3};
const etag='"'+"c".repeat(32)+'"';
const part1={partNumber:1,byteLength:16*MiB,etag},part2={partNumber:2,byteLength:3,etag};
const hash=(v:string|Uint8Array)=>createHash("sha256").update(v).digest("hex");
function checkSignature(url:URL,init:RequestInit){
  const h=new Headers(init.headers),raw=Object.fromEntries(h.entries());delete raw.authorization;raw.host=url.host;
  const names=Object.keys(raw).sort(),signed=names.join(";"),day=raw["x-amz-date"].slice(0,8),scope=`${day}/auto/s3/aws4_request`;
  const body=init.body instanceof Uint8Array?init.body:new Uint8Array();
  expect(raw["x-amz-content-sha256"]).toBe(hash(body));
  const canonical=[init.method,url.pathname,url.search.slice(1),names.map(n=>`${n}:${raw[n]}\n`).join(""),signed,hash(body)].join("\n");
  const mac=(k:Buffer|string,v:string)=>createHmac("sha256",k).update(v).digest();
  const signing=mac(mac(mac(mac(`AWS4${config.secretAccessKey}`,day),"auto"),"s3"),"aws4_request");
  expect(h.get("authorization")).toBe(`AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${mac(signing,["AWS4-HMAC-SHA256",raw["x-amz-date"],scope,hash(canonical)].join("\n")).toString("hex")}`);
  expect(init.redirect).toBe("error");
}
function fake(fn:(url:URL,init:RequestInit)=>Response){
  let calls=0;
  const store=createCloudflareR2OriginalMultipartStore(config,{now:()=>new Date("2026-12-14T17:00:00Z"),fetchImpl:async(url,init)=>{
    calls++;const u=new URL(String(url));checkSignature(u,init!);return fn(u,init!);
  }});
  return {store,get calls(){return calls;}};
}
const response=(value:string)=>new Response(value,{status:200});
const success=()=>response("<CompleteMultipartUploadResult><ETag>ok</ETag></CompleteMultipartUploadResult>");
describe("original multipart storage transport",()=>{
  it("plans every current account size and R2 maximum without a 32-bit overflow",()=>{
    for(const size of [1,20*MiB,1*1024**3,10*1024**3,25*1024**3,100*1024**3,R2_MULTIPART_OBJECT_MAX_BYTES]){
      const p=planR2Multipart(size);expect(p.partCount<=10000).toBe(true);expect(p.partBytes>=5*MiB).toBe(true);
      expect((p.partCount-1)*p.partBytes+r2MultipartPartBytes(p,p.partCount)).toBe(size);
    }
    for(const size of [0,NaN,1.5,R2_MULTIPART_OBJECT_MAX_BYTES+1])expect(()=>planR2Multipart(size)).toThrow("BUILD_MEDIA_R2_MULTIPART_SIZE_INVALID");
  });
  it("signs begin with an immutable key and write identity",async()=>{
    const h=fake((url,init)=>{expect(url.search).toBe("?uploads=");expect(init.method).toBe("POST");expect(new Headers(init.headers).get("if-none-match")).toBe("*");expect(new Headers(init.headers).get("x-amz-meta-write-id")).toBe(writeId);return response("<InitiateMultipartUploadResult><UploadId>a+b/c==&amp;?</UploadId></InitiateMultipartUploadResult>");});
    expect(await h.store.begin({key,writeId,byteLength:id.byteLength,mimeType:"video/mp4"})).toEqual(id);
  });
  it("signs escaped upload IDs and exact part bytes with no overwrite condition on a part",async()=>{
    const h=fake((url,init)=>{expect(url.search).toBe("?partNumber=2&uploadId=a%2Bb%2Fc%3D%3D%26%3F");expect(new Headers(init.headers).has("if-none-match")).toBe(false);return new Response(null,{headers:{etag}});});
    expect(await h.store.putPart(id,2,new Uint8Array([1,2,3]))).toEqual(part2);
  });
  it("rejects foreign namespaces, invalid size, malformed id and malformed part before remote I/O",async()=>{
    const h=fake(()=>{throw Error("unexpected request");});
    await expect(h.store.begin({key:"project-media-variants/other",writeId,byteLength:1,mimeType:"video/mp4"})).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(h.store.putPart({...id,uploadId:"a\n"},2,new Uint8Array(3))).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_ID_INVALID");
    await expect(h.store.putPart(id,2,new Uint8Array(4))).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
    await expect(h.store.complete(id,[part2,part1])).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
    await expect(h.store.complete(id,[part1,{...part2,etag:"<bad>"}])).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_PART_INVALID");
    expect(h.calls).toBe(0);
  });
  it("requires a complete ordered part manifest and signs create-only completion",async()=>{
    const h=fake((url,init)=>{expect(url.search).toBe("?uploadId=a%2Bb%2Fc%3D%3D%26%3F");expect(new Headers(init.headers).get("if-none-match")).toBe("*");expect(new TextDecoder().decode(init.body as Uint8Array)).toContain(`<PartNumber>2</PartNumber><ETag>${etag}</ETag>`);return success();});
    await h.store.complete(id,[part1,part2]);expect(h.calls).toBe(1);
  });
  it("does not interpret 200 XML error, 404, 409 or 412 as committed",async()=>{
    for(const result of [response("<Error><Code>InternalError</Code></Error>"),new Response(null,{status:404}),new Response(null,{status:409}),new Response(null,{status:412})]){
      await expect(fake(()=>result).store.complete(id,[part1,part2])).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_COMPLETE_UNCONFIRMED");
    }
  });
  it("rejects malformed success response and part ETags",async()=>{
    await expect(fake(()=>response("<!DOCTYPE foo><InitiateMultipartUploadResult><UploadId>bad</UploadId></InitiateMultipartUploadResult>")).store.begin({key,writeId,byteLength:1,mimeType:"video/mp4"})).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_RESPONSE_INVALID");
    await expect(fake(()=>new Response(null)).store.putPart(id,2,new Uint8Array(3))).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_RESPONSE_INVALID");
  });
  it("supports retryable abort and distinguishes matching, absent and different remote identities",async()=>{
    await fake(()=>new Response(null,{status:204})).store.abort(id);
    await fake(()=>new Response(null,{status:404})).store.abort(id);
    expect(await fake(()=>new Response(null,{status:404})).store.committedIdentity(id)).toBe("absent");
    expect(await fake(()=>new Response(null,{headers:{"content-length":String(id.byteLength),"x-amz-meta-write-id":writeId}})).store.committedIdentity(id)).toBe("matching");
    expect(await fake(()=>new Response(null,{headers:{"content-length":String(id.byteLength),"x-amz-meta-write-id":"d".repeat(32)}})).store.committedIdentity(id)).toBe("different");
  });
  it("authenticates a bounded range and checks exact remote identity and lengths",async()=>{
    const range={key,writeId,byteLength:id.byteLength,start:16*MiB,end:16*MiB+2};
    const headers={"content-range":`bytes ${range.start}-${range.end}/${id.byteLength}`,"x-amz-meta-write-id":writeId};
    const h=fake((_,init)=>{expect(new Headers(init.headers).get("range")).toBe(`bytes=${range.start}-${range.end}`);return new Response(new Uint8Array([1,2,3]),{status:206,headers});});
    expect(await h.store.readRange(range)).toEqual(new Uint8Array([1,2,3]));
    await expect(fake(()=>new Response(new Uint8Array(3),{status:200,headers})).store.readRange(range)).rejects.toThrow("BUILD_MEDIA_R2_RANGE_UNVERIFIED");
    await expect(fake(()=>new Response(new Uint8Array(3),{status:206,headers:{...headers,"x-amz-meta-write-id":"x"}})).store.readRange(range)).rejects.toThrow("BUILD_MEDIA_R2_RANGE_UNVERIFIED");
    await expect(fake(()=>new Response(new Uint8Array(2),{status:206,headers})).store.readRange(range)).rejects.toThrow("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
    await expect(fake(()=>new Response(new Uint8Array(4),{status:206,headers})).store.readRange(range)).rejects.toThrow("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
    await expect(h.store.readRange({...range,start:0})).rejects.toThrow("BUILD_MEDIA_R2_RANGE_INVALID");
  });
});

it("requires an authenticated NoSuchUpload response before confirming remote upload absence",async()=>{
 const absent=fake((url,init)=>{expect(init.method).toBe("GET");expect(url.search).toBe("?max-parts=1&uploadId=a%2Bb%2Fc%3D%3D%26%3F");return new Response("<Error><Code>NoSuchUpload</Code></Error>",{status:404});});
 expect(await absent.store.isUploadAbsent(id)).toBe(true);
 expect(await fake(()=>response("<ListPartsResult/> ")).store.isUploadAbsent(id)).toBe(false);
 await expect(fake(()=>response("<Error><Code>InternalError</Code></Error>")).store.isUploadAbsent(id)).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_ABSENCE_UNVERIFIED");
 await expect(fake(()=>new Response("<Error><Code>NoSuchKey</Code></Error>",{status:404})).store.isUploadAbsent(id)).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_ABSENCE_UNVERIFIED");
});

const listed=(rows:string,truncated=false)=>response(`<ListMultipartUploadsResult><IsTruncated>${truncated}</IsTruncated>${rows}</ListMultipartUploadsResult>`);
const row=(k=key)=>`<Upload><Key>${k}</Key><UploadId>a+b/c==&amp;?</UploadId></Upload>`;
it("recovers one exact original key through a signed bucket list and positive upload evidence",async()=>{
 const h=fake((url,init)=>{
  if(url.searchParams.has("uploads")){expect(url.pathname).toBe(`/${config.bucket}`);expect(init.method).toBe("GET");expect(url.searchParams.get("prefix")).toBe(key);expect(url.searchParams.get("max-uploads")).toBe("2");return listed(row());}
  if(init.method==="HEAD")return new Response(null,{status:404});
  expect(url.searchParams.get("uploadId")).toBe(uploadId);return response("<ListPartsResult/>");
 });
 expect(await h.store.recoverStartedUpload({key,writeId,byteLength:id.byteLength})).toEqual(id);expect(h.calls).toBe(3);
});
it("retains uncertainty for an empty list and rejects ambiguous or foreign evidence",async()=>{
 const input={key,writeId,byteLength:id.byteLength};
 const empty=fake(()=>listed(""));expect(await empty.store.recoverStartedUpload(input)).toBeNull();expect(empty.calls).toBe(1);
 for(const result of [listed(row()+row()),listed(row(),true),listed(row(key+"-other")),response("<Error><Code>AccessDenied</Code></Error>"),listed("<Upload><Key>broken</Key></Upload>")]){
  const h=fake(()=>result);await expect(h.store.recoverStartedUpload(input)).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");expect(h.calls).toBe(1);
 }
});
it("refuses recovery when a matching upload disappeared or an object already exists",async()=>{
 const input={key,writeId,byteLength:id.byteLength};
 const disappeared=fake((url,init)=>url.searchParams.has("uploads")?listed(row()):init.method==="HEAD"?new Response(null,{status:404}):new Response("<Error><Code>NoSuchUpload</Code></Error>",{status:404}));
 await expect(disappeared.store.recoverStartedUpload(input)).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
 const committed=fake((url)=>url.searchParams.has("uploads")?listed(row()):new Response(null,{headers:{"content-length":String(id.byteLength),"x-amz-meta-write-id":writeId}}));
 await expect(committed.store.recoverStartedUpload(input)).rejects.toThrow("BUILD_MEDIA_R2_MULTIPART_RECOVERY_UNVERIFIED");
});
