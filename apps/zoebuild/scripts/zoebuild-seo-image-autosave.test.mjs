import test from "node:test";
import assert from "node:assert/strict";
import {seoSavePayload,mergeSeoSaveResult,saveSeoWithRecovery} from "../src/lib/build/projectSeoSaveClient.ts";
import {seoImageImportDecision} from "../src/lib/build/projectSeoImageRevision.ts";
import {readFileSync} from "node:fs";
const saved={title:"Saved",description:null,robots:"index,follow",sitemapEnabled:true};
const asset="asset_"+"a".repeat(32);
const path="/images/"+asset+".png";
const draft={...saved,title:"Unsaved draft"};
test("upload selects and immediately persists only the image against the saved revision",()=>{
 assert.deepEqual(seoSavePayload(saved,draft,asset,3,"image"),{expected:saved,next:saved,image:{assetId:asset,baseVersion:3}});
 assert.deepEqual(mergeSeoSaveResult(draft,{...saved,socialImagePath:path},"image"),{...draft,socialImagePath:path});
});
test("remove persists only the image association, retaining any draft fields",()=>{
 const old={...saved,socialImagePath:path};
 assert.deepEqual(seoSavePayload(old,{...draft,socialImagePath:path},null,3,"remove"),{expected:old,next:{...old,socialImagePath:null}});
 assert.deepEqual(mergeSeoSaveResult({...draft,socialImagePath:path},{...old,socialImagePath:null},"remove"),{...draft,socialImagePath:null});
});
test("explicit save can retry a failed selection and persist the other fields",()=>{
 assert.deepEqual(seoSavePayload(saved,draft,asset,3,"all"),{expected:saved,next:draft,image:{assetId:asset,baseVersion:3}});
 assert.deepEqual(mergeSeoSaveResult(saved,{...draft,socialImagePath:path},"all"),{...draft,socialImagePath:path});
});
test("actual editor selection and removal wire to persistence, with confirmed image and busy state",()=>{
 const source=readFileSync(new URL("../src/app/[locale]/projects/[buildProjectId]/NativeSeoSettings.tsx",import.meta.url),"utf8");
 assert.match(source,/onSelect=\{asset=>\{setSelected\(asset\);setPicker\(false\);void save\(asset,"image"\);/);
 assert.match(source,/onClick=\{\(\)=>void save\(null,"remove"\)\}/);
 assert.match(source,/assetFromPath\(data.settings.socialImagePath\)!==image.id/);
 assert.match(source,/Image not saved yet/);
});

const ok=(settings,sourceVersion=4)=>new Response(JSON.stringify({ok:true,settings,sourceVersion}),{status:200});
const transient=()=>new Response(JSON.stringify({ok:false,code:"SEO_UNAVAILABLE"}),{status:503});
const conflict=()=>new Response(JSON.stringify({ok:false,code:"SEO_CONFLICT"}),{status:409});
const payload=seoSavePayload(saved,draft,asset,3,"image");
const noDelay=async()=>{};
function transportWith(...results){
 const calls=[];
 return {calls,send:async(url,init)=>{calls.push({url,...init});const value=results.shift();if(value instanceof Error)throw value;assert.ok(value);return value;}};
}
test("transient autosave automatically retries identical CAS, not the upload",async()=>{
 const x=transportWith(transient(),ok({...saved,socialImagePath:path}));
 assert.equal((await saveSeoWithRecovery("/seo",payload,x.send,noDelay)).status,200);
 assert.deepEqual(x.calls.map(c=>c.method),["PATCH","PATCH"]);
 assert.equal(x.calls[0].body,x.calls[1].body);
});
test("ambiguous commit confirms exact persisted image without another mutation",async()=>{
 const x=transportWith(new Error("network"),conflict(),ok({...saved,socialImagePath:path}));
 const response=await saveSeoWithRecovery("/seo",payload,x.send,noDelay);
 assert.equal(response.status,200);
 assert.equal((await response.json()).settings.socialImagePath,path);
 assert.deepEqual(x.calls.map(c=>c.method),["PATCH","PATCH","GET"]);
});
test("conflicting settings after transient failure never rebase or overwrite",async()=>{
 const x=transportWith(transient(),conflict(),ok({...saved,title:"Someone else's edit",socialImagePath:path}));
 assert.equal((await saveSeoWithRecovery("/seo",payload,x.send,noDelay)).status,409);
 assert.equal(x.calls.length,3);
});
test("rate limiting and ordinary conflicts do not retry",async()=>{
 for(const status of [403,409,429]){
  const x=transportWith(new Response(null,{status}));
  assert.equal((await saveSeoWithRecovery("/seo",payload,x.send,noDelay)).status,status);
  assert.equal(x.calls.length,1);
 }
});
test("failure remains visible after bounded retries",async()=>{
 const x=transportWith(transient(),transient(),ok(saved));
 assert.equal((await saveSeoWithRecovery("/seo",payload,x.send,noDelay)).status,503);
 assert.equal(x.calls.length,3);
});
test("retries reuse an exact imported file, never insert into stale source",()=>{
 assert.equal(seoImageImportDecision(3,3,false),"import");
 assert.equal(seoImageImportDecision(3,3,true),"reuse");
 assert.equal(seoImageImportDecision(3,4,true),"reuse");
 assert.equal(seoImageImportDecision(3,4,false),"conflict");
 assert.equal(seoImageImportDecision(4,3,true),"conflict");
});

// Both project image pickers use the shared media grid. Long generated asset
// names must be clipped inside the card, without losing the full name.
test("project image picker labels use the shared bounded layout",()=>{
 const css=readFileSync(new URL("../src/components/builder/ProjectMediaLibrary.module.css",import.meta.url),"utf8");
 const seo=readFileSync(new URL("../src/app/[locale]/projects/[buildProjectId]/NativeSeoSettings.tsx",import.meta.url),"utf8");
 const replacement=readFileSync(new URL("../src/components/builder/ProjectImageReplacementPopup.tsx",import.meta.url),"utf8");
 const button=css.match(/\.grid > \.button\s*\{([^}]+)\}/)?.[1]??"";
 const label=css.match(/\.cardLabel\s*\{([^}]+)\}/)?.[1]??"";
 assert.match(button,/min-width:0/);
 assert.match(button,/display:flex/);
 assert.match(button,/flex-direction:column/);
 for(const property of ["display:block","min-width:0","max-width:100%","overflow:hidden","text-overflow:ellipsis","white-space:nowrap"])assert.ok(label.includes(property),property);
 assert.match(seo,/className=\{mediaStyles.cardLabel\} title=\{label\}\>\{label\}/);
 assert.match(replacement,/className=\{styles.cardLabel\} title=\{item.name\}\>\{item.name\}/);
});
