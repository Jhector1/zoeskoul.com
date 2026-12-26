import {afterEach,describe,expect,it,vi} from "vitest";
import type {Request,Response,NextFunction} from "express";
import {ownerPreviewSessionsRoute} from "./build.previews.ownerSessions.js";
import {sharedFullStackPreviews} from "../services/build/sharedPreviewRegistry.js";
vi.mock("../services/build/tanstackPreviewCapacity.js",()=>({previewOwnerUsage:()=>({limit:2,pendingStarts:0,otherSessions:0})}));
const actor="u:"+"a".repeat(64),other="u:"+"b".repeat(64),id="preview_11111111-1111-4111-8111-111111111111";
function register(ownerKey=actor,previewId=id,buildProjectId="project-a"){
  sharedFullStackPreviews.register({id:previewId,ownerKey,buildProjectId,mode:"development",sourceVersion:1,containerId:"private-container",basePath:"/private",createdAt:1,lastActivityAt:1,
    identity:{sourceFingerprint:"source",dependencyFingerprint:"dependencies",runtimeImageId:"sha256:"+"a".repeat(64),fingerprint:"identity"},close:async()=>{}});
}
async function call(body:unknown,owner=actor){
  const req={body,header:(name:string)=>name==="x-actor-key"?owner:undefined} as unknown as Request;
  let status=0,payload:unknown;
  const res={status:(value:number)=>{status=value;return res;},json:(value:unknown)=>{payload=value;return res;}} as unknown as Response;
  await ownerPreviewSessionsRoute(req,res,vi.fn() as NextFunction);
  return {status,payload};
}
afterEach(async()=>{
  for(const lease of sharedFullStackPreviews.list())await sharedFullStackPreviews.close(lease.id);
  sharedFullStackPreviews.resetForTests();
});
describe("private owner preview sessions",()=>{
  it("returns only the requesting actor's minimal lease metadata",async()=>{
    register();register(other,"preview_22222222-2222-4222-8222-222222222222","foreign");
    expect(await call({action:"list"})).toEqual({status:200,payload:{ok:true,limit:2,pendingStarts:0,otherSessions:0,storage:null,sessions:[{buildProjectId:"project-a",previewId:id,state:"ready",storageBytes:null}]}});
    expect((await call({action:"list"},"operator")).status).toBe(403);
  });
  it("checks owner and project before publishing a stop",async()=>{
    register();
    const command={action:"stop",buildProjectId:"project-a",previewId:id};
    expect((await call(command,other)).status).toBe(404);
    expect((await call({...command,buildProjectId:"different"})).status).toBe(404);
    expect((await call({...command,ownerKey:other})).status).toBe(400);
    expect(sharedFullStackPreviews.count()).toBe(1);
    expect(await call(command)).toEqual({status:200,payload:{ok:true}});
    expect(sharedFullStackPreviews.count()).toBe(0);
    expect((await call({action:"resume",buildProjectId:"project-a"})).status).toBe(200);
  });
});
