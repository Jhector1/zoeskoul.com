import { afterEach, describe, expect, it, vi } from "vitest";
import { BuildPreparationError, createRegisteredProductionBuildJob, createRegisteredDetachedProductionBuildJob, createRegisteredWorkerVerificationJob } from "./index";
import { fresh, withLock, withSignedLock, specification, projectId, secret } from "./tanstackTestFixtures";

afterEach(() => vi.unstubAllEnvs());
const run = (workspace: ReturnType<typeof fresh>, buildProjectId = projectId) =>
  createRegisteredProductionBuildJob({ buildProjectId, specification, workspace, sourceVersion: 4 });

describe("trusted TanStack Start preview build request", () => {
  it("emits a command-free authenticated request for the canonical Worker stack", () => {
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const request=run(withSignedLock());
    expect(request).toMatchObject({operation:"production-build",stackId:"tanstack-start-v1",
      templateId:"tanstack-start-v1",sourceVersion:4,buildProjectId:projectId});
    expect(request.files.map(f=>f.path)).toContain("zoebuild-dependency-approval.json");
    expect(JSON.stringify(request)).not.toContain('"command":');
  });
  it("rejects an unsealed lockfile, even when it matches the trusted starter", () => {
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    expect(()=>run(withLock())).toThrow(BuildPreparationError);
    expect(()=>run(fresh())).toThrow(BuildPreparationError);
  });
  it("rejects a signed source changed after approval or signed for another project", () => {
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    expect(()=>run(withSignedLock(fresh(),"lockfileVersion: '9.0'\n"), "another-project"))
      .toThrow(BuildPreparationError);
    const signed=withSignedLock();
    const changed={...signed,nodes:signed.nodes.map(n=>
      n.kind==="file" && n.name==="pnpm-lock.yaml" ? {...n,content:n.content+"tampered\n"} : n)};
    expect(()=>run(changed)).toThrow(BuildPreparationError);
  });
});

describe("managed image source is materialized as binary bytes", () => {
  const image = {
    encoding:"base64" as const, data:"YWJj",mimeType:"image/png",
    sizeBytes:3,checksum:`sha256:${"a".repeat(64)}`,
  };
  it("keeps verified images separate from text and preserves original path", () => {
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const workspace=withSignedLock();
    const withImage={...workspace,nodes:[...workspace.nodes,{
      id:"png-node",kind:"file" as const,name:"pilot-red.png",parentId:null,
      content:"",binary:image,createdAt:2,updatedAt:2,
    }]};
    const request=run(withImage);
    expect(request.binaryFiles).toMatchObject([{path:"pilot-red.png",data:"YWJj"}]);
    expect(request.files.some(file=>file.path==="pilot-red.png")).toBe(false);
  });
  it("rejects an unhydrated PNG instead of creating an empty text file", () => {
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const workspace=withSignedLock();
    const withImage={...workspace,nodes:[...workspace.nodes,{
      id:"png-node",kind:"file" as const,name:"pilot-red.png",parentId:null,
      content:"",createdAt:2,updatedAt:2,
    }]};
    expect(()=>run(withImage)).toThrow(BuildPreparationError);
  });
});


describe("detached preparation uses the same signed dependency gate",()=>{
  it("prepares a public MP4 as a descriptor and preserves exact binary data",()=>{
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const workspace=withSignedLock();
    const parent=workspace.nodes.find(n=>n.kind==="folder"&&n.name==="public"&&n.parentId===null);
    const withVideo={...workspace,nodes:[...workspace.nodes,...(parent?[]:[{id:"native-public",kind:"folder" as const,name:"public",parentId:null,createdAt:2,updatedAt:2}]),{
      id:"native-video",kind:"file" as const,name:"native-video.mp4",parentId:parent?.id??"native-public",content:"",createdAt:2,updatedAt:2,
      binary:{encoding:"base64" as const,data:"YWJj",mimeType:"video/mp4",sizeBytes:3,checksum:"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
    }]};
    const input={buildProjectId:projectId,specification,workspace:withVideo,sourceVersion:4};
    const prepared=createRegisteredDetachedProductionBuildJob(input);
    expect(prepared.request.binaryManifest).toMatchObject([{path:"public/native-video.mp4",mimeType:"video/mp4",sizeBytes:3}]);
    expect(prepared.binaryFiles[0]?.data).toBe("YWJj");
    expect(()=>createRegisteredProductionBuildJob(input)).toThrow(BuildPreparationError);
    const hosted=createRegisteredProductionBuildJob(input,{detachedTransport:true});
    expect(hosted.binaryFiles).toEqual(prepared.binaryFiles);
    expect(hosted.files).toEqual(prepared.request.files);
    expect(()=>createRegisteredProductionBuildJob({...input,sourceVersion:0},{detachedTransport:true})).toThrow(BuildPreparationError);
    expect(()=>createRegisteredProductionBuildJob({...input,workspace:withLock()},{detachedTransport:true})).toThrow(BuildPreparationError);
    expect(()=>createRegisteredDetachedProductionBuildJob({...input,buildProjectId:"other-project"})).toThrow(BuildPreparationError);
    // Detached media is canonical in V1. A retired environment flag must not
    // change the authorized Worker transport or its exact binary payload.
    for (const retiredFlag of [undefined, "false", "true"]) {
      vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED", retiredFlag);
      const worker = createRegisteredWorkerVerificationJob(input);
      expect(worker.binaryFiles).toEqual(prepared.binaryFiles);
      expect(worker.files.some(file => file.path === "public/native-video.mp4")).toBe(false);
    }
    expect(()=>createRegisteredWorkerVerificationJob({...input,buildProjectId:"other-project"})).toThrow(BuildPreparationError);
    expect(()=>createRegisteredWorkerVerificationJob({...input,workspace:withLock()})).toThrow(BuildPreparationError);
  });

  it("reports safe actionable reasons for detached-media validation failures",()=>{
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const workspace=withSignedLock();
    const parent=workspace.nodes.find(n=>n.kind==="folder"&&n.name==="public"&&n.parentId===null);
    const withInvalidVideo={...workspace,nodes:[...workspace.nodes,...(parent?[]:[{id:"native-public",kind:"folder" as const,name:"public",parentId:null,createdAt:2,updatedAt:2}]),{
      id:"native-video-invalid",kind:"file" as const,name:"native-video.mp4",parentId:parent?.id??"native-public",content:"",createdAt:2,updatedAt:2,
      binary:{encoding:"base64" as const,data:"YWJj",mimeType:"video/webm",sizeBytes:3,checksum:"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
    }]};
    const input={buildProjectId:projectId,specification,workspace:withInvalidVideo,sourceVersion:4};
    for(const prepare of [createRegisteredDetachedProductionBuildJob,createRegisteredWorkerVerificationJob]){
      try { prepare(input); throw new Error("Expected detached media validation to reject mismatched MIME metadata."); }
      catch(error) {
        expect(error).toBeInstanceOf(BuildPreparationError);
        expect((error as Error).message).toContain("unsupported extension or MIME type");
        expect((error as Error).message).not.toContain("native-video-invalid");
      }
    }
  });
});
