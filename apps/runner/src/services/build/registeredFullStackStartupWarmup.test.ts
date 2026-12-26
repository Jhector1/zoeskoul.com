import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({events:[] as string[],hit:false,reason:"",outcomes:[] as string[],publication:true,survives:false,cleanupFails:false,record:{workspaceDir:null as string|null,containerId:null as string|null}}));
vi.mock("../../lib/env.js",()=>({env:{workspaceRoot:"/workspace-root"}}));
vi.mock("../docker/dockerClient.js",()=>({docker:{getImage:()=>({inspect:async()=>({Id:"sha256:"+"a".repeat(64)})})}}));
vi.mock("../execution/sandboxProfile.js",()=>({resolveSandboxProfile:()=>({image:"runtime"})}));
vi.mock("../workspace/createWorkspace.js",()=>({createWorkspace:async(files:unknown[],o:{onWorkspaceAllocated:(p:string)=>Promise<void>})=>{expect(files).toEqual([{path:"package.json",content:"registry manifest"},{path:"pnpm-lock.yaml",content:"registry lock"}]);f.events.push("workspace");await o.onWorkspaceAllocated("/workspace-root/owned");return "/workspace-root/owned";}}));
vi.mock("../workspace/workspacePermissions.js",()=>({ensureWorkspaceWritableForShellUser:async()=>{}}));
vi.mock("./tanstackPreviewDurableRecovery.js",()=>({createTanstackRecoveryJournal:()=>({runId:"run",current:f.record,write:async(update={})=>{Object.assign(f.record,update);},clear:async()=>{f.events.push("clear");}}),removeTanstackWorkspaceStrict:async()=>{f.events.push("cleanup");if(f.cleanupFails)throw Error("cleanup-failure");}}));
vi.mock("./registeredStarterDependencyLayer.js",()=>({registeredFullStackStartupLayer:()=>({key:"release-key",files:[{path:"package.json",content:"registry manifest"},{path:"pnpm-lock.yaml",content:"registry lock"}]})}));
vi.mock("./previewDependencyLayerStore.js",()=>({previewDependencyLayerStore:{lookup:async()=>({outcome:f.outcomes.shift()??(f.hit?"hit":"miss"),reason:f.reason,lease:f.hit?{release:()=>f.events.push("release")}:null})}}));
vi.mock("./tanstackPreviewDockerDriver.js",()=>({prepareTanstackPreviewDependencies:async(o:{key:string;pinPublishedForRuntime:boolean;install:()=>Promise<void>})=>{expect(o.key).toBe("release-key");expect(o.pinPublishedForRuntime).toBe(true);await o.install();f.events.push("publish");return {lease:f.publication?{release:()=>f.events.push("release")}:null};}}));
vi.mock("./executeProductionBuild.js",()=>({executeBuildStep:async(o:{command:readonly string[];strictCleanup:boolean;immutableImageId:string;onContainerCreated:(id:string)=>Promise<void>;onContainerRemoved:()=>Promise<void>})=>{expect(o.strictCleanup).toBe(true);expect(o.immutableImageId).toBe("sha256:"+"a".repeat(64));f.events.push(o.command[0]!);await o.onContainerCreated("container");if(f.survives)throw Error("executor-failure");await o.onContainerRemoved();}}));
vi.mock("./trustedBuildOperations.js",()=>({trustedPrismaNativeToolCommand:()=>["native-tool"]}));
vi.mock("./tanstackPreviewRuntimePolicy.js",()=>({TANSTACK_PREVIEW_INSTALL_COMMAND:["pnpm","install","--frozen-lockfile","--ignore-scripts"]}));
import { warmRegisteredFullStackAtStartup } from "./registeredFullStackStartupWarmup.js";
beforeEach(()=>{vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");f.events.length=0;f.hit=false;f.outcomes=[];f.reason="";f.publication=true;f.survives=false;f.cleanupFails=false;f.record.workspaceDir=null;f.record.containerId=null;});afterEach(()=>vi.unstubAllEnvs());
describe("registered full-stack startup warmup",()=>{
 it("does not touch Learning",async()=>{vi.stubEnv("RUNNER_EXECUTION_POOL","zoeskoul-learning");expect(await warmRegisteredFullStackAtStartup()).toBe("not-applicable");expect(f.events).toEqual([]);});
 it("verifies and releases a hit without allocating a workspace",async()=>{f.hit=true;expect(await warmRegisteredFullStackAtStartup()).toBe("hit");expect(f.events).toEqual(["release"]);});
 it("publishes before returning and cleans the exact workspace",async()=>{expect(await warmRegisteredFullStackAtStartup()).toBe("published");expect(f.events).toEqual(["workspace","pnpm","native-tool","publish","release","cleanup","clear"]);});
 it.each(["expired","corrupt"])("rebuilds %s via the trusted installer and retries interrupted publication",async reason=>{
   f.reason=reason;f.outcomes=[reason==="expired"?"rejected":"corrupt","miss"];f.publication=false;
   await expect(warmRegisteredFullStackAtStartup()).rejects.toThrow("PUBLICATION_UNAVAILABLE");
   f.publication=true;
   expect(await warmRegisteredFullStackAtStartup()).toBe("published");
   expect(f.events.filter(e=>e==="publish")).toHaveLength(2);
 });
 it("bounds storage retries and never installs into an unavailable store",async()=>{
   f.outcomes=Array(3).fill("unavailable");f.reason="EACCES";
   await expect(warmRegisteredFullStackAtStartup()).rejects.toThrow("EACCES");
   expect(f.events).toEqual([]);
   f.outcomes=["unavailable","miss"];
   expect(await warmRegisteredFullStackAtStartup()).toBe("published");
 });
 it("refuses readiness on publication failure",async()=>{f.publication=false;await expect(warmRegisteredFullStackAtStartup()).rejects.toThrow("REGISTERED_WARMUP_PUBLICATION_UNAVAILABLE");expect(f.events.slice(-2)).toEqual(["cleanup","clear"]);});
 it("preserves the journal on unconfirmed teardown",async()=>{f.survives=true;await expect(warmRegisteredFullStackAtStartup()).rejects.toThrow("REGISTERED_WARMUP_CLEANUP_UNCONFIRMED");expect(f.events).toEqual(["workspace","pnpm"]);expect(f.record.containerId).toBe("container");});
 it("refuses readiness on workspace cleanup failure",async()=>{f.cleanupFails=true;await expect(warmRegisteredFullStackAtStartup()).rejects.toThrow("cleanup-failure");expect(f.events.at(-1)).toBe("cleanup");expect(f.record.workspaceDir).not.toBeNull();});
});

it("gates warmup and the owner inventory listener on completed orphan recovery",async()=>{
 const {readFile}=await import("node:fs/promises");
 const entry=await readFile(new URL("../../server.ts",import.meta.url),"utf8");
 const reaped=entry.indexOf("await cleanupRunnerOrphansOnStartup()");
 const warmed=entry.indexOf("await warmRegisteredFullStackAtStartup()");
 expect(reaped).toBeGreaterThan(0);
 expect(warmed).toBeGreaterThan(reaped);
 expect(entry.indexOf("server.listen(")).toBeGreaterThan(warmed);
});
