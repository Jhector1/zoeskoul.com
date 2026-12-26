import {createHash} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {prepareTanstackWorkerEditCandidate,verifyTanstackWorkerEditCandidate} from "./zoeTanstackWorkerCandidate";
const hash=(bytes:string|Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const path=`public/images/asset_${"a".repeat(32)}.png`;
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=","base64");
const asset={path,encoding:"base64" as const,data:png.toString("base64"),mimeType:"image/png" as const,sizeBytes:png.length,checksum:`sha256:${hash(png)}`};
const old="import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>Old</main>});";
const updated=`import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <img src={import.meta.env.BASE_URL + '${path.slice(7)}'}/>});`;
const nodes=[{id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},{id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},...[["router","router.tsx","src","export const router = {};"],["root","__root.tsx","routes","export const Route = {};"],["page","index.tsx","routes",old]].map(([id,name,parentId,content])=>({id,kind:"file",name,parentId,content,createdAt:1,updatedAt:1}))];
const workspace={version:2,language:"web",nodes,activeFileId:"page",entryFileId:"page",openTabs:["page"],expanded:[],leftPct:30,stdin:""} as unknown as WorkspaceStateV2;
type Input=Parameters<typeof verifyTanstackWorkerEditCandidate>[0];
type Deps=NonNullable<Input["dependencies"]>;
const input:Input={userId:"owner-1",buildProjectId:"project-1",sourceVersion:7,verificationId:"placement-1",workspace,edits:[{path:"src/routes/index.tsx",content:updated,beforeSha256:hash(old)}],specification:{} as Input["specification"],requiredPublicAsset:{path,checksum:asset.checksum}};
const request={protocolVersion:1 as const,operation:"production-build" as const,stackId:"tanstack-start-v1" as const,templateId:"tanstack-start-v1" as const,buildProjectId:"project-1",sourceVersion:7,files:[{path:"src/routes/index.tsx",content:updated},{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\n"}],binaryFiles:[asset]};
const snapshotSha256=hash(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles}));
function execution(mode:"ok"|"no-snapshot"|"no-image"|"wrong-snapshot"|"wrong-path"){
  const files=[...(mode==="no-image"?[]:[{path:mode==="wrong-path"?"client/elsewhere.png":`client/${path.slice(7)}`,bytes:png}]),{path:"client/main.js",bytes:Buffer.from("console.log(1)")},{path:"server/server.js",bytes:Buffer.from("export default {}")},{path:"server/z-chunk.js",bytes:Buffer.from("{}") }];
  const digest=createHash("sha256");let totalBytes=0;
  const encoded=files.map(f=>{digest.update(f.path).update("\0").update(f.bytes).update("\0");totalBytes+=f.bytes.length;return {path:f.path,encoding:"base64",data:f.bytes.toString("base64")};});
  const artifactSha256=digest.digest("hex");
  return {ok:true,result:{protocolVersion:1,operation:"production-build",buildProjectId:request.buildProjectId,sourceVersion:7,...(mode==="no-snapshot"?{}:{snapshotSha256:mode==="wrong-snapshot"?"0".repeat(64):snapshotSha256}),artifact:{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:artifactSha256,totalBytes,files:encoded},runtimeSmoke:{state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}}};
}
function deps(mode:Parameters<typeof execution>[0]){
  return {prepare:vi.fn(()=>request),limit:vi.fn(async()=>({ok:true})),actorKey:vi.fn(async()=>"actor"),build:vi.fn(async()=>execution(mode))} as unknown as Deps;
}
describe("image placement Worker verification",()=>{
  it("binds the complete candidate binary files into its verification digest",()=>{
    expect(prepareTanstackWorkerEditCandidate(input,deps("ok").prepare).snapshotSha256).toBe(snapshotSha256);
  });
  it("accepts a matching candidate and artifact image",async()=>{
    const dependencies=deps("ok");
    const value=await verifyTanstackWorkerEditCandidate({...input,dependencies});
    expect(value).toMatchObject({state:"passed",snapshotSha256,outcome:"verified"});
    const retry={...input,dependencies,verificationId:"placement-2",retainedVerification:value};
    expect((await verifyTanstackWorkerEditCandidate(retry)).commitBinding?.originVerificationId).toBe(input.verificationId);
    expect(dependencies.build).toHaveBeenCalledOnce();
    const changed=await verifyTanstackWorkerEditCandidate({...retry,requiredPublicAsset:{path,checksum:"sha256:"+"f".repeat(64)}});
    expect(changed.outcome).toBe("verification-blocked");
    expect(dependencies.build).toHaveBeenCalledTimes(2);
  });
  it("rejects missing or mismatching snapshot and missing emitted image",async()=>{
    for(const mode of ["no-snapshot","wrong-snapshot","no-image","wrong-path"] as const)
      expect(await verifyTanstackWorkerEditCandidate({...input,dependencies:deps(mode)})).toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
  });
});
