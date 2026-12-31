import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createCloudflareR2MailObjectStore, type MailPrivateObjectKind } from "./cloudflareR2ObjectStore";

import { createMailObjectIdentity, MAIL_PAYLOAD_LIMITS } from "@zoeskoul/storage-core/mailIdentity";
import { createHash } from "node:crypto";

const config = {accountId:"a".repeat(32),bucket:"zoemail-r2-test",accessKeyId:"b".repeat(32),secretAccessKey:"c".repeat(64)};
const bytes = new TextEncoder().encode("MIME payload");
function fixture(tenantId = "business-a", kind: MailPrivateObjectKind = "message") {
  const objects = new Map<string,Uint8Array>();
  const requests: string[] = [];
  const options = {now:()=>new Date("2026-12-30T00:00:00Z"),fetchImpl:(async (url, init)=>{
    const u = new URL(String(url));
    assert.equal(u.origin, `https://${config.accountId}.r2.cloudflarestorage.com`);
    assert.ok(u.pathname.startsWith(`/${config.bucket}/mail-private/v1/`));
    assert.equal(init?.redirect,"error");
    const headers = new Headers(init?.headers);
    assert.match(headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 /);
    requests.push(`${init?.method} ${u.pathname}`);
    if(init?.method === "PUT") {
      assert.equal(headers.get("if-none-match"), "*");
      assert.equal(headers.get("content-type"), "application/octet-stream");
      if(objects.has(u.pathname)) return new Response(null,{status:412});
      objects.set(u.pathname, Uint8Array.from(init.body as Uint8Array));
      return new Response(null,{status:200});
    }
    assert.equal(init?.method,"GET");
    const value = objects.get(u.pathname);
    return value ? new Response(Uint8Array.from(value),{status:200}) : new Response(null,{status:404});
  }) as typeof fetch};
  const store = createCloudflareR2MailObjectStore(config,{tenantId,kind,maxBytes:64},options);
  return {store,objects,requests,options};
}
describe("private Mail R2 references",()=>{
  it("rejects IDE buckets, invalid tenants, and unbounded limits",()=>{
    const scope = {tenantId:"business-a",kind:"message" as const,maxBytes:64};
    assert.throws(()=>createCloudflareR2MailObjectStore({...config,bucket:"ide-r2"},scope),/MAIL_R2_BUCKET_INVALID/);
    assert.throws(()=>createCloudflareR2MailObjectStore(config,{...scope,tenantId:""}),/MAIL_R2_SCOPE_INVALID/);
    assert.throws(()=>createCloudflareR2MailObjectStore(config,{...scope,maxBytes:Infinity}),/MAIL_R2_SCOPE_INVALID/);
  });
  it("derives immutable deterministic references without network or tenant identifiers",async()=>{
    const f=fixture(); const ref=await f.store.referenceFor(bytes);
    assert.deepEqual(await f.store.referenceFor(bytes),ref);
    assert.equal(ref.byteLength,bytes.length); assert.equal(ref.version,1);
    assert.ok(!ref.objectKey.includes("business-a")); assert.equal(f.requests.length,0);
    assert.notEqual((await fixture("business-b").store.referenceFor(bytes)).objectKey,ref.objectKey);
    assert.notEqual((await fixture("business-a","attachment").store.referenceFor(bytes)).objectKey,ref.objectKey);
  });
  it("uses a conditional PUT and verifies the resulting bytes and replay",async()=>{
    const f=fixture(); const ref=await f.store.referenceFor(bytes);
    assert.equal(await f.store.putVerified(ref,bytes),"created");
    assert.equal(await f.store.putVerified(ref,bytes),"already-exists");
    assert.deepEqual(await f.store.readVerified(ref),bytes);
    assert.deepEqual(f.requests.map(x=>x.split(" ")[0]),["PUT","GET","PUT","GET","GET"]);
    assert.equal(f.objects.size,1);
  });
  it("denies substituted tenant, purpose, key and size before network",async()=>{
    const f=fixture(); const ref=await f.store.referenceFor(bytes);
    const tenant=fixture("business-b"), attachment=fixture("business-a","attachment");
    await assert.rejects(tenant.store.readVerified(ref),/MAIL_R2_REFERENCE_INVALID/);
    await assert.rejects(attachment.store.readVerified(ref),/MAIL_R2_REFERENCE_INVALID/);
    await assert.rejects(f.store.readVerified({...ref,objectKey:"../secret"}),/MAIL_R2_REFERENCE_INVALID/);
    await assert.rejects(f.store.readVerified({...ref,byteLength:65}),/MAIL_R2_REFERENCE_INVALID/);
    await assert.rejects(f.store.putVerified(ref,new Uint8Array(bytes.length)),/MAIL_R2_INTEGRITY_FAILURE/);
    await assert.rejects(f.store.referenceFor(new Uint8Array(65)),/MAIL_R2_SIZE_INVALID/);
    assert.equal(f.requests.length+tenant.requests.length+attachment.requests.length,0);
  });
  it("never accepts an existing corrupt object or silently returns missing bytes",async()=>{
    const f=fixture(); const ref=await f.store.referenceFor(bytes);
    await assert.rejects(f.store.readVerified(ref),/MAIL_R2_OBJECT_MISSING/);
    f.objects.set(`/${config.bucket}/${ref.objectKey}`,new Uint8Array(bytes.length));
    await assert.rejects(f.store.putVerified(ref,bytes),/MAIL_R2_INTEGRITY_FAILURE/);
    await assert.rejects(f.store.readVerified(ref),/MAIL_R2_INTEGRITY_FAILURE/);
  });
});

