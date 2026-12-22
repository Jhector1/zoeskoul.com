/** Explicit read-only check of the actual local project. No source commits, transforms or PUTs. */
import {describe,it,expect,vi} from "vitest";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMediaVariant} from "@zoeskoul/build-application";
import {requireLocalMediaOptimizationDatabase} from "./mediaOptimizationAcceptanceGuard.test-support";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {loadHydratedManagedBinaryRevision} from "./managedBinaryCommit";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {prepareManagedNativePlacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {parseBuildWorkspaceMutation,BuildWorkspaceMutationError} from "./buildWorkspaceMutation";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import {BUILD_EXECUTOR_BINARY_LIMITS,BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES} from "@zoeskoul/build-executor-contracts";
vi.mock("server-only",()=>({}));
const scope={ownerId:"cmt3w1ug9000eohdlocehhcs3",buildProjectId:"cmwvhkw410005u0dl1vc91xye"};
describe.skipIf(process.env.ZOEBUILD_NATIVE_MEDIA_PREFLIGHT!=="1")("MEDIA4E2R3 read-only native placement preflight",()=>{
  it("checks the actual saved project and exact existing variant bytes against canonical limits",async()=>{
    try{
      await requireLocalMediaOptimizationDatabase(scope.ownerId);
      const project=await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null,visibility:"private",shareToken:null}},select:{codeProject:{select:{currentVersion:true}}}});
      const sourceVersion=project?.codeProject.currentVersion;
      if(sourceVersion!==59)throw Error("MANAGED_NATIVE_EXPECTED_VERSION_59_REQUIRED");
      const port=createPrismaManagedBinaryPort(prisma);
      const base=await port.readOwnedRevision({scope,sourceVersion});
      if(!base)throw Error("MANAGED_NATIVE_PROJECT_NOT_FOUND");
      const workspace=await loadHydratedManagedBinaryRevision({scope,sourceVersion,port,readObject:readManagedBinaryR2Object});
      if(!workspace)throw Error("MANAGED_NATIVE_PROJECT_NOT_FOUND");
      parseBuildWorkspaceMutation(workspace);
      const refs=readNativePlacementReferences(workspace);expect(refs.length).toBeGreaterThan(0);
      const bound=createPrismaBuildMediaCatalog();
      const variants=[];
      let variantBytes=0;
      const existingBytes=workspace.nodes.reduce((sum,n)=>sum+(n.kind==="file"?(n.binary?.sizeBytes??Buffer.byteLength(n.content,"utf8")):0),0);
      for(const reference of refs){
        const row=await readPrivateBuildMediaVariant({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:reference.assetId,profileId:reference.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore()});
        if(!row||row.variant.sha256!==reference.sha256)throw Error("MANAGED_NATIVE_REFERENCE_UNAVAILABLE");
        variantBytes+=row.bytes.length;
        if(variantBytes>20*1024*1024)throw Error("MANAGED_NATIVE_PREFLIGHT_READ_BUDGET");
        variants.push({...row,reference});
        console.log(JSON.stringify({profile:reference.profileId,bytes:row.bytes.length,sha256:reference.sha256}));
      }
      console.log(JSON.stringify({sourceVersion,existingBytes,variantBytes,estimatedTotalBytes:existingBytes+variantBytes,canonicalLimitBytes:64*1024*1024,referenceCount:refs.length}));
      try{
        const prepared=prepareManagedNativePlacement({scope,workspace,variants,timestamp:Date.now()});
        parseBuildWorkspaceMutation(prepared.workspace);
        expect(prepared.verifiedVariants.length).toBe(refs.length);
        expect(readNativePlacementReferences(prepared.workspace)).toEqual([]);
        console.log("MEDIA4E2R3_NATIVE_CANDIDATE=READY");
        if(process.env.ZOEBUILD_NATIVE_MEDIA_WORKER_FRAME_PREFLIGHT==="1"){
          // Operator-only rehearsal of the actual unsaved revision, with no
          // Runner invocation, file export, new dependency approval or save.
          if(process.env.ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED!=="true")throw Error("NATIVE_WORKER_FRAME_GATE_REQUIRED");
          if(!process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET?.trim()){
            console.log("MEDIA4E2R4B3B_WORKER_FRAME=BLOCKED_DEPENDENCY_CONFIGURATION");
          }else{
            const {requireOwnedReactPreviewProject}=await import("./reactPreviewServer");
            const {createRegisteredWorkerVerificationJob}=await import("@zoeskoul/build-preparation");
            const {decodeDetachedWorkerFrame,requiresDetachedWorkerTransport}=await import("@zoeskoul/build-executor-contracts");
            const {detachedWorkerBody}=await import("./zoeTanstackWorkerTransport");
            const {createHash}=await import("node:crypto");
            const owned=await requireOwnedReactPreviewProject({access:{userId:scope.ownerId,entitlements:[]},buildProjectId:scope.buildProjectId});
            expect(owned.sourceVersion).toBe(sourceVersion);
            const request=createRegisteredWorkerVerificationJob({buildProjectId:scope.buildProjectId,specification:owned.specification,sourceVersion:sourceVersion+1,workspace:prepared.workspace});
            expect(requiresDetachedWorkerTransport(request)).toBe(true);
            const body=detachedWorkerBody(request);
            if(!body)throw Error("NATIVE_WORKER_FRAME_REQUIRED");
            const decoded=decodeDetachedWorkerFrame(new Uint8Array(body));
            expect(decoded.request.buildProjectId).toBe(scope.buildProjectId);
            expect(decoded.request.sourceVersion).toBe(sourceVersion+1);
            expect(body.byteLength).toBeLessThanOrEqual(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES);
            const binaries=new Map((request.binaryFiles??[]).map(file=>[file.path,file]));
            expect(decoded.request.binaryManifest.length).toBe(binaries.size);
            expect(binaries.size).toBeGreaterThan(0);
            let binaryBytes=0;
            for(const [index,file] of decoded.request.binaryManifest.entries()){
              const expected=binaries.get(file.path);
              if(!expected)throw Error("NATIVE_WORKER_FRAME_UNKNOWN_PATH");
              const bytes=Buffer.from(decoded.binary[index]!);
              expect(bytes.byteLength).toBe(expected.sizeBytes);
              expect(bytes.equals(Buffer.from(expected.data,"base64"))).toBe(true);
              expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(expected.checksum);
              expect(file.checksum).toBe(expected.checksum);
              binaryBytes+=bytes.byteLength;
            }
            console.log(JSON.stringify({baseVersion:sourceVersion,candidateVersion:sourceVersion+1,frameBytes:body.byteLength,binaryBytes,binaryFiles:binaries.size,httpLimitBytes:BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,headroomBytes:BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES-body.byteLength}));
            if(process.env.ZOEBUILD_NATIVE_MEDIA_LINUX_WORKER_ACCEPTANCE==="1"){
              const {readFileSync}=await import("node:fs");
              const {spawnSync}=await import("node:child_process");
              const {requireRunnerActorKey}=await import("@/lib/server/runnerActorKey");
              const {verifyTanstackWorkerBuildReceipt}=await import("./zoeTanstackWorkerReceipt");
              const helperPath=process.env.ZOEBUILD_NATIVE_MEDIA_LINUX_WORKER_HELPER;
              if(!helperPath)throw Error("PRIVATE_WORKER_HELPER_REQUIRED");
              const helper=readFileSync(helperPath);
              if(createHash("sha256").update(helper).digest("hex")!=="eee30f0fdcee27a92f58163e5defeea433a66e98efe93d3c42fe9298d8f8af02")throw Error("PRIVATE_WORKER_HELPER_HASH_MISMATCH");
              const actor=await requireRunnerActorKey(scope.ownerId);
              if(!/^u:[a-f0-9]{64}$/.test(actor))throw Error("PRIVATE_WORKER_ACTOR_REQUIRED");
              // SSH command carries only the fixed helper source, never the actor,
              // secret, frame, or artifact. The binary frame is delivered on stdin.
              const quoted="'"+helper.toString("utf8").replace(/'/g,"'\"'\"'")+"'";
              const started=Date.now();
              const result=spawnSync("/usr/bin/ssh",["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=4","zoeskoul-dev","python3 -B -c "+quoted],{
                input:Buffer.concat([Buffer.from(actor+"\n","ascii"),Buffer.from(body)]),
                stdio:["pipe","pipe","inherit"],maxBuffer:48*1024*1024,timeout:2400000,
              });
              if(result.error||result.status!==0)throw Error("PRIVATE_WORKER_SSH_ACCEPTANCE_FAILED");
              const envelope=JSON.parse(result.stdout.toString("utf8"));
              if(envelope.status!==200){
                const d=envelope.body?.buildDiagnostic;
                console.log(JSON.stringify({status:envelope.status,code:typeof envelope.body?.code==="string"&&/^[A-Z_]{1,96}$/.test(envelope.body.code)?envelope.body.code:undefined,stage:d?.stage,category:d?.category,exitCode:d?.exitCode,oomKilled:d?.oomKilled,timedOut:d?.timedOut}));
                throw Error("PRIVATE_WORKER_HTTP_REJECTED");
              }
              const receipt=verifyTanstackWorkerBuildReceipt({request,execution:envelope.body,requireDetachedSnapshot:true,requireRuntimeReceipt:true,inspectBinaryAssets:true});
              if(receipt.runtimeSmoke?.state!=="passed"){
                console.log("PRIVATE_WORKER_RUNTIME_STATE="+receipt.runtimeSmoke?.state);
                if(receipt.runtimeSmoke?.state==="failed")console.log("PRIVATE_WORKER_RUNTIME_STAGE="+receipt.runtimeSmoke.stage);
                throw Error("PRIVATE_WORKER_RUNTIME_SMOKE_FAILED");
              }
              const publicAssets=(receipt.binaryAssets??[]).filter(asset=>asset.path.startsWith("public/"));
              if(publicAssets.length<4||publicAssets.some(asset=>!asset.clientFileMatch))throw Error("PRIVATE_WORKER_PUBLIC_MEDIA_MISMATCH");
              console.log(JSON.stringify({candidateVersion:receipt.sourceVersion,artifactSha256:receipt.artifactSha256,artifactBytes:receipt.artifactBytes,artifactFiles:receipt.artifactFiles,verifiedPublicMedia:publicAssets.length,runtimeSmoke:receipt.runtimeSmoke.state,elapsedMs:Date.now()-started}));
              console.log("MEDIA4E2R4B3B2_ACTUAL_WORKER_COMPILATION=PASS");
            }else{
              console.log("MEDIA4E2R4B3B_WORKER_FRAME=READY NO_RUNNER_BUILD=YES");
            }
          }
        }
        if(process.env.ZOEBUILD_NATIVE_MEDIA_TRANSPORT_PREFLIGHT==="1"){
          const {requireOwnedReactPreviewProject}=await import("./reactPreviewServer");
          const {createRegisteredProductionBuildJob,BuildPreparationError}=await import("@zoeskoul/build-preparation");
          const project=await requireOwnedReactPreviewProject({access:{userId:scope.ownerId,entitlements:[]},buildProjectId:scope.buildProjectId});
          if(project.sourceVersion!==sourceVersion)throw Error("MANAGED_NATIVE_TRANSPORT_STALE");
          const binary=prepared.workspace.nodes.flatMap(n=>n.kind==="file"&&n.binary?[n.binary]:[]);
          const totalBinaryBytes=binary.reduce((sum,b)=>sum+b.sizeBytes,0);
          const base64Bytes=binary.reduce((sum,b)=>sum+Buffer.byteLength(b.data,"ascii"),0);
          const priorIds=new Set(base.kind==="managed"?base.revision.bindings.map(b=>b.nodeId):[]);
          const unboundPngs=workspace.nodes.filter(n=>n.kind==="file"&&n.binary?.mimeType==="image/png"&&!priorIds.has(n.id));
          console.log(JSON.stringify({headStorage:base.kind,existingManagedBindings:priorIds.size,legacyPngCount:unboundPngs.length,
            candidateBinaryBytes:totalBinaryBytes,
            candidateBase64Bytes:base64Bytes,runnerBinaryLimitBytes:BUILD_EXECUTOR_BINARY_LIMITS.totalBytes,
            runnerJsonLimitBytes:BUILD_EXECUTOR_BINARY_LIMITS.jsonBytes,runnerHttpLimitBytes:BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,
            candidateMp4Count:binary.filter(b=>b.mimeType==="video/mp4").length}));
          // Measurements above are independent of build authorization. Never
          // fabricate a dependency seal or replace the configured secret.
          let baselineAuthorized=false;
          try{
            const baseline=createRegisteredProductionBuildJob({buildProjectId:scope.buildProjectId,specification:project.specification,sourceVersion,workspace});
            console.log(JSON.stringify({existingRunnerRequestBytes:Buffer.byteLength(JSON.stringify(baseline),"utf8")}));
            baselineAuthorized=true;
          }catch(error){
            if(!(error instanceof BuildPreparationError)||error.code!=="BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED"||error.message!=="Project dependency approval is not configured on this service.")throw error;
            console.log("MEDIA4E2R4_BASELINE_ADMISSION=BLOCKED_DEPENDENCY_CONFIGURATION");
          }
          if(baselineAuthorized){
            try{
              const request=createRegisteredProductionBuildJob({buildProjectId:scope.buildProjectId,specification:project.specification,sourceVersion:sourceVersion+1,workspace:prepared.workspace});
              console.log(JSON.stringify({candidateRunnerRequestBytes:Buffer.byteLength(JSON.stringify(request),"utf8")}));
              console.log("MEDIA4E2R4_TRANSPORT_ADMISSION=READY");
            }catch(error){
              if(!(error instanceof BuildPreparationError))throw error;
              console.log("MEDIA4E2R4_TRANSPORT_ADMISSION=BLOCKED",error.code);
            }
          }else{
            console.log("MEDIA4E2R4_TRANSPORT_ADMISSION=NOT_TESTED");
          }
          console.log("MEDIA4E2R4_TRANSPORT_DIAGNOSTICS=PASS NO_RUNNER_BUILD=YES");
        }
      }catch(error){
        if(error instanceof ManagedBinaryRevisionError&&error.code==="MANAGED_NATIVE_WORKSPACE_LIMIT")console.log("MEDIA4E2R3_NATIVE_CANDIDATE=BLOCKED_WORKSPACE_LIMIT");
        else if(error instanceof BuildWorkspaceMutationError)console.log("MEDIA4E2R3_NATIVE_CANDIDATE=BLOCKED_CANONICAL_VALIDATOR",JSON.stringify(error.issues));
        else throw error;
      }
      const after=await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,codeProject:{ownerId:scope.ownerId,archivedAt:null,visibility:"private",shareToken:null}},select:{codeProject:{select:{currentVersion:true}}}});
      expect(after?.codeProject.currentVersion).toBe(sourceVersion);
      console.log("MEDIA4E2R3_NATIVE_PREFLIGHT=PASS SOURCE_VERSION_UNCHANGED=YES");
    }finally{await prisma.$disconnect();}
  },process.env.ZOEBUILD_NATIVE_MEDIA_LINUX_WORKER_ACCEPTANCE==="1"?2500000:120000);
});
