import {createHash} from "node:crypto";
import {afterEach,describe,expect,it,vi} from "vitest";
import {decodeDetachedWorkerFrame,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {detachedWorkerBody} from "./zoeTanstackWorkerTransport";
const bytes=Buffer.from("native video fixture");
const source:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-worker",sourceVersion:60,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],
  binaryFiles:[{path:"public/clip.mp4",mimeType:"video/mp4",sizeBytes:bytes.length,encoding:"base64",data:bytes.toString("base64"),checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`}]};
afterEach(()=>vi.unstubAllEnvs());
describe("server-only detached candidate encoder",()=>{
  it("uses detached transport whenever binary source requires it, without a rollout gate",()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED","false");
    expect(decodeDetachedWorkerFrame(new Uint8Array(detachedWorkerBody(source)!)).request.sourceVersion).toBe(60);
    expect(detachedWorkerBody({...source,binaryFiles:[]})).toBeUndefined();
  });
  it("sends exact raw bytes and rejects a changed checksum before network",()=>{
    vi.stubEnv("ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED","true");
    const decoded=decodeDetachedWorkerFrame(new Uint8Array(detachedWorkerBody(source)!));
    expect(decoded.request.sourceVersion).toBe(60);expect(Buffer.from(decoded.binary[0]!).equals(bytes)).toBe(true);
    expect(()=>detachedWorkerBody({...source,binaryFiles:[{...source.binaryFiles![0]!,checksum:"sha256:"+"0".repeat(64)}]})).toThrow(/manifest/);
  });
});