it("signs only an exact tenant inventory and refuses truncated or foreign listings", async () => {
  const ref=await fixture().store.referenceFor(bytes);
  const prefix=ref.objectKey.split("/").slice(0,3).join("/")+"/";
  let key=ref.objectKey, truncated=false;
  const port=createCloudflareR2MailObjectStore(config,{tenantId:"business-a",kind:"message",maxBytes:64},{
    fetchImpl:async (url,init)=>{
      const u=new URL(String(url));
      assert.equal(u.pathname,"/"+config.bucket);
      assert.equal(u.searchParams.get("prefix"),prefix);
      assert.equal(u.searchParams.get("max-keys"),"128");
      assert.equal(init?.redirect,"error");
      assert.match(new Headers(init?.headers).get("authorization")??"",/^AWS4-HMAC-SHA256 /);
      return new Response("<ListBucketResult><Name>"+config.bucket+"</Name><Prefix>"+prefix+
        "</Prefix><IsTruncated>"+truncated+"</IsTruncated><KeyCount>1</KeyCount><Contents><Key>"+key+
        "</Key><Size>12</Size></Contents></ListBucketResult>");
    },
  });
  assert.deepEqual(await port.inventory(),[{key,bytes:12}]);
  truncated=true;
  await assert.rejects(port.inventory(),/INCOMPLETE/);
  truncated=false;
  key=(await fixture("foreign").store.referenceFor(bytes)).objectKey;
  await assert.rejects(port.inventory(),/INVALID/);
});

it("derives the same immutable reference without credentials or object transport", async () => {
  const identity = createMailObjectIdentity({tenantId:"business-a",kind:"message",maxBytes:64});
  const digest = createHash("sha256").update(bytes).digest("hex");
  const tenant = createHash("sha256").update("business-a").digest("hex");
  const ref = await identity.referenceFor(bytes);
  assert.deepEqual(ref,{version:1,objectKey:`mail-private/v1/${tenant}/message/${digest}`,sha256:digest,byteLength:bytes.length});
  assert.deepEqual(ref,await fixture().store.referenceFor(bytes));
  assert.deepEqual(await identity.validatedReference(ref),ref);
  const foreign = createMailObjectIdentity({tenantId:"business-b",kind:"message",maxBytes:64});
  await assert.rejects(foreign.validatedReference(ref),/MAIL_R2_REFERENCE_INVALID/);
  await assert.rejects(identity.referenceFor(new Uint8Array(65)),/MAIL_R2_SIZE_INVALID/);
  assert.deepEqual(MAIL_PAYLOAD_LIMITS,{message:4194304,"form-upload":500000,media:1000000,"campaign-artifact":2000000});
});
