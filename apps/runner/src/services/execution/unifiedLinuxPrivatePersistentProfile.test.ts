import { describe, expect, it } from "vitest";
import { linuxCapabilities, type LinuxCapability, type LinuxPolicy } from "./unifiedLinuxPolicy.js";
import { privatePersistentProfile, privatePersistentAdminAck, privatePersistentAdminImage, privatePersistentStandardImage } from "./unifiedLinuxPrivatePersistentProfile.js";
const env={NODE_ENV:"development",RUNNER_EXECUTION_POOL:"zoeskoul-learning",ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_PROOF:"true"};
const adminEnv={...env,ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_ADMIN_ACK:privatePersistentAdminAck};
function policy(keys:LinuxCapability[],pids=64):LinuxPolicy{return {capabilities:Object.fromEntries(linuxCapabilities.map(k=>[k,keys.includes(k)])) as LinuxPolicy["capabilities"],limits:{maxTerminals:2,memoryMiB:512,cpuMillicores:500,pids,diskMiB:512,idleMinutes:10,lifetimeMinutes:60}};}
const standard=policy(["persistentStorage"]),admin=policy(["persistentStorage","administrator","rootSafePersistence"],256);
describe("private persistent Docker profile",()=>{
  it("preserves the exact standard security profile",()=>expect(privatePersistentProfile(standard,env)).toEqual({mode:"standard",image:privatePersistentStandardImage,user:"1000:1000",workdir:"/workspace",capAdd:["CHOWN"],securityOpt:["no-new-privileges"],guestHelpers:true}));
  it("does not elevate standard even with admin acknowledgement",()=>expect(privatePersistentProfile(standard,adminEnv).mode).toBe("standard"));
  it("requires explicit root acknowledgement",()=>expect(()=>privatePersistentProfile(admin,env)).toThrow("PERSISTENT_PRIVATE_POLICY_DENIED"));
  it("requires root-safe persistence capability",()=>expect(()=>privatePersistentProfile(policy(["persistentStorage","administrator"]),adminEnv)).toThrow());
  it("rejects root-safe capability without administrator",()=>expect(()=>privatePersistentProfile(policy(["persistentStorage","rootSafePersistence"]),adminEnv)).toThrow());
  it("uses pinned root identity without guest helper trust or dangerous capabilities",()=>{const p=privatePersistentProfile(admin,adminEnv);expect(p.image).toBe(privatePersistentAdminImage);expect(p.user).toBe("0:0");expect(p.guestHelpers).toBe(false);expect(p.securityOpt).toEqual([]);for(const cap of ["SYS_ADMIN","MKNOD","NET_RAW","SYS_MODULE"])expect(p.capAdd).not.toContain(cap);});
  for(const k of ["systemd","repositoryAccess","protectedEgress","workspaceSync","rootSafeWorkspaceSync","webPreview","reset"] as const)it(`rejects unverified ${k}`,()=>expect(()=>privatePersistentProfile(policy(["persistentStorage","administrator","rootSafePersistence",k]),adminEnv)).toThrow());
  it("rejects production",()=>expect(()=>privatePersistentProfile(admin,{...adminEnv,NODE_ENV:"production"})).toThrow());
  it("rejects ZoeBuild",()=>expect(()=>privatePersistentProfile(admin,{...adminEnv,RUNNER_EXECUTION_POOL:"zoebuild"})).toThrow());
  it("rejects missing proof switch",()=>expect(()=>privatePersistentProfile(admin,{...adminEnv,ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_PROOF:"false"})).toThrow());
  it("does not expand standard PID limits",()=>expect(()=>privatePersistentProfile(policy(["persistentStorage"],65),adminEnv)).toThrow());
  it("rejects excessive admin PID limits",()=>expect(()=>privatePersistentProfile(policy(["persistentStorage","administrator","rootSafePersistence"],257),adminEnv)).toThrow());
});
