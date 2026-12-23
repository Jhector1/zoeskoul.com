import {describe,it,expect} from "vitest";
import {editorMediaPage} from "./editorMediaPage";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application/project-file-types";
describe("bounded media gallery",()=>{
 it("never mounts more than the canonical row budget for thousands of assets",()=>{
  const assets=Array.from({length:5000},(_,i)=>`asset-${i}`),seen:string[]=[];
  for(let page=0;page<editorMediaPage(assets,0).pages;page++){
   const rows=editorMediaPage(assets,page);expect(rows.items.length).toBeLessThanOrEqual(ZOEBUILD_MEDIA_LIMITS.editorMediaPageRows);seen.push(...rows.items);
  }
  expect(seen).toEqual(assets);
 });
 it("clamps stale pages after a search or deletion",()=>{
  expect(editorMediaPage([1,2],100)).toMatchObject({items:[1,2],page:0,start:1,end:2});
  expect(editorMediaPage([],100)).toMatchObject({items:[],page:0,start:0,end:0});
 });
});
