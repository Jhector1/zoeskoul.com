import {describe,expect,it} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {applicationAssetFolders,mutateApplicationAssets} from "./applicationAssetMutation";
const base:WorkspaceStateV2={version:2,language:"web",nodes:[
  {id:"public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},
  {id:"media",kind:"folder",name:"media",parentId:"public",createdAt:1,updatedAt:1},
  {id:"photos",kind:"folder",name:"photos",parentId:"public",createdAt:1,updatedAt:1},
  {id:"code",kind:"file",name:"index.html",parentId:null,content:"<main/>",createdAt:1,updatedAt:1},
  {id:"image",kind:"file",name:"hero.png",parentId:"media",content:"",binary:{encoding:"base64",data:"AQID",sizeBytes:3,mimeType:"image/png"},createdAt:1,updatedAt:1},
],activeFileId:"image",entryFileId:"code",openTabs:["image","code"],expanded:["public","media"],stdin:"",leftPct:50};
const files=[{nodeId:"image",path:"public/media/hero.png"}];
const folder={nodeId:"photos",path:"public/photos"};
const id=()=>"new";
describe("Manage application source mutations",()=>{
  it("moves an existing binary without replacing bytes or identity",()=>{
    const next=mutateApplicationAssets(base,{action:"move",files,folder},2,id);
    expect(next.nodes.find(n=>n.id==="image")).toEqual({...base.nodes[4],parentId:"photos",updatedAt:2});
    expect(base.nodes[4]?.parentId).toBe("media");
  });
  it("deletes only selected source nodes and repairs active tabs",()=>{
    const next=mutateApplicationAssets(base,{action:"delete",files},2,id);
    expect(next.nodes.some(n=>n.id==="image")).toBe(false);
    expect(next.openTabs).toEqual(["code"]);expect(next.activeFileId).toBe("code");expect(next.entryFileId).toBe("code");
  });
  it("creates folders and renames with the original MIME",()=>{
    const next=mutateApplicationAssets(base,{action:"createFolder",folder,name:"covers"},2,id);
    expect(applicationAssetFolders(next)).toContainEqual({nodeId:"new",path:"public/photos/covers"});
    const renamed=mutateApplicationAssets(base,{action:"rename",files,name:"cover.png"},2,id);
    expect(renamed.nodes.find(n=>n.id==="image")?.name).toBe("cover.png");
    expect(()=>mutateApplicationAssets(base,{action:"rename",files,name:"cover.jpg"},2,id)).toThrow();
  });
  it("fails closed on stale paths, duplicate names, non-media and wrong folders",()=>{
    expect(()=>mutateApplicationAssets(base,{action:"delete",files:[{nodeId:"image",path:"public/old.png"}]},2,id)).toThrow();
    expect(()=>mutateApplicationAssets(base,{action:"delete",files:[{nodeId:"code",path:"index.html"}]},2,id)).toThrow();
    expect(()=>mutateApplicationAssets(base,{action:"move",files,folder:{...folder,path:"public/old"}},2,id)).toThrow();
    expect(()=>mutateApplicationAssets(base,{action:"createFolder",folder:{nodeId:"public",path:"public"},name:"media"},2,id)).toThrow();
  });
});
