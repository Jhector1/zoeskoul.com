import {describe,expect,it,vi} from "vitest";
import {createDevelopmentPreviewBrowserSession} from "./reactPreviewDevelopmentBrowserSession";
import {createDevelopmentPreviewEditorLifecycle} from "./reactPreviewDevelopmentEditorLifecycle";
const previewId="preview_11111111-1111-4111-8111-111111111111";
const project="project-123";
const url="https://p-ojsxg5anz2he5i-ca978112ca.preview.test/";
const admissionUrl=url+".well-known/zoebuild/admit";
const challengeToken="dpa1."+"a".repeat(43);
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
function fixture(maintenancePaused?:()=>boolean){
 let draining=true,release:()=>void=()=>{};const starts:number[]=[];
 const fetchClient=vi.fn(async(path:string,init:RequestInit)=>{
  const {sourceVersion}=JSON.parse(String(init.body));
  if(path.endsWith("/start")){starts.push(sourceVersion);return draining?json({ok:false,code:"BUILD_PREVIEW_PROJECT_DRAINING"},503):json({ok:true,previewId,sourceVersion});}
  return json({ok:true,sourceVersion,documentUrl:url,basePath:url,admissionUrl,challengeToken,challengeExpiresInMs:30000});
 });
 const controller=createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient});
 const onWaiting=vi.fn(),onDocument=vi.fn(),onFailure=vi.fn();
 const lifecycle=createDevelopmentPreviewEditorLifecycle({controller,onWaiting,onDocument,onFailure,maintenancePaused,maintenanceDelay:()=>new Promise<void>(resolve=>{release=resolve;})});
 return {starts,fetchClient,lifecycle,onWaiting,onDocument,onFailure,release:()=>{draining=false;release();}};
}
describe("authenticated preview maintenance recovery",()=>{
 it("does not retry a drained obsolete revision during local promotion",async()=>{
  let paused=true;const f=fixture(()=>paused);f.lifecycle.savedRevision(3,true);await flush();
  f.lifecycle.savedRevision(3,true);await f.lifecycle.renewIfDue();await f.lifecycle.renewIfDue();await flush();expect(f.starts).toEqual([3]);
  f.release();f.lifecycle.savedRevision(4,true);await flush();expect(f.starts).toEqual([3,4]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(4);f.lifecycle.dispose();
 });
 it("retries the current saved revision after a local operation ends without saving",async()=>{
  let paused=true;const f=fixture(()=>paused);f.lifecycle.savedRevision(3,true);await flush();await f.lifecycle.renewIfDue();expect(f.starts).toEqual([3]);
  f.release();paused=false;await f.lifecycle.renewIfDue();await flush();expect(f.starts).toEqual([3,3]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(3);f.lifecycle.dispose();
 });
 it("waits for barrier release then starts the saved revision without AI or fallback",async()=>{const f=fixture();f.lifecycle.savedRevision(3,true);await flush();expect(f.starts).toEqual([3]);expect(f.onFailure).not.toHaveBeenCalled();expect(f.lifecycle.readyDocument()).toBeNull();f.release();await flush();expect(f.starts).toEqual([3,3]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(3);f.lifecycle.dispose();});
 it("uses the latest saved head after the barrier",async()=>{const f=fixture();f.lifecycle.savedRevision(3,true);await flush();f.lifecycle.savedRevision(4,true);f.release();await flush();expect(f.starts).toEqual([3,4]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(4);f.lifecycle.dispose();});
 it("does not restart after disposal",async()=>{const f=fixture();f.lifecycle.savedRevision(3,true);await flush();f.lifecycle.dispose();f.release();await flush();expect(f.starts).toEqual([3]);expect(f.onDocument).not.toHaveBeenCalled();});
 it("does not retry a generic startup failure",async()=>{const f=fixture();f.fetchClient.mockResolvedValueOnce(json({ok:false,code:"BUILD_PREVIEW_START_UNAVAILABLE"},503));f.lifecycle.savedRevision(3,true);await flush();expect(f.onFailure).toHaveBeenCalledOnce();expect(f.fetchClient).toHaveBeenCalledOnce();f.lifecycle.dispose();});
});
