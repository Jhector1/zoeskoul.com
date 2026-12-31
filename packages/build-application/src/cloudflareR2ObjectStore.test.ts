import {ZOEBUILD_PROJECT_LIMITS,WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION} from "@zoeskoul/build-contracts";
/// <reference types="node" />
import { createHmac, createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createCloudflareR2PrivateObjectStore, createCloudflareR2ManagedBinaryChunkReader, createCloudflareR2NativeReclamationStore, createCloudflareR2PublishBundleStore, PUBLISH_UPLOAD_CHUNK_BYTES, createCloudflareR2ThumbnailReclamationStore } from "./cloudflareR2ObjectStore";

const accountId = "a".repeat(32);
const config = {accountId, bucket: "zoebuild-media-dev", accessKeyId: "B".repeat(32), secretAccessKey: "C".repeat(64)};
const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
const digest = createHash("sha256").update(png).digest("hex");
const key = `project-media/user_test1/build_test1/asset_test001/${digest}`;
const date = new Date("2026-11-20T17:00:00.000Z");
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
function independentSignature(method: string, path: string, headers: Headers, credential = config) {
  const raw = Object.fromEntries([...headers.entries()].filter(([k])=> k !== "authorization"));
  raw.host = `${accountId}.r2.cloudflarestorage.com`;
  const fields = Object.keys(raw).sort();
  const canonical = [method, path, "", fields.map(k=>`${k}:${raw[k]}\n`).join(""), fields.join(";"), raw["x-amz-content-sha256"]].join("\n");
  const d = raw["x-amz-date"].slice(0,8);
  const scope = `${d}/auto/s3/aws4_request`;
  const message = ["AWS4-HMAC-SHA256", raw["x-amz-date"], scope, sha(canonical)].join("\n");
  const sign = (key: Buffer | string, value: string) => createHmac("sha256",key).update(value).digest();
  const k = sign(sign(sign(sign(`AWS4${credential.secretAccessKey}`,d),"auto"),"s3"),"aws4_request");
  return `AWS4-HMAC-SHA256 Credential=${credential.accessKeyId}/${scope}, SignedHeaders=${fields.join(";")}, Signature=${createHmac("sha256",k).update(message).digest("hex")}`;
}
function fake(perform: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  let requests = 0;
  const store = createCloudflareR2PrivateObjectStore(config,{
    now: ()=>date,
    fetchImpl: (async (url, init) => { requests++; return perform(new URL(String(url)), init!); }) as typeof fetch,
  });
  return {store, get requests() {return requests;}};
}
describe("AI4B2 private Cloudflare R2 object-store adapter",()=>{
  it("rejects malformed account, bucket and credentials before network",()=>{
    expect(()=>createCloudflareR2PrivateObjectStore({...config,accountId:"localhost"})).toThrow("BUILD_MEDIA_R2_CONFIG_INVALID");
    expect(()=>createCloudflareR2PrivateObjectStore({...config,bucket:"../other"})).toThrow("BUILD_MEDIA_R2_CONFIG_INVALID");
    expect(()=>createCloudflareR2PrivateObjectStore({...config,secretAccessKey:""})).toThrow("BUILD_MEDIA_R2_CONFIG_INVALID");
    expect(()=>createCloudflareR2PrivateObjectStore(config,{timeoutMs:1})).toThrow("BUILD_MEDIA_R2_TIMEOUT_INVALID");
  });
  it("refuses traversal and non-project keys without sending",async()=>{
    const h=fake(()=>new Response(null,{status:200}));
    await expect(h.store.read("../secret")).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(h.store.read("public/mypic.png")).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    expect(h.requests).toBe(0);
  });
  it("signs immutable S3 PutObject with independent SigV4 verifier",async()=>{
    const h=fake((url,init)=>{
      expect(url.protocol).toBe("https:");
      expect(url.host).toBe(`${accountId}.r2.cloudflarestorage.com`);
      expect(url.pathname).toBe(`/${config.bucket}/${key}`);
      expect(init.method).toBe("PUT");
      const headers=new Headers(init.headers);
      expect(headers.get("if-none-match")).toBe("*");
      expect(headers.get("content-type")).toBe("image/png");
      expect(headers.get("x-amz-content-sha256")).toBe(digest);
      expect(headers.get("authorization")).toBe(independentSignature("PUT",url.pathname,headers));
      expect(init.redirect).toBe("error");
      expect(init.cache).toBe("no-store");
      return new Response(null,{status:200});
    });
    await expect(h.store.putIfAbsent({key,bytes:png,mimeType:"image/png",sha256:digest})).resolves.toBe("created");
    expect(h.requests).toBe(1);
  });
  it("admits the enrolled website binary MIME types only on the private original store",async()=>{
    for(const mimeType of Object.values(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION)){
      const h=fake((_url,init)=>{
        expect(new Headers(init.headers).get("content-type")).toBe(mimeType);
        return new Response(null,{status:200});
      });
      // MIME policy only: trusted callers verify actual bytes before this port.
      await expect(h.store.putIfAbsent({key,bytes:png,mimeType,sha256:digest})).resolves.toBe("created");
      expect(h.requests).toBe(1);
    }
  });
  it("detects SHA mismatch and MIME invalid before sending",async()=>{
    const h=fake(()=>new Response(null,{status:200}));
    await expect(h.store.putIfAbsent({key,bytes:png,mimeType:"image/png",sha256:"0".repeat(64)})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_DIGEST_MISMATCH");
    await expect(h.store.putIfAbsent({key,bytes:png,mimeType:"text/html",sha256:digest})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_INVALID");
    expect(h.requests).toBe(0);
  });
  it("treats 412 as existing, not as successful overwrite",async()=>{
    const h=fake(()=>new Response(null,{status:412}));
    await expect(h.store.putIfAbsent({key,bytes:png,mimeType:"image/png",sha256:digest})).resolves.toBe("already-exists");
  });
  it("does not treat 403 or 409 as an already-existing image",async()=>{
    for (const status of [403,409,429,500]) {
      const h=fake(()=>new Response(null,{status}));
      await expect(h.store.putIfAbsent({key,bytes:png,mimeType:"image/png",sha256:digest})).rejects.toMatchObject({code:"BUILD_MEDIA_R2_WRITE_FAILED",status});
    }
  });
  it("signs S3 GetObject and reads bounded private bytes",async()=>{
    const h=fake((url,init)=>{
      expect(init.method).toBe("GET");
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe(independentSignature("GET",url.pathname,headers));
      expect(headers.has("if-none-match")).toBe(false);
      return new Response(png.slice(),{status:200});
    });
    await expect(h.store.read(key)).resolves.toEqual(png);
  });
  it("shares daily signing derivation across concurrent reads and rotates at UTC midnight without sharing credentials",async()=>{
    const imports=vi.spyOn(crypto.subtle,"importKey");
    let current=new Date("2026-12-31T23:59:59.000Z");
    const nextConfig={...config,secretAccessKey:"D".repeat(64),accessKeyId:"E".repeat(32)};
    const make=(credential:typeof config)=>createCloudflareR2PrivateObjectStore(credential,{
      now:()=>current,fetchImpl:async(url,init)=>{
        const headers=new Headers(init?.headers);
        expect(headers.get("authorization")).toBe(independentSignature("GET",new URL(String(url)).pathname,headers,credential));
        return new Response(png.slice(),{status:200});
      },
    });
    try {
      const first=make(config);
      await Promise.all(Array.from({length:8},()=>first.read(key)));
      expect(imports).toHaveBeenCalledTimes(5);
      current=new Date("2027-01-01T00:00:00.000Z");
      await Promise.all([first.read(key),first.read(key)]);
      expect(imports).toHaveBeenCalledTimes(10);
      const rotated=make(nextConfig);
      await rotated.read(key);
      expect(imports).toHaveBeenCalledTimes(15);
      await first.read(key);
      expect(imports).toHaveBeenCalledTimes(15);
    } finally { imports.mockRestore(); }
  });
  it("does not retain a rejected signing derivation or dispatch unsigned requests",async()=>{
    const imports=vi.spyOn(crypto.subtle,"importKey").mockRejectedValueOnce(Error("synthetic signing failure"));
    const h=fake((url,init)=>{
      expect(new Headers(init.headers).get("authorization")).toBe(independentSignature("GET",url.pathname,new Headers(init.headers)));
      return new Response(png.slice(),{status:200});
    });
    try {
      await expect(h.store.read(key)).rejects.toThrow("synthetic signing failure");
      expect(h.requests).toBe(0);
      await expect(h.store.read(key)).resolves.toEqual(png);
      expect(h.requests).toBe(1);
      expect(imports).toHaveBeenCalledTimes(6);
    } finally { imports.mockRestore(); }
  });
  it("returns null only on missing object, not on authorization failures",async()=>{
    await expect(fake(()=>new Response(null,{status:404})).store.read(key)).resolves.toBeNull();
    await expect(fake(()=>new Response(null,{status:403})).store.read(key)).rejects.toMatchObject({code:"BUILD_MEDIA_R2_READ_FAILED",status:403});
  });
  it("rejects oversized Content-Length without reading the body",async()=>{
    const h=fake(()=>new Response("not-an-image",{status:200,headers:{"content-length":String(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1)}}));
    await expect(h.store.read(key)).rejects.toThrow("BUILD_MEDIA_R2_READ_TOO_LARGE");
  });
  it("refuses oversized streaming responses even without Content-Length",async()=>{
    const body = new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1));c.close();}});
    const h=fake(()=>new Response(body,{status:200}));
    await expect(h.store.read(key)).rejects.toThrow("BUILD_MEDIA_R2_READ_TOO_LARGE");
  });
  it("checks the exact declared length of buffered reads",async()=>{
    for(const size of [png.length-1,png.length+1]){
      const h=fake(()=>new Response(png,{status:200,headers:{"content-length":String(size)}}));
      await expect(h.store.read(key)).rejects.toThrow("BUILD_MEDIA_R2_RESPONSE_LENGTH_INVALID");
    }
    expect(await fake(()=>new Response(png,{status:200,headers:{"content-length":String(png.length)}})).store.read(key)).toEqual(png);
  });
  it("uses the same private key and signing policy for chunk reads",async()=>{
    const requests:string[]=[];
    const reader=createCloudflareR2ManagedBinaryChunkReader(config,{now:()=>date,fetchImpl:(async(url,init)=>{
      const path=new URL(String(url)).pathname;requests.push(path);
      expect(new Headers(init?.headers).get("authorization")).toBe(independentSignature("GET",path,new Headers(init?.headers)));
      return new Response(png,{headers:{"content-length":String(png.length)}});
    }) as typeof fetch});
    const variant=`project-media-variants/user_test1/build_test1/asset_test001/${digest}/image-thumb-v1/${digest}`;
    for(const objectKey of [key,variant]){const parts:Uint8Array[]=[];for await(const part of reader.readChunks(objectKey))parts.push(part);expect(Buffer.concat(parts)).toEqual(Buffer.from(png));}
    expect(requests).toHaveLength(2);
    await expect((async()=>{for await(const _ of reader.readChunks("project-thumbnails/forbidden"))void _;})()).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    expect(requests).toHaveLength(2);
  });
  it("fails closed on networking errors with no credential-bearing exception",async()=>{
    const h=fake(()=>{throw Error("SECRETKEY_IN_NETWORK_ERROR");});
    await expect(h.store.read(key)).rejects.toMatchObject({code:"BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"});
  });
});


