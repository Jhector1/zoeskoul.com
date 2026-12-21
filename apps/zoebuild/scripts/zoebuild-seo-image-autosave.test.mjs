import test from "node:test";
import assert from "node:assert/strict";
import {seoSavePayload,mergeSeoSaveResult} from "../src/lib/build/projectSeoSaveClient.ts";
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
