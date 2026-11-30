import {describe,expect,it} from "vitest";
import {createDevelopmentPreviewBrowserSession} from "./reactPreviewDevelopmentBrowserSession";
import {createDevelopmentPreviewEditorLifecycle} from "./reactPreviewDevelopmentEditorLifecycle";

const previewId="preview_11111111-1111-4111-8111-111111111111";
const documentUrl=`/api/build/projects/project/preview/${previewId}/development/content/dpg1.${"A".repeat(43)}/`;
const reply=(body:Record<string,unknown>,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
const flush=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
function fixture(options:{code?:string;recover?:"advanced"|"failed";updateConflict?:boolean}={}) {
  let now=0,paused=false,refreshes=0,failures=0;
  const calls:{operation:string;version:number}[]=[];
  const published:number[]=[];
  let rejectRenewal:()=>void=()=>{throw Error("No renewal in flight");};
  const controller=createDevelopmentPreviewBrowserSession({buildProjectId:"project",now:()=>now,
    fetchClient:async(path,init)=>{
      const operation=path.split("/").pop()!;
      const {sourceVersion}=JSON.parse(String(init.body));
      calls.push({operation,version:sourceVersion});
      if(operation==="start")return reply({ok:true,sourceVersion,previewId});
      if(operation==="read-access")return reply({ok:true,sourceVersion,documentUrl,basePath:documentUrl});
      if(operation==="update")return options.updateConflict?reply({ok:false,code:"BUILD_PREVIEW_RESTART_REQUIRED"},409):reply({ok:true,sourceVersion,action:"updated",grantRenewed:true});
      if(operation==="renew-access")return new Promise<Response>(resolve=>{
        rejectRenewal=()=>resolve(reply({ok:false,code:options.code??"BUILD_PREVIEW_SOURCE_CONFLICT"},409));
      });
      throw Error("Unexpected operation");
    }});
  const lifecycle=createDevelopmentPreviewEditorLifecycle({controller,renewalPaused:()=>paused,
    onDocument:d=>published.push(d.sourceVersion),onWaiting:()=>{},onFailure:()=>{failures++;},
    recoverAdmission:async()=>{refreshes++;return options.recover??"failed";},recoveryDelay:async()=>{}});
  return {controller,lifecycle,calls,published,due:()=>{now=60_001;},pause:(v:boolean)=>{paused=v;},
    conflict:()=>rejectRenewal(),refreshes:()=>refreshes,failures:()=>failures};
}
const start=async(f:ReturnType<typeof fixture>)=>{f.lifecycle.savedRevision(52,true);await flush();expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(52);f.due();};
const operations=(f:ReturnType<typeof fixture>)=>f.calls.map(c=>`${c.operation}:${c.version}`);
const initial=["start:52","read-access:52"];

describe("preview renewal versus authoritative source save",()=>{
  it("does not start renewal while a local save is in flight",async()=>{
    const f=fixture();await start(f);f.pause(true);await f.lifecycle.renewIfDue();
    expect(operations(f)).toEqual(initial);
    f.lifecycle.savedRevision(53,true);await flush();
    expect(operations(f)).toEqual([...initial,"update:53"]);expect(f.published).toEqual([52,53]);f.lifecycle.dispose();
  });
  it("holds a conflicted renewal privately until a newer saved version arrives",async()=>{
    const f=fixture();await start(f);const renewal=f.lifecycle.renewIfDue();f.pause(true);f.conflict();await renewal;
    expect(f.controller.snapshot()).toBe(null);expect(f.lifecycle.readyDocument()).toBe(null);
    f.lifecycle.savedRevision(52,true);await f.lifecycle.renewIfDue();
    expect(operations(f)).toEqual([...initial,"renew-access:52"]);expect(f.refreshes()).toBe(0);
    f.lifecycle.savedRevision(53,true);await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52","update:53"]);expect(f.published).toEqual([52,53]);f.lifecycle.dispose();
  });
  it("updates the newest version when it arrives before the renewal response",async()=>{
    const f=fixture();await start(f);const renewal=f.lifecycle.renewIfDue();f.lifecycle.savedRevision(53,true);f.lifecycle.savedRevision(54,true);f.conflict();await renewal;await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52","update:54"]);expect(f.published).toEqual([52,54]);f.lifecycle.dispose();
  });
  it("uses one existing authoritative refresh for an external save",async()=>{
    const f=fixture({recover:"advanced"});await start(f);const renewal=f.lifecycle.renewIfDue();f.conflict();await renewal;
    await f.lifecycle.renewIfDue();await f.lifecycle.renewIfDue();expect(f.refreshes()).toBe(1);
    expect(f.lifecycle.readyDocument()).toBe(null);f.lifecycle.savedRevision(53,true);await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52","update:53"]);f.lifecycle.dispose();
  });
  it("fails closed if the authoritative refresh cannot establish a newer head",async()=>{
    const f=fixture();await start(f);const renewal=f.lifecycle.renewIfDue();f.conflict();await renewal;await f.lifecycle.renewIfDue();
    expect(f.failures()).toBe(1);expect(f.lifecycle.readyDocument()).toBe(null);expect(operations(f)).toEqual([...initial,"renew-access:52"]);f.lifecycle.dispose();
  });
  it("does not weaken the existing explicit restart-required path",async()=>{
    const f=fixture({updateConflict:true});await start(f);const renewal=f.lifecycle.renewIfDue();f.conflict();await renewal;f.lifecycle.savedRevision(53,true);await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52","update:53","start:53","read-access:53"]);expect(f.published).toEqual([52,53]);f.lifecycle.dispose();
  });
  it("does not treat an unclassified 409 as a proven source conflict",async()=>{
    const f=fixture({code:"BUILD_PREVIEW_RESTART_REQUIRED"});await start(f);const renewal=f.lifecycle.renewIfDue();f.conflict();await renewal;await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52","start:52","read-access:52"]);f.lifecycle.dispose();
  });
  it("does not retain a usable candidate after disposal during renewal",async()=>{
    const f=fixture();await start(f);const renewal=f.lifecycle.renewIfDue();f.lifecycle.dispose();f.conflict();await renewal;f.lifecycle.savedRevision(53,true);await flush();
    expect(operations(f)).toEqual([...initial,"renew-access:52"]);expect(f.controller.snapshot()).toBe(null);expect(f.published).toEqual([52]);
  });
});
