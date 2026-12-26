import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { verifyTanstackWorkerBuildReceipt } from "./zoeTanstackWorkerReceipt";

const request: ProductionBuildJobRequestV1 = {
  protocolVersion: 1, operation: "production-build", buildProjectId: "owner-project-a",
  sourceVersion: 12, stackId: "tanstack-start-v1", templateId: "tanstack-start-v1", files: [],
};
const outputs = [
  {path:"client/assets/site.js",data:"console.log('site')"},
  {path:"server/server.js",data:"export default { fetch() {} }"},
  {path:"server/z-chunk.js",data:'{"name":"worker"}'},
];
function response(source = outputs) {
  const sorted = [...source].sort((a,b)=>a.path.localeCompare(b.path,"en"));
  const digest = createHash("sha256");
  let totalBytes = 0;
  const files = sorted.map(({path,data})=>{
    const bytes=Buffer.from(data,"utf8");totalBytes+=bytes.length;
    digest.update(path).update("\0").update(bytes).update("\0");
    return {path,encoding:"base64" as const,data:bytes.toString("base64")};
  });
  return {ok:true,result:{protocolVersion:1,operation:"production-build",
    buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,artifact:{
      type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",
      entrypoint:"server.js",totalBytes,sha256:digest.digest("hex"),files,
    }}};
}
const validate = (execution:unknown, req=request) => verifyTanstackWorkerBuildReceipt({request:req,execution});

describe("TanStack Worker trusted receipt verification (stage only)",()=>{
  it("checks server and client bytes and returns only an immutable verification receipt",()=>{
    const receipt=validate(response());
    expect(receipt).toEqual({state:"passed",buildProjectId:"owner-project-a",
      sourceVersion:12,artifactSha256:expect.stringMatching(/^[0-9a-f]{64}$/),
      artifactFiles:3,artifactBytes:expect.any(Number)});
    expect("files" in receipt).toBe(false);
  });
  it("rejects another project, source head, stack, and wrong operation",()=>{
    const original=response();
    expect(()=>validate({...original,result:{...original.result,buildProjectId:"other"}})).toThrow();
    expect(()=>validate({...original,result:{...original.result,sourceVersion:11}})).toThrow();
    expect(()=>validate({...original,result:{...original.result,operation:"preview-start"}})).toThrow();
    expect(()=>validate(original,{...request,stackId:"react-vite-v1"})).toThrow();
  });
  it("never accepts a static artifact or a browser-style passed claim",()=>{
    const original=response();
    expect(()=>validate({ok:true,state:"passed"})).toThrow();
    expect(()=>validate({...original,result:{...original.result,artifact:{...original.result.artifact,type:"static-directory"}}})).toThrow();
    expect(()=>validate({...original,result:{...original.result,artifact:{...original.result.artifact,serverOutputPath:"dist"}}})).toThrow();
  });
  it("detects modified bytes, digest fraud, duplicate paths, and bad base64",()=>{
    const original=response();
    const files=original.result.artifact.files;
    for (const broken of [
      files.map((f,i)=>i===0?{...f,data:Buffer.from("tampered").toString("base64")}:f),
      [...files,files[0]!],
      files.map((f,i)=>i===0?{...f,data:"!!!"}:f),
    ]) {
      expect(()=>validate({...original,result:{...original.result,artifact:{...original.result.artifact,files:broken}}})).toThrow();
    }
    expect(()=>validate({...original,result:{...original.result,artifact:{...original.result.artifact,totalBytes:1}}})).toThrow();
  });
  it("rejects secret paths, traversal, missing entry, legacy Worker metadata, and missing client assets",()=>{
    for (const name of ["server/.env", "client/../secrets.txt", "server/secret\\name"]) {
      expect(()=>validate(response([...outputs,{path:name,data:"secret"}]))).toThrow();
    }
    for (const path of ["server/server.js","client/assets/site.js"]) {
      expect(()=>validate(response(outputs.filter(f=>f.path!==path)))).toThrow();
    }
    expect(()=>validate(response([...outputs,{path:"server/z-chunk.js",data:"{}"}]))).toThrow();
  });
  it("rejects legacy Worker metadata and unsigned shape changes",()=>{
    expect(()=>validate(response([...outputs,{path:"server/wrangler.json",data:"{}"}]))).toThrow();
    const original=response();
    expect(()=>validate({...original,ok:false})).toThrow();
  });
});


