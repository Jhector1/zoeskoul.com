import { describe, expect, it } from "vitest";
import { ZOEBUILD_PREVIEW_RETENTION as retention } from "@zoeskoul/build-executor-contracts";
import { SharedFullStackPreviewRegistry, DevelopmentPreviewRevisionTransitionError } from "./sharedPreviewRegistry.js";

const identity={sourceFingerprint:"source",dependencyFingerprint:"dependencies",
  runtimeImageId:`sha256:${"a".repeat(64)}`,fingerprint:"identity"} as const;

function lease(id:string, ownerKey:string, buildProjectId:string, close:()=>Promise<void>, at=10) {
  return {id,ownerKey,buildProjectId,sourceVersion:1,identity,containerId:`container-${id}`,
    basePath:`/api/build/projects/${buildProjectId}/preview/${id}/content/${"a".repeat(32)}/`,
    createdAt:at,lastActivityAt:at,close};
}
describe("shared ZoeBuild preview leases",()=>{
  it("reports one explicit owner/project lifecycle state",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    expect(registry.stateForProject("owner","project")).toBe("idle");
    const finish=registry.beginProjectStart("owner","project");
    expect(registry.stateForProject("owner","project")).toBe("starting");
    expect(()=>registry.beginProjectStart("owner","project")).toThrow("transition");
    finish();
    registry.register({...lease("dev","owner","project",async()=>{},Date.now()),mode:"development"});
    expect(registry.stateForProject("owner","project")).toBe("ready");
    let release!:()=>void;
    const update=registry.withDevelopmentUpdate("dev",async()=>{
      await new Promise<void>(resolve=>{release=resolve;});
    });
    for(let i=0;i<10 && !release;i++)await Promise.resolve();
    expect(registry.stateForProject("owner","project")).toBe("updating");
    release();await update;
    await registry.close("dev");
    registry.register({...lease("fallback","owner","project",async()=>{},Date.now()),mode:"immutable"});
    expect(registry.stateForProject("owner","project")).toBe("controlled_fallback");
    await registry.close("fallback");
    registry.register({...lease("orphan","owner","project",async()=>{},Date.now()),
      mode:"development",basePath:"/quarantined/orphan/"});
    expect(registry.stateForProject("owner","project")).toBe("recovering");
  });
  it("counts all runtimes' live resources and owner scope",()=>{
    const registry=new SharedFullStackPreviewRegistry();
    registry.register(lease("one","owner-a","project-a",async()=>{}));
    registry.register(lease("two","owner-b","project-b",async()=>{}));
    expect(registry.count()).toBe(2);
    expect(registry.snapshot()).toEqual({active:2,closing:0,quarantined:0,totalReserved:2});
    expect(registry.countForOwner("owner-a")).toBe(1);
    expect(registry.countForOwner("owner-c")).toBe(0);
    expect(()=>registry.register(lease("one","owner-a","project-a",async()=>{}))).toThrow();
  });
  it("coalesces concurrent teardown and retains capacity until it finishes",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let calls=0;
    let complete!:()=>void;
    registry.register(lease("one","owner-a","project-a",async()=>{
      calls++;
      await new Promise<void>(resolve=>{complete=resolve;});
    }));
    const first=registry.close("one");
    const second=registry.close("one");
    expect(registry.count()).toBe(1);
    expect(registry.snapshot()).toMatchObject({active:1,closing:1});
    expect(calls).toBe(1);
    complete();
    await Promise.all([first,second]);
    expect(registry.count()).toBe(0);
  });
  it("waits for an active development update without treating it as unhealthy",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    registry.register({...lease("dev","owner","project",async()=>{},Date.now()),mode:"development"});
    let release!:()=>void;
    const update=registry.withDevelopmentUpdate("dev",async()=>
      new Promise<void>(resolve=>{release=resolve;}));
    for(let i=0;i<10 && !release;i++)await Promise.resolve();
    const settled=registry.waitForDevelopmentSettled("dev");
    let finished=false;void settled.then(()=>{finished=true;});
    await Promise.resolve();expect(finished).toBe(false);
    release();await update;
    expect((await settled)?.id).toBe("dev");
    expect(registry.stateForProject("owner","project")).toBe("ready");
  });
  it("fails closed on teardown failure and retries rather than losing reservation",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let calls=0;
    registry.register(lease("one","owner-a","project-a",async()=>{
      if (++calls === 1) throw Error("Docker temporarily unavailable");
    }));
    await expect(registry.close("one")).rejects.toThrow("Docker");
    expect(registry.count()).toBe(1);
    await registry.close("one");
    expect(registry.count()).toBe(0);
  });
  it("drains just one owner/project and expires idle or old leases",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    const stopped:string[]=[];
    for(const id of ["a","b","c"]){
      registry.register(lease(id,id==="c"?"other":"owner",id==="b"?"different":"project",async()=>{stopped.push(id)}));
    }
    expect(await registry.drain("owner","project")).toBe(1);
    expect(stopped).toEqual(["a"]);
    expect(registry.count()).toBe(2);
    await registry.sweep(200,50,100);
    expect(registry.count()).toBe(0);
  });
  it("rechecks recent activity after awaiting another lease's teardown",async()=>{
    const registry=new SharedFullStackPreviewRegistry();let release!:()=>void;
    registry.register({...lease("first","owner","a",()=>new Promise<void>(resolve=>{release=resolve;}),0),lastActivityAt:0});
    registry.register({...lease("second","owner","b",async()=>{},0),lastActivityAt:0});
    const sweep=registry.sweep(100,50,1000);
    await Promise.resolve();registry.touch("second",99);release();await sweep;
    expect(registry.get("first")).toBeNull();expect(registry.get("second")).not.toBeNull();
  });
  it("uses the canonical development idle window independently of immutable previews",async()=>{
    const registry=new SharedFullStackPreviewRegistry(),stopped:string[]=[];
    const start=1_000_000;
    registry.register({...lease("immutable","owner","one",async()=>{stopped.push("immutable")},start),mode:"immutable"});
    registry.register({...lease("development","owner","two",async()=>{stopped.push("development")},start),mode:"development"});
    const sweep=(now:number)=>registry.sweep(now,retention.immutableIdleMs,retention.immutableHardMs,retention.developmentHardMs,retention.developmentIdleMs);
    await sweep(start+retention.immutableIdleMs);
    expect(stopped).toEqual(["immutable"]);
    await sweep(start+retention.developmentIdleMs-1);
    expect(registry.get("development")).not.toBeNull();
    registry.touch("development",start+retention.developmentIdleMs-1);
    await sweep(start+retention.developmentIdleMs);
    expect(registry.get("development")).not.toBeNull();
    await sweep(start+2*retention.developmentIdleMs-1);
    expect(stopped).toEqual(["immutable","development"]);
  });
  it("preserves a development preview during an active update until the hard cap",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    registry.register({...lease("dev","owner","project",async()=>{},1),mode:"development"});
    let finish!:()=>void;
    const update=registry.withDevelopmentUpdate("dev",async()=>new Promise<void>(resolve=>{finish=resolve;}));
    for(let i=0;i<10&&!finish;i++)await Promise.resolve();
    try{
      await registry.sweep(retention.developmentIdleMs+2,retention.immutableIdleMs,retention.immutableHardMs,retention.developmentHardMs,retention.developmentIdleMs);
      expect(registry.get("dev")).not.toBeNull();
    }finally{finish();await update;}
    await registry.sweep(retention.developmentIdleMs+2,retention.immutableIdleMs,retention.immutableHardMs,retention.developmentHardMs,retention.developmentIdleMs);
    expect(registry.get("dev")).toBeNull();
  });
  it("keeps an active development lease across the immutable hard boundary but enforces its own hard cap",async()=>{
    const registry=new SharedFullStackPreviewRegistry(),stopped:string[]=[];
    registry.register({...lease("immutable","owner","one",async()=>{stopped.push("immutable")},0),mode:"immutable",lastActivityAt:190});
    registry.register({...lease("development","owner","two",async()=>{stopped.push("development")},0),mode:"development",lastActivityAt:190});
    await registry.sweep(200,50,100,300);
    expect(stopped).toEqual(["immutable"]);
    expect(registry.get("development")).not.toBeNull();
    registry.touch("development",390);
    await registry.sweep(400,50,100,300);
    expect(stopped).toEqual(["immutable","development"]);
  });
  it("lets cleanup win a concurrent health check and never crosses identity",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let finishHealth!:()=>void;
    let finishClose!:()=>void;
    registry.register(lease("one","owner-a","project-a",async()=>{
      await new Promise<void>(resolve=>{finishClose=resolve;});
    },Date.now()));
    const claim=registry.claimReusable({ownerKey:"owner-a",buildProjectId:"project-a",
      sourceVersion:1,identity,healthCheck:async()=>{
        await new Promise<void>(resolve=>{finishHealth=resolve;});
        return true;
      },maxLifetimeMs:60_000});
    await Promise.resolve();
    const closing=registry.close("one");
    finishHealth();
    await expect(claim).resolves.toBeNull();
    finishClose();
    await closing;

    registry.register(lease("two","owner-a","project-a",async()=>{},Date.now()));
    await expect(registry.claimReusable({ownerKey:"owner-b",buildProjectId:"project-a",
      sourceVersion:1,identity,healthCheck:async()=>true,maxLifetimeMs:60_000})).resolves.toBeNull();
    await expect(registry.claimReusable({ownerKey:"owner-a",buildProjectId:"project-a",
      sourceVersion:1,identity:{...identity,dependencyFingerprint:"different"},
      healthCheck:async()=>true,maxLifetimeMs:60_000})).resolves.toBeNull();
  });
});