describe("private publish bundle namespace",()=>{
  it("signs fixed-length chunk uploads without a buffered body",async()=>{
    const bytes=new TextEncoder().encode('{"bundle":true}'), digest=sha(bytes);
    const bundle=`published-artifacts/user_test1/build_test1/1/${digest}/${digest}`;
    let calls=0;
    const publisher=createCloudflareR2PublishBundleStore(config,{now:()=>date,fetchImpl:(async(url,init)=>{
      calls++; const headers=new Headers(init?.headers);
      expect(init?.method).toBe("PUT");expect(headers.get("content-length")).toBe(String(bytes.length));
      expect(headers.get("x-amz-content-sha256")).toBe(digest);expect(headers.get("if-none-match")).toBe("*");
      expect(headers.get("authorization")).toBe(independentSignature("PUT",new URL(String(url)).pathname,headers));
      expect(init?.body).toBeInstanceOf(ReadableStream);
      expect((init as RequestInit & {duplex:string}).duplex).toBe("half");
      expect(new Uint8Array(await new Response(init!.body).arrayBuffer())).toEqual(bytes);
      return new Response(null,{status:200});
    }) as typeof fetch});
    await expect(publisher.putChunksIfAbsent({key:bundle,byteLength:bytes.length,sha256:digest,chunks:[bytes.subarray(0,3),bytes.subarray(3)]})).resolves.toBe("created");
    await expect(publisher.putChunksIfAbsent({key,byteLength:bytes.length,sha256:digest,chunks:[bytes]})).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(publisher.putChunksIfAbsent({key:bundle,byteLength:bytes.length,sha256:"0".repeat(64),chunks:[bytes]})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_INVALID");
    expect(calls).toBe(1);
  });
  it("refuses short, excessive and oversized chunks or a premature success",async()=>{
    const bundle=`published-artifacts/user_test1/build_test1/1/${digest}/${digest}`;
    const publisher=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async(_url,init)=>{
      await new Response(init!.body).arrayBuffer();return new Response(null,{status:200});
    }) as typeof fetch});
    for(const chunks of [[Uint8Array.of(1)],[png,Uint8Array.of(1)],[new Uint8Array(PUBLISH_UPLOAD_CHUNK_BYTES+1)]]){
      await expect(publisher.putChunksIfAbsent({key:bundle,byteLength:png.length,sha256:digest,chunks})).rejects.toThrow();
    }
    const early=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async()=>new Response(null,{status:200})) as typeof fetch});
    await expect(early.putChunksIfAbsent({key:bundle,byteLength:png.length,sha256:digest,chunks:[png]})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_LENGTH_INVALID");
  });
  it("does not overwrite an existing object or accept other write errors",async()=>{
    const bundle=`published-artifacts/user_test1/build_test1/1/${digest}/${digest}`;
    for(const status of [412,403,409,500]){
      let consumed=0;
      function* chunks(){consumed++;yield png;}
      const publisher=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async()=>new Response(null,{status})) as typeof fetch});
      const pending=publisher.putChunksIfAbsent({key:bundle,byteLength:png.length,sha256:digest,chunks:chunks()});
      if(status===412)await expect(pending).resolves.toBe("already-exists");
      else await expect(pending).rejects.toMatchObject({code:"BUILD_MEDIA_R2_WRITE_FAILED",status});
      expect(consumed).toBe(0);
    }
  });
  it("streams only scoped bundle bytes, bounds actual length and cancels early reads",async()=>{
    const bundle=`published-artifacts/user_test1/build_test1/1/${digest}/${digest}`;
    const chunks=[new Uint8Array([1,2]),new Uint8Array([3])];
    const consume=async (stream:AsyncIterable<Uint8Array>)=>{const out:number[]= [];for await(const chunk of stream)out.push(...chunk);return out;};
    const publisher=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async()=>new Response(new ReadableStream({start(c){for(const chunk of chunks)c.enqueue(chunk);c.close();}}),{headers:{"content-length":"3"}})) as typeof fetch});
    await expect(consume(publisher.readChunks(bundle))).resolves.toEqual([1,2,3]);
    await expect(consume(publisher.readChunks(key))).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    for(const [length,status] of [["4",200],["2",200],["3",404]] as const){
      const bad=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async()=>new Response(new Uint8Array([1,2,3]),{status,headers:{"content-length":length}})) as typeof fetch});
      await expect(consume(bad.readChunks(bundle))).rejects.toThrow();
    }
    let cancelled=false;
    const early=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async()=>new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array([1]));},cancel(){cancelled=true;}}))) as typeof fetch});
    for await(const _chunk of early.readChunks(bundle))break;
    expect(cancelled).toBe(true);
  });
  it("keeps media and publish keys strictly separate and signs immutable JSON",async()=>{
    const data=new TextEncoder().encode('{"bundle":true}');const digest=sha(data);
    const publishKey=`published-artifacts/user_test1/build_test1/1/${"a".repeat(64)}/${digest}`;
    const seen:string[]=[];
    const fetchImpl=(async(url,init)=>{seen.push(String(url));const headers=new Headers(init?.headers);expect(headers.get("authorization")).toBe(independentSignature("PUT",new URL(String(url)).pathname,headers));expect(headers.get("if-none-match")).toBe("*");return new Response(null,{status:200});}) as typeof fetch;
    const publisher=createCloudflareR2PublishBundleStore(config,{fetchImpl,now:()=>date});
    const media=createCloudflareR2PrivateObjectStore(config,{fetchImpl,now:()=>date});
    await expect(publisher.read(key)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(media.read(publishKey)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(publisher.putIfAbsent({key:publishKey,bytes:data,mimeType:"image/png",sha256:digest})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_INVALID");
    await expect(publisher.putIfAbsent({key:publishKey,bytes:data,mimeType:"application/json",sha256:digest})).resolves.toBe("created");
    expect(seen).toHaveLength(1);
  });
});

describe("private versioned homepage thumbnails",()=>{
  it("uses only its own namespace, verifies bytes and never overwrites a saved revision",async()=>{
    const {createCloudflareR2ThumbnailStore}=await import("./cloudflareR2ObjectStore");
    const jpeg=Uint8Array.from([255,216,255,217]);
    const thumbKey=`project-thumbnails/${"a".repeat(64)}/build_test1/3/homepage-v1`;
    const seen:string[]=[];
    const fetchImpl=(async(url,init)=>{
      seen.push(String(url));
      expect(new Headers(init?.headers).get("if-none-match")).toBe("*");
      return new Response(null,{status:412});
    }) as typeof fetch;
    const store=createCloudflareR2ThumbnailStore(config,{fetchImpl,now:()=>date});
    await expect(store.read(key)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(createCloudflareR2PrivateObjectStore(config,{fetchImpl}).read(thumbKey)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(store.putIfAbsent({key:thumbKey,bytes:jpeg,mimeType:"image/jpeg",sha256:"0".repeat(64)})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_DIGEST_MISMATCH");
    await expect(store.putIfAbsent({key:thumbKey,bytes:jpeg,mimeType:"image/jpeg",sha256:sha(jpeg)})).resolves.toBe("already-exists");
    expect(seen).toHaveLength(1);
  });
});


describe("explicit thumbnail refresh",()=>{
  it("signs replacement only in the thumbnail namespace and leaves media and publish immutable",async()=>{
    const {createCloudflareR2ThumbnailStore}=await import("./cloudflareR2ObjectStore");
    const jpeg=Uint8Array.from([255,216,255,217]);
    const thumbKey=`project-thumbnails/${"a".repeat(64)}/build_test1/3/homepage-v1`;
    const fetchImpl=(async(url,init)=>{
      const headers=new Headers(init?.headers);
      expect(headers.has("if-none-match")).toBe(false);
      expect(headers.get("authorization")).toBe(independentSignature("PUT",new URL(String(url)).pathname,headers));
      return new Response(null,{status:200});
    }) as typeof fetch;
    const store=createCloudflareR2ThumbnailStore(config,{fetchImpl,now:()=>date});
    expect("replace" in createCloudflareR2PrivateObjectStore(config)).toBe(false);
    expect("replace" in createCloudflareR2PublishBundleStore(config)).toBe(false);
    await expect(store.replace({key,bytes:jpeg,mimeType:"image/jpeg",sha256:sha(jpeg)})).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(store.replace({key:thumbKey,bytes:jpeg,mimeType:"image/png",sha256:sha(jpeg)})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_INVALID");
    await expect(store.replace({key:thumbKey,bytes:jpeg,mimeType:"image/jpeg",sha256:"0".repeat(64)})).rejects.toThrow("BUILD_MEDIA_R2_UPLOAD_DIGEST_MISMATCH");
    await expect(store.replace({key:thumbKey,bytes:jpeg,mimeType:"image/jpeg",sha256:sha(jpeg)})).resolves.toBeUndefined();
  });
});

describe("journal-authorized native object reclamation",()=>{
  const nativeKey=`project-media/user_test1/build_test1/asset_${"a".repeat(32)}/${digest}`;
  it("signs only the exact native object DELETE and accepts only 204",async()=>{
    let calls=0;
    const store=createCloudflareR2NativeReclamationStore(config,{now:()=>date,fetchImpl:(async(url,init)=>{
      calls++;
      if(calls===2){expect(init?.method).toBe("HEAD");expect(new URL(String(url)).pathname).toBe(`/${config.bucket}/${nativeKey}`);return new Response(null,{status:404});}
      expect(init?.method).toBe("DELETE");
      expect(init?.body).toBeUndefined();
      const path=new URL(String(url)).pathname;
      expect(path).toBe(`/${config.bucket}/${nativeKey}`);
      expect(new Headers(init?.headers).get("authorization")).toBe(independentSignature("DELETE",path,new Headers(init?.headers)));
      return new Response(null,{status:204});
    }) as typeof fetch});
    await expect(store.removeNative(nativeKey)).resolves.toBeUndefined();
    for(const invalid of [key,"../secret",nativeKey.replace("project-media/","project-media-variants/")])await expect(store.removeNative(invalid)).rejects.toThrow("BUILD_MEDIA_R2_RECLAIM_KEY_INVALID");
    expect(calls).toBe(2);
  });
  it("keeps the charge when the deleted key remains visible",async()=>{
    const store=createCloudflareR2NativeReclamationStore(config,{fetchImpl:(async(_url,init)=>init?.method==="DELETE"?new Response(null,{status:204}):new Response(null,{status:200,headers:{"Content-Length":"42"}})) as typeof fetch});
    await expect(store.removeNative(nativeKey)).rejects.toThrow("BUILD_MEDIA_R2_DELETE_UNVERIFIED");
  });
  it("does not authorize accounting release for ambiguous or failed DELETE",async()=>{
    for(const status of [403,404,409,429,500]){
      const store=createCloudflareR2NativeReclamationStore(config,{fetchImpl:(async()=>new Response(null,{status})) as typeof fetch});
      await expect(store.removeNative(nativeKey)).rejects.toMatchObject({code:"BUILD_MEDIA_R2_DELETE_FAILED",status});
    }
  });
});


describe("read-only media inventory",()=>{
  it("signs HEAD for originals and variants without download or arbitrary operations",async()=>{
    const {createCloudflareR2MediaInventoryReader}=await import("./cloudflareR2ObjectStore");
    const variant=`project-media-variants/user_test1/build_test1/asset_${"a".repeat(32)}/${digest}/image-thumb-v1/${digest}`;
    let calls=0;
    const reader=createCloudflareR2MediaInventoryReader(config,{now:()=>date,fetchImpl:(async(url,init)=>{
      calls++; expect(init?.method).toBe("HEAD"); expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).get("authorization")).toBe(independentSignature("HEAD",new URL(String(url)).pathname,new Headers(init?.headers)));
      return new Response(null,{status:200,headers:{"content-length":"9007199254740993"}});
    }) as typeof fetch});
    expect(Object.keys(reader)).toEqual(["stat"]);
    await expect(reader.stat(key)).resolves.toBe(9007199254740993n);
    await expect(reader.stat(variant)).resolves.toBe(9007199254740993n);
    await expect(reader.stat("../secret")).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    expect(calls).toBe(2);
  });
  it("distinguishes absence from access and malformed metadata",async()=>{
    const {createCloudflareR2MediaInventoryReader}=await import("./cloudflareR2ObjectStore");
    const reader=(status:number,length?:string)=>createCloudflareR2MediaInventoryReader(config,{fetchImpl:(async()=>new Response(null,{status,headers:length===undefined?{}:{"content-length":length}})) as typeof fetch});
    await expect(reader(404).stat(key)).resolves.toBeNull();
    await expect(reader(403).stat(key)).rejects.toMatchObject({code:"BUILD_MEDIA_R2_HEAD_FAILED",status:403});
    for(const value of [undefined,"-1","1.5","9223372036854775808"])
      await expect(reader(200,value).stat(key)).rejects.toThrow("BUILD_MEDIA_R2_HEAD_LENGTH_INVALID");
  });
});

describe("read-only supplemental storage inventory",()=>{
  it("signs HEAD only in the correct thumbnail and publish namespaces",async()=>{
    const {createCloudflareR2ThumbnailInventoryReader,createCloudflareR2PublishInventoryReader}=await import("./cloudflareR2ObjectStore");
    const thumb=`project-thumbnails/${"a".repeat(64)}/build_test1/2/homepage-v1`;
    const bundle=`published-artifacts/user_test1/build_test1/2/${digest}/${digest}`;
    let calls=0;
    const fetchImpl=(async(url,init)=>{
      calls++;expect(init?.method).toBe("HEAD");expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).get("authorization")).toBe(independentSignature("HEAD",new URL(String(url)).pathname,new Headers(init?.headers)));
      return new Response(null,{status:200,headers:{"content-length":"12345"}});
    }) as typeof fetch;
    const t=createCloudflareR2ThumbnailInventoryReader(config,{now:()=>date,fetchImpl});
    const p=createCloudflareR2PublishInventoryReader(config,{now:()=>date,fetchImpl});
    expect(Object.keys(t)).toEqual(["stat"]);expect(Object.keys(p)).toEqual(["stat"]);
    await expect(t.stat(thumb)).resolves.toBe(12345n);await expect(p.stat(bundle)).resolves.toBe(12345n);
    await expect(t.stat(bundle)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    await expect(p.stat(thumb)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");
    expect(calls).toBe(2);
  });
});

 describe("exact thumbnail reclamation",()=>{
 const thumbnail=`project-thumbnails/${"a".repeat(64)}/project_123/1/homepage-v1`;
 function fixture(statuses:number[]){const methods:string[]=[];const store=createCloudflareR2ThumbnailReclamationStore(config,{now:()=>date,fetchImpl:(async(_url,init)=>{methods.push(init!.method!);const status=statuses.shift();if(status===undefined)throw Error("unexpected request");return new Response(null,{status,headers:status===200?{"content-length":"12"}:{}});}) as typeof fetch});return {store,methods};}
 it("reconciles exact deletion and verifies absence",async()=>{const f=fixture([200,204,404]);await f.store.removeThumbnail(thumbnail);expect(f.methods).toEqual(["HEAD","DELETE","HEAD"]);});
 it("replays absence without another deletion",async()=>{const f=fixture([404]);await f.store.removeThumbnail(thumbnail);expect(f.methods).toEqual(["HEAD"]);});
 it("does not accept an unauthorized or still-present result",async()=>{for(const statuses of [[403],[200,204,200]]){const f=fixture(statuses);await expect(f.store.removeThumbnail(thumbnail)).rejects.toThrow();}});
 it("cannot remove an original media key",async()=>{const f=fixture([]);await expect(f.store.removeThumbnail(key)).rejects.toThrow();expect(f.methods).toEqual([]);});
});

it("writes supported document bytes only under the existing immutable private key",async()=>{
  const bytes=new TextEncoder().encode("name,quantity\napple,3"),sha256=sha(bytes);
  const docKey=`project-media/user_test1/build_test1/asset_doc001/${sha256}`;
  const h=fake((url,init)=>{
    expect(url.pathname).toBe(`/${config.bucket}/${docKey}`);
    const headers=new Headers(init.headers);
    expect(headers.get("content-type")).toBe("text/csv");
    expect(headers.get("if-none-match")).toBe("*");
    expect(headers.get("authorization")).toBe(independentSignature("PUT",url.pathname,headers));
    return new Response(null,{status:200});
  });
  expect(await h.store.putIfAbsent({key:docKey,bytes,mimeType:"text/csv",sha256})).toBe("created");
  await expect(h.store.putIfAbsent({key:docKey,bytes,mimeType:"text/html",sha256})).rejects.toThrow();
  expect(h.requests).toBe(1);
});

it("forwards hosted bundle stream cancellation to the signed R2 response",async()=>{
  const bundle=`published-artifacts/user_test1/build_test1/2/${digest}/${digest}`;
  const stop=new AbortController();let requested:AbortSignal|undefined;
  const store=createCloudflareR2PublishBundleStore(config,{fetchImpl:(async(_url,init)=>{
    requested=init?.signal??undefined;
    return new Response(new ReadableStream<Uint8Array>({start(controller){
      controller.enqueue(Uint8Array.of(1));
      requested?.addEventListener("abort",()=>controller.error(Error("fixture cancelled")),{once:true});
    }}),{headers:{"content-length":"2"}});
  }) as typeof fetch});
  const reader=store.readChunks(bundle,stop.signal)[Symbol.asyncIterator]();
  expect(await reader.next()).toEqual({done:false,value:Uint8Array.of(1)});
  const next=reader.next();stop.abort();await expect(next).rejects.toThrow("fixture cancelled");
  expect(requested?.aborted).toBe(true);
});

it("never dispatches a signed managed object read for an already canceled request",async()=>{
 const stop=new AbortController();stop.abort();let requests=0;
 const reader=createCloudflareR2ManagedBinaryChunkReader(config,{fetchImpl:(async()=>{requests++;return new Response(png);}) as typeof fetch});
 await expect(reader.readChunks(key,stop.signal)[Symbol.asyncIterator]().next()).rejects.toThrow();
 expect(requests).toBe(0);
});

describe("immutable historical storage measurements",()=>{
 const bundle="published-artifacts/user_test1/build_test1/6/"+ "a".repeat(64)+"/"+digest;
 async function measure(head:HeadersInit,get:()=>Response,expectedKey=bundle,verifyDigest=false){
   const {createCloudflareR2PublishInventoryReader,createCloudflareR2MediaInventoryReader}=await import("./cloudflareR2ObjectStore");
   const factory=expectedKey===bundle?createCloudflareR2PublishInventoryReader:createCloudflareR2MediaInventoryReader;
   const calls:string[]=[];
   const reader=factory(config,{now:()=>date,fetchImpl:async (url,init)=>{
     const headers=new Headers(init!.headers),method=init!.method!,path=new URL(String(url)).pathname;
     expect(path).toBe("/"+config.bucket+"/"+expectedKey);
     expect(headers.get("authorization")).toBe(independentSignature(method,path,headers));
     expect(headers.get("accept-encoding")).toBe("identity");
     calls.push(method);
     return method==="HEAD"?new Response(null,{headers:head}):get();
   }});
   const bytes=await reader.stat(expectedKey,verifyDigest);
   return {bytes,calls};
 }
 it("recovers a HEAD parser refusal but never retries arbitrary transport failures as GET",async()=>{
   const {createCloudflareR2PublishInventoryReader}=await import("./cloudflareR2ObjectStore");
   const run=(code:string)=>createCloudflareR2PublishInventoryReader(config,{fetchImpl:async(_url,init)=>{
     if(init?.method==="HEAD")throw new TypeError("request failed",{cause:{code}});
     return new Response(png);
   }}).stat(bundle);
   expect(await run("HPE_INVALID_CONTENT_LENGTH")).toBe(BigInt(png.length));
   await expect(run("ECONNRESET")).rejects.toThrow("NETWORK_UNAVAILABLE");
 });
 it("requires full SHA-256 evidence before historical adoption even if length is present",async()=>{
   const head={"content-length":String(png.length)};
   const checksum=Buffer.from(digest,"hex").toString("base64");
   expect((await measure(head,()=>new Response(png),bundle,true)).calls).toEqual(["HEAD","GET"]);
   expect((await measure({...head,"x-amz-checksum-sha256":checksum},()=>new Response(null),bundle,true)).calls).toEqual(["HEAD"]);
   await expect(measure({...head,"x-amz-checksum-sha256":Buffer.alloc(32).toString("base64")},()=>new Response(png),bundle,true)).rejects.toThrow("INTEGRITY_FAILURE");
 });
 it("streams the exact signed object on missing, malformed, encoded or conflicting HEAD metadata",async()=>{
   for(const headers of [{},{"content-length":"-1"},{"content-length":"0"},{"content-length":"24","content-encoding":"gzip"},{"content-length":"9,9"}] as HeadersInit[]){
     for(const target of [bundle,key]){
       const stream=new ReadableStream({start(c){c.enqueue(png.slice(0,7));c.enqueue(png.slice(7));c.close();}});
       const result=await measure(headers,()=>new Response(stream),target);
       expect(result).toEqual({bytes:BigInt(png.length),calls:["HEAD","GET"]});
     }
   }
 });
 it("separates missing objects, denied requests, corrupt or truncated content and interrupted streams",async()=>{
   expect((await measure({},()=>new Response(null,{status:404}))).bytes).toBeNull();
   await expect(measure({},()=>new Response(null,{status:403}))).rejects.toMatchObject({status:403});
   await expect(measure({},()=>new Response(png.slice(1)))).rejects.toThrow("INTEGRITY_FAILURE");
   await expect(measure({},()=>new Response(png,{headers:{"content-length":"999"}}))).rejects.toThrow("RESPONSE_LENGTH_INVALID");
   await expect(measure({},()=>new Response(png,{headers:{"content-encoding":"br"}}))).rejects.toThrow("HEAD_LENGTH_INVALID");
   await expect(measure({},()=>new Response(new ReadableStream({pull(c){c.error(Error("secret"));}})))).rejects.toThrow("NETWORK_UNAVAILABLE");
 });
 it("cancels over-budget streaming and never uses a partial range",async()=>{
   let canceled=false;
   const block=new Uint8Array(1024*1024);
   await expect(measure({},()=>new Response(new ReadableStream({pull(c){c.enqueue(block);},cancel(){canceled=true;}})),key)).rejects.toThrow("READ_TOO_LARGE");
   expect(canceled).toBe(true);
   await expect(measure({},()=>new Response(png,{status:206}))).rejects.toMatchObject({status:206});
 });
});