describe("U17 server-side saved image evidence", () => {
  const bytes = Buffer.from("pilot-image");
  const asset = {path:"pilot.png",encoding:"base64" as const,mimeType:"image/png" as const,
    sizeBytes:bytes.length,data:bytes.toString("base64"),checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`};
  const req = {...request,binaryFiles:[asset]};
  it("recognizes exact emitted bytes or a complete inline data URI", () => {
    const file = verifyTanstackWorkerBuildReceipt({request:req,inspectBinaryAssets:true,
      execution:response([...outputs,{path:"client/assets/pilot.png",data:"pilot-image"}])});
    expect(file.binaryAssets).toEqual([{path:asset.path,sha256:asset.checksum.slice(7),byteLength:bytes.length,
      clientFileMatch:true,clientInlineMatch:false}]);
    const inline = verifyTanstackWorkerBuildReceipt({request:req,inspectBinaryAssets:true,
      execution:response([...outputs,{path:"client/assets/image.js",data:`const img="data:image/png;base64,${asset.data}";`}])});
    expect(inline.binaryAssets?.[0]).toMatchObject({clientFileMatch:false,clientInlineMatch:true});
    expect(JSON.stringify(inline)).not.toContain(asset.data);
  });
  it("reports absent or wrong output bytes without claiming asset integrity", () => {
    const value = verifyTanstackWorkerBuildReceipt({request:req,inspectBinaryAssets:true,execution:response(outputs)});
    expect(value.binaryAssets?.[0]).toMatchObject({clientFileMatch:false,clientInlineMatch:false});
    expect(()=>verifyTanstackWorkerBuildReceipt({request:{...req,binaryFiles:[{...asset,checksum:`sha256:${"0".repeat(64)}`}]},
      inspectBinaryAssets:true,execution:response(outputs)})).toThrow();
  });
});


describe("U17C receipt rejection stages", () => {
  it("identifies response envelope, binding, order and content errors without accepting them", () => {
    const original = response();
    const artifact = original.result.artifact;
    const cases: Array<[unknown, string]> = [
      [{ok:false}, "envelope-ok"],
      [{ok:true}, "result-object"],
      [{...original,result:{...original.result,sourceVersion:11}}, "revision-binding"],
      [{...original,result:{...original.result,artifact:{...artifact,files:[...artifact.files].reverse()}}}, "file-order"],
      [{...original,result:{...original.result,artifact:{...artifact,totalBytes:artifact.totalBytes+1}}}, "total-bytes"],
      [{...original,result:{...original.result,artifact:{...artifact,sha256:"0".repeat(64)}}}, "artifact-digest"],
    ];
    for (const [value,stage] of cases) {
      let caught: unknown;
      try { validate(value); } catch (error) { caught = error; }
      expect(caught).toMatchObject({name:"TanstackWorkerReceiptError",stage});
    }
  });
});


describe("U17D canonical binary checksum contract", () => {
  it("rejects wrong format, changed bytes, size and noncanonical base64", () => {
    const data = Buffer.from("abc").toString("base64");
    const checksum = `sha256:${createHash("sha256").update("abc").digest("hex")}`;
    const asset = {path:"pilot.png",encoding:"base64" as const,mimeType:"image/png" as const,
      sizeBytes:3,data,checksum};
    for (const invalid of [
      {...asset,checksum:checksum.slice(7)},
      {...asset,checksum:checksum.toUpperCase()},
      {...asset,checksum:`sha256:${"0".repeat(64)}`},
      {...asset,data:Buffer.from("abd").toString("base64")},
      {...asset,sizeBytes:4},
      {...asset,data:data+"\n"},
    ]) {
      expect(()=>verifyTanstackWorkerBuildReceipt({request:{...request,binaryFiles:[invalid]},
        inspectBinaryAssets:true,execution:response(outputs)})).toThrow();
    }
  });
});


describe("U18 independent runtime evidence",()=>{
  it("accepts digest-bound HTTP smoke without implying browser execution",()=>{
    const original=response();
    const smoke={state:"passed",artifactSha256:original.result.artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2};
    expect(validate({...original,result:{...original.result,runtimeSmoke:smoke}}).runtimeSmoke).toEqual(smoke);
    expect(validate(original).runtimeSmoke).toBeUndefined();
    expect(()=>validate({...original,result:{...original.result,runtimeSmoke:{...smoke,artifactSha256:"0".repeat(64)}}})).toThrow();
    expect(()=>validate({...original,result:{...original.result,runtimeSmoke:{...smoke,browser:"passed"}}})).toThrow();
    expect(()=>validate({...original,result:{...original.result,runtimeSmoke:{...smoke,verifiedClientAssets:0}}})).toThrow();
  });
  it("preserves explicit runtime failure separately from compilation",()=>{
    const original=response();
    const smoke={state:"failed",artifactSha256:original.result.artifact.sha256,stage:"health"};
    expect(validate({...original,result:{...original.result,runtimeSmoke:smoke}})).toMatchObject({state:"passed",runtimeSmoke:smoke});
  });
});


describe("U20 saved-source receipt",()=>{
  it("requires exact source fingerprint and independent runtime evidence when enabled",()=>{
    const original=response();
    const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex");
    const runtimeSmoke={state:"failed",artifactSha256:original.result.artifact.sha256,stage:"health"};
    const verify=(result:unknown)=>verifyTanstackWorkerBuildReceipt({request,execution:{ok:true,result},requireRuntimeReceipt:true});
    expect(()=>verify(original.result)).toThrow();
    expect(()=>verify({...original.result,snapshotSha256})).toThrow();
    expect(()=>verify({...original.result,snapshotSha256:"0".repeat(64),runtimeSmoke})).toThrow();
    expect(verify({...original.result,snapshotSha256,runtimeSmoke})).toMatchObject({state:"passed",runtimeSmoke});
  });
  it("reports multiple emitted, inlined and unused assets without returning their bytes",()=>{
    const assets=["emitted","inline","unused"].map(text=>({path:text+".png",encoding:"base64" as const,mimeType:"image/png" as const,data:Buffer.from(text).toString("base64"),sizeBytes:Buffer.byteLength(text),checksum:"sha256:"+createHash("sha256").update(text).digest("hex")}));
    const evidence=verifyTanstackWorkerBuildReceipt({request:{...request,binaryFiles:assets},inspectBinaryAssets:true,execution:response([...outputs,{path:"client/assets/a.png",data:"emitted"},{path:"client/assets/a.js",data:`data:image/png;base64,${assets[1]!.data}`}])});
    expect(evidence.binaryAssets?.map(a=>[a.clientFileMatch,a.clientInlineMatch])).toEqual([[true,false],[false,true],[false,false]]);
    expect(()=>verifyTanstackWorkerBuildReceipt({request:{...request,binaryFiles:[assets[0]!,assets[0]!] },inspectBinaryAssets:true,execution:response()})).toThrow();
  });
});

describe("large Worker artifact validation",()=>{
  it("verifies a multi-megabyte client file within the existing artifact budget",()=>{
    const data="x".repeat(6*1024*1024);
    const result=validate(response([...outputs,{path:"client/assets/large.bin",data}]));
    expect(result.state).toBe("passed");
    expect(result.artifactBytes).toBeGreaterThan(data.length);
  });
  it("rejects malformed large artifact bytes before accepting a receipt",()=>{
    const original=response([...outputs,{path:"client/assets/large.bin",data:"x".repeat(6*1024*1024)}]);
    const files=original.result.artifact.files.map(f=>f.path.endsWith("large.bin")?{...f,data:"!"+f.data.slice(1)}:f);
    expect(()=>validate({...original,result:{...original.result,artifact:{...original.result.artifact,files}}})).toThrow();
  });
});


describe("detached Worker exact public output receipt",()=>{
  it("requires the complete source digest and the exact public video output",()=>{
    const data="video fixture";
    const source:ProductionBuildJobRequestV1={...request,files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],
      binaryFiles:[{path:"public/videos/clip.mp4",mimeType:"video/mp4",sizeBytes:Buffer.byteLength(data),encoding:"base64",data:Buffer.from(data).toString("base64"),checksum:"sha256:"+createHash("sha256").update(data).digest("hex")}]};
    const snapshotSha256=createHash("sha256").update(JSON.stringify({files:source.files,binaryFiles:source.binaryFiles})).digest("hex");
    const verify=(result:unknown)=>verifyTanstackWorkerBuildReceipt({request:source,execution:{ok:true,result},requireDetachedSnapshot:true});
    const correct=response([...outputs,{path:"client/videos/clip.mp4",data}]).result;
    expect(()=>verify(correct)).toThrow();
    expect(()=>verify({...correct,snapshotSha256:"0".repeat(64)})).toThrow();
    expect(()=>verify({...response().result,snapshotSha256})).toThrow();
    expect(()=>verify({...response([...outputs,{path:"client/videos/other.mp4",data}]).result,snapshotSha256})).toThrow();
    expect(()=>verify({...response([...outputs,{path:"client/videos/clip.mp4",data:"corrupt"}]).result,snapshotSha256})).toThrow();
    expect(verify({...correct,snapshotSha256}).binaryAssets?.[0]?.clientFileMatch).toBe(true);
  });
});

it("accepts only exact artifact-bound SSR HTTP 500 evidence without arbitrary error text",()=>{
  const original=response();
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex");
  const smoke={state:"failed",artifactSha256:original.result.artifact.sha256,stage:"ssr",homeStatus:500};
  const verify=(runtimeSmoke:unknown)=>verifyTanstackWorkerBuildReceipt({request,execution:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke}},requireRuntimeReceipt:true});
  expect(verify(smoke).runtimeSmoke).toEqual(smoke);
  for(const invalid of [{...smoke,stage:"startup"},{...smoke,homeStatus:503},{...smoke,message:"private exception"},{...smoke,artifactSha256:"0".repeat(64)}])expect(()=>verify(invalid)).toThrow();
});


it("requires the closed browser receipt shape when browser verification is enabled",()=>{
  const original=response();
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex");
  const artifactSha256=original.result.artifact.sha256;
  const smoke={state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2};
  const verify=(runtimeSmoke:unknown)=>verifyTanstackWorkerBuildReceipt({request,execution:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke}},requireRuntimeReceipt:true,requireBrowserReceipt:true});
  expect(()=>verify(smoke)).toThrow();
  expect(verify({...smoke,browserSmoke:"passed"}).runtimeSmoke).toEqual({...smoke,browserSmoke:"passed"});
  const failure={state:"failed",stage:"browser",artifactSha256,browserDiagnostic:"BROWSER_PAGE_EXCEPTION"};
  for(const code of ["BROWSER_EXTERNAL_RESOURCE_BLOCKED","BROWSER_REQUEST_POLICY_BLOCKED","BROWSER_RESOURCE_UNAVAILABLE","BROWSER_RESOURCE_CONTENT_TYPE","BROWSER_RELAY_FAILURE","BROWSER_WEBSOCKET_BLOCKED","BROWSER_NAVIGATION_UNVERIFIED","BROWSER_DOCUMENT_INCOMPLETE","BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE"]){
    const evidence={...failure,browserDiagnostic:code};
    expect(verify(evidence).runtimeSmoke).toEqual(evidence);
    expect(()=>verify({...evidence,url:"https://private.invalid/secret"})).toThrow();
  }
  expect(verify(failure).runtimeSmoke).toEqual(failure);
  const hydration={...failure,browserDiagnostic:"BROWSER_HYDRATION_MISMATCH"};
  expect(verify(hydration).runtimeSmoke).toEqual(hydration);
  expect(()=>verify({...hydration,message:"PRIVATE"})).toThrow();
  expect(verify({state:"failed",stage:"browser",artifactSha256}).runtimeSmoke).toEqual({state:"failed",stage:"browser",artifactSha256});
  for(const bad of [{...failure,stage:"ssr"},{...failure,message:"private"},{...failure,browserDiagnostic:"OTHER"},{...failure,artifactSha256:"0".repeat(64)}])expect(()=>verify(bad)).toThrow();
});


it("preserves only closed artifact-bound SSR diagnostics, never arbitrary text",()=>{
  const original=response();
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex");
  const base={state:"failed",artifactSha256:original.result.artifact.sha256,stage:"ssr"};
  const verify=(runtimeSmoke:unknown)=>verifyTanstackWorkerBuildReceipt({request,execution:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke}},requireRuntimeReceipt:true});
  for(const ssrDiagnostic of [{code:"SSR_HTTP_STATUS",status:503},{code:"SSR_CONTENT_TYPE"},{code:"SSR_DOCUMENT_INCOMPLETE"},{code:"SSR_DOCUMENT_TOO_LARGE"},{code:"SSR_TRANSPORT_FAILURE",stage:"deadline"}]){
    const smoke={...base,ssrDiagnostic};
    expect(verify(smoke).runtimeSmoke).toEqual(smoke);
  }
  for(const ssrDiagnostic of [{code:"SSR_HTTP_STATUS",status:500},{code:"SSR_HTTP_STATUS",status:200},{code:"SSR_HTTP_STATUS",status:302},{code:"SSR_HTTP_STATUS",status:600},{code:"SSR_CONTENT_TYPE",message:"private"},{code:"SSR_TRANSPORT_FAILURE",stage:"private"},{code:"OTHER"}]){
    expect(()=>verify({...base,ssrDiagnostic})).toThrow();
  }
  expect(()=>verify({...base,homeStatus:500,ssrDiagnostic:{code:"SSR_CONTENT_TYPE"}})).toThrow();
  expect(()=>verify({...base,stage:"browser",ssrDiagnostic:{code:"SSR_CONTENT_TYPE"}})).toThrow();
  expect(()=>verify({...base,artifactSha256:"0".repeat(64),ssrDiagnostic:{code:"SSR_CONTENT_TYPE"}})).toThrow();
});


describe("native catalog output evidence",()=>{
  it("requires the exact emitted public asset, even without detached transport",()=>{
    const data="native-bytes",bytes=Buffer.from(data),checksum=`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const asset={path:"public/images/native.webp",encoding:"base64" as const,data:bytes.toString("base64"),mimeType:"image/webp" as const,sizeBytes:bytes.length,checksum};
    const req={...request,binaryFiles:[asset]};
    const snapshotSha256=createHash("sha256").update(JSON.stringify({files:req.files,binaryFiles:req.binaryFiles})).digest("hex");
    const check=(source:typeof outputs)=>{const execution=response(source);return verifyTanstackWorkerBuildReceipt({request:req,execution:{...execution,result:{...execution.result,snapshotSha256}},requirePublicBinaryAssets:true});};
    expect(check([...outputs,{path:"client/images/native.webp",data}]).state).toBe("passed");
    expect(()=>check([...outputs,{path:"client/images/wrong.webp",data}])).toThrow();
    expect(()=>check([...outputs,{path:"client/images/native.webp",data:"wrong"}])).toThrow();
  });
});