describe("development lease isolation (not enabled by preview routes)",()=>{
  it("normalizes all existing callers to immutable and retains the mode on touch",()=>{
    const registry=new SharedFullStackPreviewRegistry();
    registry.register(lease("old","owner","project",async()=>{}));
    expect(registry.get("old")?.mode).toBe("immutable");
    registry.touch("old",Date.now());
    expect(registry.get("old")?.mode).toBe("immutable");
    expect(()=>registry.register({...lease("bad","owner","project",async()=>{}),
      mode:"other" as "immutable"})).toThrow("Invalid full-stack preview lease mode");
    expect(registry.count()).toBe(1);
  });
  it("never promotes a development lease through immutable reuse",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    let healthChecks=0;
    registry.register({...lease("dev","owner","project",async()=>{},Date.now()),
      mode:"development"});
    const reused=await registry.claimReusable({
      ownerKey:"owner",buildProjectId:"project",sourceVersion:1,identity,
      maxLifetimeMs:60_000,
      healthCheck:async()=>{healthChecks++;return true},
    });
    expect(reused).toBeNull();
    expect(healthChecks).toBe(0);
    expect(registry.snapshot().totalReserved).toBe(1);
    expect(await registry.drain("owner","project")).toBe(1);
    expect(registry.count()).toBe(0);
  });
  it("allows reuse of a matching immutable lease without claiming a development lease",async()=>{
    const registry=new SharedFullStackPreviewRegistry();
    registry.register({...lease("dev","owner","project",async()=>{},Date.now()),
      mode:"development"});
    registry.register(lease("immutable","owner","project",async()=>{},Date.now()));
    const reused=await registry.claimReusable({
      ownerKey:"owner",buildProjectId:"project",sourceVersion:1,identity,
      maxLifetimeMs:60_000,healthCheck:async()=>true,
    });
    expect(reused?.id).toBe("immutable");
    expect(reused?.mode).toBe("immutable");
    expect(registry.count()).toBe(2);
  });
});


