import {describe,expect,it} from "vitest";
import {PreviewUserPausedError,SharedFullStackPreviewRegistry} from "./sharedPreviewRegistry.js";
const identity={sourceFingerprint:"source",dependencyFingerprint:"deps",runtimeImageId:"sha256:"+"a".repeat(64),fingerprint:"identity"};
function add(registry:SharedFullStackPreviewRegistry,id:string,ownerKey:string,buildProjectId:string,close:()=>Promise<void>){
  registry.register({id,ownerKey,buildProjectId,sourceVersion:1,identity,containerId:id,basePath:"/preview",mode:"development",createdAt:10,lastActivityAt:10,close});
}
describe("user-selected preview stop",()=>{
  it("keeps a slot reserved until teardown and fences automatic restarts",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let finish!:()=>void;
    add(registry,"a","owner","a",()=>new Promise<void>(resolve=>{finish=resolve;}));
    add(registry,"b","owner","b",async()=>{});
    const pending=registry.stopForOwner("owner","a","a");
    expect(registry.countForOwner("owner")).toBe(2);
    expect(registry.stateForProject("owner","a")).toBe("closing");
    expect(()=>registry.beginProjectStart("owner","a")).toThrow(PreviewUserPausedError);
    expect(()=>registry.resumeForOwner("owner","a")).toThrow("teardown unconfirmed");
    finish();await pending;
    expect(registry.countForOwner("owner")).toBe(1);
    expect(registry.get("b")?.id).toBe("b");
    expect(()=>registry.beginProjectStart("owner","a")).toThrow(PreviewUserPausedError);
    await registry.stopForOwner("owner","a","a"); // confirmed retry
    registry.beginProjectStart("owner","c")();
    registry.resumeForOwner("owner","a");
    registry.beginProjectStart("owner","a")();
  });
  it("rejects foreign owner, project mismatch and active project-start transitions",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    add(registry,"a","owner","a",async()=>{});
    await expect(registry.stopForOwner("other","a","a")).rejects.toThrow("not found");
    await expect(registry.stopForOwner("owner","b","a")).rejects.toThrow("not found");
    const finish=registry.beginProjectStart("owner","a");
    await expect(registry.stopForOwner("owner","a","a")).rejects.toThrow("transition active");
    finish();
    expect(registry.count()).toBe(1);
    registry.beginProjectStart("owner","a")();
  });
  it("retains the failed teardown and retries that exact lease",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let attempts=0;
    add(registry,"a","owner","a",async()=>{if(++attempts===1)throw Error("cleanup failed");});
    await expect(registry.stopForOwner("owner","a","a")).rejects.toThrow("cleanup failed");
    expect(registry.count()).toBe(1);
    expect(()=>registry.beginProjectStart("owner","a")).toThrow(PreviewUserPausedError);
    await registry.stopForOwner("owner","a","a");
    expect(registry.count()).toBe(0);
    registry.resumeForOwner("owner","a");
    add(registry,"new","owner","a",async()=>{});
    await expect(registry.stopForOwner("owner","a","a")).rejects.toThrow("not found");
    expect(registry.get("new")?.id).toBe("new");
  });
});