it("requires an artifact-bound result for every explicitly planned functional step",()=>{
  const browserChecks=[{op:"assert-text",text:"Ready"}] as const;
  const req={...request,browserChecks};
  const original=response();
  const artifactSha256=original.result.artifact.sha256;
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:req.files,binaryFiles:[]})).digest("hex");
  const planSha256=createHash("sha256").update(JSON.stringify(browserChecks)).digest("hex");
  const smoke={state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"};
  const receipt=(runtimeSmoke:unknown)=>({...original,result:{...original.result,snapshotSha256,runtimeSmoke}});
  const success={...smoke,functionalVerification:{planSha256,stepsPassed:1}};
  expect(validate(receipt(success),req).runtimeSmoke).toEqual(success);
  for(const v of [smoke,{...success,functionalVerification:{planSha256,stepsPassed:0}},{...success,functionalVerification:{planSha256:"b".repeat(64),stepsPassed:1}}])expect(()=>validate(receipt(v),req)).toThrow();
  expect(()=>validate(receipt(success),request)).toThrow();
  const failure={state:"failed",stage:"browser",artifactSha256,browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{planSha256,failedStep:0}};
  expect(validate(receipt(failure),req).runtimeSmoke).toEqual(failure);
  expect(()=>validate(receipt({...failure,functionalVerification:{planSha256,failedStep:1}}),req)).toThrow();
  expect(()=>validate(receipt({...failure,functionalVerification:undefined}),req)).toThrow();
});