describe("development preview reattachment identity and liveness",()=>{
  const maxLifetimeMs=60_000;
  function setup() {
    const registry=new SharedFullStackPreviewRegistry();
    const now=Date.now();
    registry.register({...lease("reattach","owner","project",async()=>{},now),
      mode:"development"});
    const input={ownerKey:"owner",buildProjectId:"project",sourceVersion:1,
      identity,maxLifetimeMs,healthCheck:async()=>true};
    return {registry,input};
  }
  it("reattaches the same live development lease without reserving a second slot",async()=>{
    const {registry,input}=setup();
    const first=await registry.claimDevelopmentReusable(input);
    const second=await registry.claimDevelopmentReusable(input);
    expect(first?.id).toBe("reattach");
    expect(second?.id).toBe("reattach");
    expect(registry.snapshot().totalReserved).toBe(1);
  });
  it("rejects cross-owner, project, revision, fingerprint and expired leases before health",async()=>{
    const {registry,input}=setup();
    let checks=0;
    const healthCheck=async()=>{checks++;return true};
    for(const override of [
      {ownerKey:"other"},{buildProjectId:"different"},
      {sourceVersion:2},{identity:{...identity,fingerprint:"not-current"}},
      {identity:{...identity,dependencyFingerprint:"not-current"}},
      {maxLifetimeMs:0},
    ]) {
      expect(await registry.claimDevelopmentReusable({...input,...override,
        healthCheck})).toBeNull();
    }
    expect(checks).toBe(0);
  });
  it("rejects a pending update or quarantined lease",async()=>{
    const {registry,input}=setup();
    let release!:()=>void;
    const pending=registry.withDevelopmentUpdate("reattach",async()=>{
      await new Promise<void>(resolve=>{release=resolve;});
    });
    for(let i=0;i<10 && !release;i++)await Promise.resolve();
    expect(release).toBeTypeOf("function");
    expect(await registry.claimDevelopmentReusable(input)).toBeNull();
    release();await pending;
    const active=registry.get("reattach")!;
    registry.register({...lease("quarantine","owner","project",async()=>{},Date.now()),
      mode:"development",basePath:"/quarantined/quarantine/"});
    expect(await registry.claimDevelopmentReusable({...input,
      sourceVersion:active.sourceVersion+1})).toBeNull();
  });
  it("never reattaches while cleanup wins a concurrent health check",async()=>{
    const {registry,input}=setup();
    let finishHealth!:()=>void;
    const claim=registry.claimDevelopmentReusable({...input,
      healthCheck:async()=>new Promise<boolean>(resolve=>{finishHealth=()=>resolve(true)})});
    await Promise.resolve();
    const closing=registry.close("reattach");
    finishHealth();
    expect(await claim).toBeNull();
    await closing;
  });
});


