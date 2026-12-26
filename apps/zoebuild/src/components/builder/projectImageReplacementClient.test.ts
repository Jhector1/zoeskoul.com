import assert from "node:assert/strict";
import {describe,it} from "vitest";
import {readReplacementPage,readReplacementStatus,submitImageReplacement,listReplacementCandidates,replacementMessage} from "./projectImageReplacementClient";
const sourceAssetId=`asset_${"a".repeat(32)}`,replacementAssetId=`asset_${"b".repeat(32)}`;
const command={operationId:"12345678-1234-4234-8234-123456789abc",baseVersion:5,sourceAssetId,replacementAssetId};
const page={ok:true,sourceAssetId,sourceName:"hero.png",baseVersion:5,mimeType:"image/png",canUpload:true,items:[{id:replacementAssetId,name:"new.png"}],nextCursor:null};
const status={...command,state:"queued",code:null,sourceVersion:null};
describe("shared replacement client",()=>{
 it("rejects duplicate, same-asset and malformed replacement choices",()=>{assert.equal(readReplacementPage(page).items.length,1);for(const bad of [{...page,items:[page.items[0],page.items[0]]},{...page,items:[{id:sourceAssetId,name:"old.png"}]},{...page,nextCursor:"foreign"}])assert.throws(()=>readReplacementPage(bad));});
 it("accepts a saved version only on exact terminal success",()=>{assert.equal(readReplacementStatus(status).sourceVersion,null);assert.equal(readReplacementStatus({...status,state:"succeeded",sourceVersion:6}).sourceVersion,6);for(const bad of [{...status,sourceVersion:6},{...status,state:"succeeded",sourceVersion:7},{...status,state:"failed",code:"raw error"}])assert.throws(()=>readReplacementStatus(bad));});
 it("sends only exact command IDs and refuses a mismatched receipt",async()=>{
  let calls=0;const transport:typeof fetch=async(url,init)=>{calls++;assert.equal(String(url),"/api/build/projects/project_test/media/replacement");assert.equal(init?.method,"POST");assert.deepEqual(JSON.parse(String(init?.body)),command);return new Response(JSON.stringify({ok:true,operation:calls===1?status:{...status,baseVersion:7}}),{status:202});};
  assert.equal((await submitImageReplacement("project_test",command,new AbortController().signal,transport)).state,"queued");await assert.rejects(submitImageReplacement("project_test",command,new AbortController().signal,transport));
 });
 it("uses the same private endpoint for Code node and Manage asset selection",async()=>{
  const transport:typeof fetch=async(url,init)=>{assert.equal(init?.credentials,"same-origin");assert.equal(init?.method,"GET");assert.match(String(url),/media\/replacement\?(?:nodeId=node_test&baseVersion=5|sourceAssetId=asset_[a-f0-9]{32})$/);return new Response(JSON.stringify(page));};
  const signal=new AbortController().signal;assert.deepEqual(await listReplacementCandidates("project_test",{nodeId:"node_test",baseVersion:5},null,signal,transport),await listReplacementCandidates("project_test",{sourceAssetId},null,signal,transport));
 });
});

it("accepts native library replacement choices via the existing receipt and rejects unsupported media",()=>{
 for(const mimeType of ["video/mp4","audio/mp4","video/webm","font/woff2","application/pdf"])assert.equal(readReplacementPage({...page,mimeType}).mimeType,mimeType);
 for(const mimeType of ["text/html","application/msword","application/octet-stream"])assert.throws(()=>readReplacementPage({...page,mimeType}));
});

it("does not report manifest integrity failures as newer source versions",()=>{
 for(const code of ["MANAGED_REPLACEMENT_MANIFEST_INTEGRITY_FAILED","MANAGED_DB_MANIFEST_INTEGRITY_FAILED"])assert.match(replacementMessage(code),/manifest could not be verified/);
 assert.match(replacementMessage("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED"),/newer source version/);
});

it("notifies once across popup and activity and ignores delayed smaller revisions",async()=>{
 const {replacementNotifications}=await import("./projectImageReplacementClient");
 const accept=replacementNotifications();
 const saved=readReplacementStatus({...status,state:"succeeded",sourceVersion:6});
 assert.equal(accept("one",readReplacementStatus(status)),false);
 assert.equal(accept("one",saved),true);
 assert.equal(accept("one",saved),false);
 assert.equal(accept("one",{...saved,baseVersion:3,sourceVersion:4}),false);
 assert.equal(accept("two",saved),true);
 assert.match(replacementMessage("MANAGED_REPLACEMENT_ALREADY_PENDING"),/already being verified/);
});