it("retains exact health and capacity evidence and rejects unbound or open-ended diagnostics",()=>{
  const original=response();
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]})).digest("hex");
  const base={state:"failed",artifactSha256:original.result.artifact.sha256,stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_BUSY"};
  const verify=(runtimeSmoke:unknown)=>verifyTanstackWorkerBuildReceipt({request,execution:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke}},requireRuntimeReceipt:true});
  expect(verify(base).runtimeSmoke).toEqual(base);
  const http={method:"GET",route:"/api/health",status:302,contentType:"text/html",redirect:"external",ssrPassed:true,applicationReached:true,handler:"unconfirmed"};
  const redirected={...base,healthDiagnostic:"HEALTH_ENDPOINT_STATUS",healthHttp:http};
  expect(verify(redirected).runtimeSmoke).toEqual(redirected);
  for(const change of [{status:404},{ssrPassed:false},{location:"private"},{method:"POST"},{route:"/api/health?secret"},{redirect:"private"}])
    expect(()=>verify({...redirected,healthHttp:{...http,...change}})).toThrow();
  expect(()=>verify({...base,healthDiagnostic:"private details"})).toThrow();
  expect(()=>verify({...base,artifactSha256:"0".repeat(64)})).toThrow();
  expect(()=>verify({...base,stage:"ssr"})).toThrow();
  expect(()=>verify({...base,body:"private"})).toThrow();
  const ssr={state:"failed",artifactSha256:base.artifactSha256,stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"queue_capacity"}};
  expect(verify(ssr).runtimeSmoke).toEqual(ssr);
});
