import {describe,expect,it} from "vitest";
import {SharedFullStackPreviewRegistry} from "./sharedPreviewRegistry.js";
import {createPreviewMaintenanceDrainer} from "./previewMaintenanceDrain.js";

const identity={sourceFingerprint:"source",dependencyFingerprint:"dependencies",runtimeImageId:`sha256:${"a".repeat(64)}`,fingerprint:"identity"} as const;
const lease=(id:string,close:()=>Promise<void>)=>({id,ownerKey:"owner",buildProjectId:id,sourceVersion:1,identity,containerId:`container-${id}`,basePath:`/preview/${id}/`,createdAt:10,lastActivityAt:10,close});
describe("explicit preview maintenance",()=>{
  it("requires an intentional closed fence and settled work",async()=>{
    const registry=new SharedFullStackPreviewRegistry();let fenced=false,idle=true,calls=0;
    registry.register(lease("one",async()=>{calls++;}));
    const drain=createPreviewMaintenanceDrainer({registry,fenceClosed:()=>fenced,otherWorkIdle:()=>idle});
    expect(await drain()).toEqual({state:"fence-unavailable",remaining:1});fenced=true;idle=false;
    expect(await drain()).toEqual({state:"busy",remaining:1});idle=true;
    const finish=registry.beginProjectStart("owner","other");expect((await drain()).state).toBe("busy");finish();
    expect(calls).toBe(0);expect(await drain()).toEqual({state:"drained",remaining:0});expect(calls).toBe(1);
  });
  it("coalesces concurrent drain calls and retains resources until canonical close completes",async()=>{
    const registry=new SharedFullStackPreviewRegistry();let done!:()=>void,calls=0;
    registry.register(lease("one",async()=>{calls++;await new Promise<void>(r=>{done=r;});}));registry.register(lease("two",async()=>{calls++;}));
    const drain=createPreviewMaintenanceDrainer({registry,fenceClosed:()=>true,otherWorkIdle:()=>true});
    const first=drain(),second=drain();expect(first).toBe(second);expect(registry.count()).toBe(2);expect(calls).toBe(1);
    done();expect(await first).toEqual({state:"progress",remaining:1});expect(await drain()).toEqual({state:"drained",remaining:0});expect(calls).toBe(2);
  });
  it("never retires quarantined resources or loses a failed cleanup reservation",async()=>{
    const registry=new SharedFullStackPreviewRegistry();let calls=0;
    registry.register({...lease("bad",async()=>{calls++;}),basePath:"/quarantined/bad/"});
    const drain=createPreviewMaintenanceDrainer({registry,fenceClosed:()=>true,otherWorkIdle:()=>true});expect((await drain()).state).toBe("busy");expect(calls).toBe(0);
    await registry.close("bad");registry.register(lease("fail",async()=>{throw new Error("cleanup failed");}));
    await expect(drain()).rejects.toThrow("cleanup failed");expect(registry.count()).toBe(1);
  });
});