describe("Phase 4F5H10P lease generation and revision fence",()=>{
  function setup(){
    const registry=new SharedFullStackPreviewRegistry();
    registry.register({...lease("dev","owner","project",async()=>{},Date.now()),mode:"development"});
    return registry;
  }
  it("keeps health checks valid across concurrent resource touches",async()=>{
    const registry=setup();
    let finish!:(value:boolean)=>void;
    const probe=registry.checkLive("dev",()=>new Promise<boolean>(r=>{finish=r;}));
    await Promise.resolve();
    registry.touch("dev",Date.now());
    finish(true);
    await expect(probe).resolves.toBe(true);
  });
  it("returns the same healthy result to concurrent reuse callers",async()=>{
    const registry=setup();
    let count=0;
    let finish!:(value:boolean)=>void;
    const probe=()=>{count++;return new Promise<boolean>(r=>{finish=r;});};
    const a=registry.checkLive("dev",probe), b=registry.checkLive("dev",probe);
    await Promise.resolve();finish(true);
    expect(await Promise.all([a,b])).toEqual([true,true]);
    expect(count).toBe(1);
  });
  it("does not reuse an old generation's health result after a revision commit",async()=>{
    const registry=setup();
    let finish!:(value:boolean)=>void;
    const old=registry.checkLive("dev",()=>new Promise<boolean>(r=>{finish=r;}));
    await Promise.resolve();
    await registry.withDevelopmentUpdate("dev",async()=>{
      registry.commitDevelopmentUpdate("dev",{expectedVersion:1,expectedFingerprint:identity.fingerprint,
        nextVersion:2,nextIdentity:{...identity,fingerprint:"next",sourceFingerprint:"next-source"}});
    });
    let checks=0;
    const fresh=registry.checkLive("dev",async current=>{checks++;return current.sourceVersion===2;});
    finish(true);
    expect(await old).toBe(false);
    expect(await fresh).toBe(true);
    expect(checks).toBe(1);
  });
  it("commits a forward gap only against the exact active CAS and rejects regression",async()=>{
    const registry=setup();
    await registry.withDevelopmentUpdate("dev",async()=>{
      const nextIdentity={...identity,fingerprint:"latest",sourceFingerprint:"latest-source"};
      const args={expectedVersion:1,expectedFingerprint:identity.fingerprint,nextVersion:5,nextIdentity};
      expect(()=>registry.commitDevelopmentUpdate("dev",{...args,expectedVersion:2})).toThrow("stale");
      expect(()=>registry.commitDevelopmentUpdate("dev",{...args,nextVersion:1})).toThrow("Invalid");
      expect(registry.commitDevelopmentUpdate("dev",args).sourceVersion).toBe(5);
      expect(()=>registry.commitDevelopmentUpdate("dev",args)).toThrow("stale");
    });
    expect(registry.get("dev")?.sourceVersion).toBe(5);
  });
  it("invalidates an outstanding probe when the lease is quarantined",async()=>{
    const registry=setup();
    let finish!:(value:boolean)=>void;
    const old=registry.checkLive("dev",()=>new Promise<boolean>(r=>{finish=r;}));
    await Promise.resolve();
    await registry.withDevelopmentUpdate("dev",async()=>registry.quarantineDevelopmentUpdate("dev"));
    finish(true);
    expect(await old).toBe(false);
    expect(await registry.checkLive("dev",async()=>true)).toBe(false);
  });
  it("classifies revision transitions only for a matching live owner and project",async()=>{
    const registry=setup();
    const args={previewId:"dev",ownerKey:"owner",buildProjectId:"project",sourceVersion:1};
    expect(()=>registry.assertDevelopmentReadOpen({...args,sourceVersion:2})).toThrow(DevelopmentPreviewRevisionTransitionError);
    try{registry.assertDevelopmentReadOpen({...args,sourceVersion:2});throw Error("Unexpected read");}
    catch(error){expect(error).toMatchObject({reason:"stale"});}
    let finish!:()=>void;
    const pending=registry.withDevelopmentUpdate("dev",async()=>new Promise<void>(r=>{finish=r;}));
    await Promise.resolve();
    try {
      expect(()=>registry.assertDevelopmentReadOpen(args)).toThrow(DevelopmentPreviewRevisionTransitionError);
      try{registry.assertDevelopmentReadOpen(args);throw Error("Unexpected read");}
      catch(error){expect(error).toMatchObject({reason:"updating"});}
      for(const invalid of [{...args,ownerKey:"other"},{...args,buildProjectId:"other"},{...args,sourceVersion:0}]) {
        try {registry.assertDevelopmentReadOpen(invalid);throw new Error("Unexpected read");}
        catch(error){expect(error).not.toBeInstanceOf(DevelopmentPreviewRevisionTransitionError);expect((error as Error).message).toBe("Preview not found.");}
      }
    } finally {finish();await pending;}
    expect(registry.assertDevelopmentReadOpen(args).sourceVersion).toBe(1);
    await registry.close("dev");
    expect(()=>registry.assertDevelopmentReadOpen(args)).toThrow("Preview not found.");
  });
});
