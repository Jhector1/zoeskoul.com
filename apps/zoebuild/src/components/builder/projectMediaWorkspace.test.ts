import {describe,expect,it} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {hasRetiredPrivateMediaProjection} from "./projectMediaWorkspace";
const id="__zoebuild_private_media_v1__asset_asset_"+"a".repeat(32);
const source:WorkspaceStateV2={version:2,language:"web",nodes:[
  {id:"page",kind:"file",name:"index.tsx",parentId:null,content:"export default 1",createdAt:1,updatedAt:1},
],entryFileId:"page",activeFileId:"page",openTabs:["page"],stdin:"",expanded:[],leftPct:26};
describe("Code contains application source only",()=>{
  it("accepts ordinary source and explicit imported application images",()=>{
    expect(hasRetiredPrivateMediaProjection(source)).toBe(false);
    expect(hasRetiredPrivateMediaProjection({...source,nodes:[...source.nodes,
      {id:"zoebuild_app_media_asset_"+"a".repeat(32),kind:"file",name:"hero.png",parentId:null,content:"",createdAt:1,updatedAt:1}]})).toBe(false);
  });
  it("rejects stale private file and folder nodes",()=>{
    expect(hasRetiredPrivateMediaProjection({...source,nodes:[...source.nodes,
      {id,kind:"folder",name:"images",parentId:null,createdAt:1,updatedAt:1}]})).toBe(true);
  });
  it("rejects source under a stale virtual parent",()=>{
    expect(hasRetiredPrivateMediaProjection({...source,nodes:source.nodes.map(node=>({...node,parentId:id}))})).toBe(true);
  });
  it("rejects virtual editor metadata even without projected nodes",()=>{
    for(const change of [{activeFileId:id},{entryFileId:id},{openTabs:[id]},{expanded:[id]}])
      expect(hasRetiredPrivateMediaProjection({...source,...change})).toBe(true);
  });
});
