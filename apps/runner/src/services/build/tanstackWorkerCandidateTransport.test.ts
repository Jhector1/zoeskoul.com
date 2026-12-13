import {createHash} from "node:crypto";
import {afterEach,describe,expect,it,vi} from "vitest";
import {encodeDetachedWorkerFrame,splitDetachedTanstackBuildRequest,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {detachedWorkerAdmissionAllowed,resolveWorkerCandidateFrame} from "./tanstackWorkerCandidateTransport";
import {assertTanstackWorkerBuildRequest} from "./tanstackWorkerBuildPolicy";
import {isResolvedDetachedTanstackSource} from "./tanstackDetachedMedia";
const actor="u:"+"a".repeat(64);
const raw=Buffer.alloc(2_592_859,7);
const source:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-worker",sourceVersion:60,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[
    {path:"package.json",content:JSON.stringify({packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"}})},
    {path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"},{path:"vite.config.ts",content:"export default {}"},
    {path:"tsconfig.json",content:"{}"},{path:"src/router.tsx",content:"export {}"},{path:"src/routes/__root.tsx",content:"export {}"}],
  binaryFiles:[{path:"public/clip.mp4",mimeType:"video/mp4",sizeBytes:raw.length,checksum:`sha256:${createHash("sha256").update(raw).digest("hex")}`,encoding:"base64",data:raw.toString("base64")}]};
const frame=(request=source)=>encodeDetachedWorkerFrame(splitDetachedTanstackBuildRequest(request).request,[raw]);
const enable=()=>{vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");};
afterEach(()=>vi.unstubAllEnvs());
describe("isolated Worker candidate transport",()=>{
  it("rejects wrong pool and invalid actors before decoding",async()=>{
    enable();
    expect(detachedWorkerAdmissionAllowed(actor)).toBe(true);
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoeskoul-learning");
    expect(detachedWorkerAdmissionAllowed(actor)).toBe(false);
    await expect(resolveWorkerCandidateFrame(Uint8Array.of(1),actor)).rejects.toThrow(/admission refused/);
    enable();
    for(const invalid of ["operator:bad","u:"+"a".repeat(63),"u:"+"z".repeat(64),""]){
      expect(detachedWorkerAdmissionAllowed(invalid)).toBe(false);
      await expect(resolveWorkerCandidateFrame(Uint8Array.of(1),invalid)).rejects.toThrow(/admission refused/);
    }
  });
  it("reconstructs exact bytes and admits only resolver-owned provenance to the existing Worker validator",async()=>{
    enable();const resolved=await resolveWorkerCandidateFrame(frame(),actor);
    expect(isResolvedDetachedTanstackSource(resolved)).toBe(true);
    expect(Buffer.from(resolved.binaryFiles![0]!.data,"base64").equals(raw)).toBe(true);
    expect(()=>assertTanstackWorkerBuildRequest(resolved)).not.toThrow();
    expect(()=>assertTanstackWorkerBuildRequest({...resolved})).toThrow();
  });
  it("rejects altered and trailing bytes without project-id allowlists",async()=>{
    enable();const bad=frame();bad[bad.length-1]=0;
    await expect(resolveWorkerCandidateFrame(bad,actor)).rejects.toThrow(/checksum mismatch/);
    await expect(resolveWorkerCandidateFrame(Buffer.concat([frame(),Buffer.from([0])]),actor)).rejects.toThrow();
    await expect(resolveWorkerCandidateFrame(frame({...source,buildProjectId:"another-owned-project"}),actor)).resolves.toMatchObject({buildProjectId:"another-owned-project"});
  });
});
