/** Operator-only rehearsal of real saved-source authority against an isolated local DB copy.
 * No production changes, no R2 writes, no Runner invocation. The clone uses the
 * existing legacy writer to test native preview transport separately from R2 migration.
 */
import {describe,it,expect,vi} from "vitest";
import {createHash,randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMediaVariant} from "@zoeskoul/build-application";
import {createRegisteredDetachedProductionBuildJob} from "@zoeskoul/build-preparation";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {loadHydratedManagedBinaryRevision} from "./managedBinaryCommit";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {prepareManagedNativePlacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {createPrismaBuildProjectSourceWriter} from "./saveBuildProjectSource";
import {requireOwnedReactPreviewProject,createOwnedDetachedReactPreviewSourceFromSavedSource} from "./reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {handlePrivateRunnerAuthority as POST} from "@/lib/build/privateRunnerAuthority";
import {probeNativeMediaInChrome} from "./nativeMediaBrowserProbe";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
vi.mock("server-only",()=>({}));
const scope={ownerId:"cmt3w1ug9000eohdlocehhcs3",buildProjectId:"cmwvhkw410005u0dl1vc91xye"};
const access={userId:scope.ownerId,entitlements:[]};
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");

// Operator-only transport. The remote helper has no database credentials;
// every callback invokes the original DB-backed POST handler in this process.
type PreviewReply={kind:string;status?:number;children?:string[];body?:{ok?:boolean;code?:string;action?:string;sourceVersion?:number;preview?:{previewId:string;buildProjectId:string;sourceVersion:number};response?:{status:number;headers:Record<string,string>;bodyBase64:string}}};
type RelayEvent=Omit<PreviewReply,"body"> & {id?:number;auth?:string;body?:unknown};
async function openLinuxPreview(actor:string,secret:string){
  const file=process.env.ZOEBUILD_PREVIEW_RUNTIME_HELPER;
  if(!file)throw Error("PREVIEW_RUNTIME_HELPER_REQUIRED");
  const helper=readFileSync(file);
  if(sha(helper)!=="52c5a3ec05dbbbb6d4184f14907e1c3ce8e0f94af5d384c39d33a41c963342bb")throw Error("PREVIEW_RUNTIME_DIGEST_MISMATCH");
  const dependency=process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET;
  if(!dependency)throw Error("DEPENDENCY_APPROVAL_CONFIGURATION_REQUIRED");
  const quoted="'"+helper.toString("utf8").replace(/'/g,"'\"'\"'")+"'";
  const child=spawn("/usr/bin/ssh",["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=4","zoeskoul-dev","python3 -B -c "+quoted],{stdio:["pipe","pipe","inherit"]});
  const exit=new Promise<number|null>(resolve=>{child.once("close",resolve);child.once("error",()=>resolve(null));});
  child.stdin.on("error",()=>{});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const iterator=lines[Symbol.asyncIterator]();
  const stats={reads:0,attests:0,bytes:0};
  async function send(v:unknown){
    const data=JSON.stringify(v)+"\n";
    if(Buffer.byteLength(data)>16*1024*1024)throw Error("PREVIEW_RELAY_MESSAGE_TOO_LARGE");
    await new Promise<void>((resolve,reject)=>child.stdin.write(data,e=>e?reject(e):resolve()));
  }
  async function receive(kind:string):Promise<PreviewReply>{
    for(;;){
      const line=await iterator.next();
      if(line.done)throw Error("PRIVATE_PREVIEW_SSH_ENDED");
      if(Buffer.byteLength(line.value)>16*1024*1024)throw Error("PREVIEW_RELAY_MESSAGE_TOO_LARGE");
      const event=JSON.parse(line.value) as RelayEvent;
      if(event.kind==="authority"){
        if(typeof event.id!=="number"||typeof event.auth!=="string"||typeof event.body!=="string")throw Error("INVALID_AUTHORITY_RELAY");
        const data=JSON.parse(event.body) as {detachedMedia?:string};
        const response=await POST(new Request("http://localhost/api/internal/build/preview-source-authority",{method:"POST",headers:{"content-type":"application/json","x-zoebuild-preview-authority":event.auth},body:event.body}));
        const bytes=Buffer.from(await response.arrayBuffer());
        if(response.status===200&&data.detachedMedia==="read"){stats.reads++;stats.bytes+=bytes.length;expect(response.headers.get("content-length")).toBe(String(bytes.length));}
        if(response.status===200&&data.detachedMedia==="attest")stats.attests++;
        await send({kind:"authority_reply",id:event.id,status:response.status,contentType:response.headers.get("content-type")??"application/octet-stream",body:bytes.toString("base64")});
      }else{
        if(event.kind!==kind)throw Error("UNEXPECTED_PREVIEW_RELAY_EVENT");
        return event as PreviewReply;
      }
    }
  }
  try{await send({kind:"init",actor,authority:secret,dependency});await receive("ready");}
  catch(error){child.stdin.end();lines.close();child.kill();throw error;}
  return {stats,async command(kind:string,body:unknown){await send({kind,body});return receive("result");},async close(){
    try{await send({kind:"close"});await receive("closed");child.stdin.end();if(await exit!==0)throw Error("PREVIEW_HELPER_EXIT_FAILED");console.log("ISOLATED_PREVIEW_CLEANUP=PASS");}
    finally{lines.close();child.stdin.end();if(child.exitCode===null)child.kill();}
  }};
}

async function guard(){
  const name=process.env.ZOEBUILD_PREVIEW_REHEARSAL_DB??"";
  const nonce=process.env.ZOEBUILD_PREVIEW_REHEARSAL_NONCE??"";
  const uri=new URL(process.env.DATABASE_URL??"");
  if(process.platform!=="darwin"||process.env.NODE_ENV!=="test"||!/^zoebuild_media_preview_test_[a-f0-9]{12}$/.test(name)||!(/^[a-f0-9]{32}$/.test(nonce))||!(["postgres:","postgresql:"].includes(uri.protocol))||!(["127.0.0.1","localhost","[::1]"].includes(uri.hostname))||uri.port!=="55432"||uri.pathname!==`/${name}`||process.env.ZOEBUILD_MANAGED_R2_WRITES!=="0"||process.env.ZOEBUILD_MANAGED_R2_READS!=="1")throw Error("PREVIEW_REHEARSAL_DB_REFUSED");
  const id=await prisma.$queryRaw<Array<{db:string;port:number;recovery:boolean}>>`SELECT current_database() AS db,inet_server_port() AS port,pg_is_in_recovery() AS recovery`;
  const marker=await prisma.$queryRaw<Array<{nonce:string}>>`SELECT nonce FROM public.__zoebuild_media_preview_guard LIMIT 2`;
  if(id.length!==1||id[0]?.db!==name||id[0]?.port!==55432||id[0]?.recovery!==false||marker.length!==1||marker[0]?.nonce!==nonce)throw Error("PREVIEW_REHEARSAL_DB_IDENTITY_REFUSED");
}

describe.skipIf(process.env.ZOEBUILD_PREVIEW_REHEARSAL!=="1")("MEDIA4E2R4B3B3A isolated saved native source authority",()=>{
  it("uses real persisted V60/V61 with exact binary and stale-owner fences",async()=>{
    let runtime:Awaited<ReturnType<typeof openLinuxPreview>>|undefined;
    try{
      await guard();
      const owned=await requireOwnedReactPreviewProject({access,buildProjectId:scope.buildProjectId});
      expect(owned.sourceVersion).toBe(59);
      const port=createPrismaManagedBinaryPort(prisma);
      const base=await port.readOwnedRevision({scope,sourceVersion:59});
      expect(base?.kind).toBe("legacy");
      const raw=await loadHydratedManagedBinaryRevision({scope,sourceVersion:59,port,readObject:readManagedBinaryR2Object});
      const workspace=parseBuildWorkspaceMutation(raw);
      const refs=readNativePlacementReferences(workspace);expect(refs.length).toBe(4);
      const bound=createPrismaBuildMediaCatalog();
      const variants=[];
      for(const reference of refs){
        const row=await readPrivateBuildMediaVariant({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:reference.assetId,profileId:reference.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore()});
        if(!row||row.variant.sha256!==reference.sha256)throw Error("REHEARSAL_VARIANT_UNAVAILABLE");
        variants.push({...row,reference});
      }
      const prepared=prepareManagedNativePlacement({scope,workspace,variants,timestamp:Date.now()});
      const candidate=parseBuildWorkspaceMutation(prepared.workspace);
      expect(readNativePlacementReferences(candidate)).toEqual([]);
      const detached=createRegisteredDetachedProductionBuildJob({buildProjectId:scope.buildProjectId,specification:owned.specification,sourceVersion:60,workspace:candidate});
      expect(detached.request.binaryManifest.length).toBe(7);
      const actor=await requireRunnerActorKey(scope.ownerId);
      const secret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET??"";
      if(secret.length<32||process.env.ZOEBUILD_PREVIEW_AUTHORITY_ENABLED!=="true"||process.env.ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED!=="true")throw Error("REHEARSAL_AUTHORITY_CONFIGURATION_REQUIRED");
      const call=(request:unknown,mode:"read"|"attest",actorKey=actor,auth=secret)=>POST(new Request("http://localhost/api/internal/build/preview-source-authority",{method:"POST",headers:{"content-type":"application/json","x-zoebuild-preview-authority":auth},body:JSON.stringify({actorKey,request,detachedMedia:mode})}));
      expect((await call(detached.request,"read")).status).toBe(409);
      console.log("UNSAVED_V60_AUTHORITY_REJECTED=PASS");
      const writer=createPrismaBuildProjectSourceWriter(prisma);
      await guard();
      const saved=await writer.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate});
      expect(saved?.sourceVersion).toBe(60);
      const readSaved=(sourceVersion:number)=>createOwnedDetachedReactPreviewSourceFromSavedSource({access,buildProjectId:scope.buildProjectId,sourceVersion});
      const v60=await readSaved(60);
      expect(v60.request).toEqual(detached.request);
      const read=await call(v60.request,"read");expect(read.status).toBe(200);
      expect(read.headers.get("content-type")).toBe("application/octet-stream");
      const bytes=Buffer.from(await read.arrayBuffer());
      let offset=0;
      for(const file of v60.request.binaryManifest){
        expect(`sha256:${sha(bytes.subarray(offset,offset+file.sizeBytes))}`).toBe(file.checksum);
        offset+=file.sizeBytes;
      }
      expect(offset).toBe(bytes.byteLength);expect(bytes.byteLength).toBe(7374154);
      expect(read.headers.get("content-length")).toBe(String(offset));
      expect((await call(v60.request,"attest")).status).toBe(200);
      expect((await call(v60.request,"read",`u:${randomBytes(32).toString("hex")}`)).status).toBe(409);
      expect((await call(v60.request,"read",actor,"invalid")).status).toBe(403);
      const changed={...v60.request,files:v60.request.files.map((f,i)=>i===0?{...f,content:f.content+"\n"}:f)};
      expect((await call(changed,"read")).status).toBe(409);
      console.log("V60_REAL_SAVED_AUTHORITY=PASS MEDIA_FILES=7");
      let startedChildren:string[]|undefined;
      const fetchBody=(version:number,path:string,accept:"*/*"|"text/css"="*/*")=>({buildProjectId:scope.buildProjectId,sourceVersion:version,path,method:"GET",accept});
      const browserMedia=new Map<string,NonNullable<NonNullable<PreviewReply["body"]>["response"]>>();
      const verifyMedia=async(version:number)=>{
        if(!runtime)throw Error("PREVIEW_RUNTIME_REQUIRED");
        for(const f of v60.request.binaryManifest){
          expect(f.path.startsWith("public/")).toBe(true);
          const result=await runtime.command("fetch",fetchBody(version,f.path.slice("public/".length)));
          expect(result.status).toBe(200);expect(result.body?.sourceVersion).toBe(version);
          const r=result.body?.response;expect(r?.status).toBe(200);
          if(!r)throw Error("PREVIEW_MEDIA_RESPONSE_MISSING");
          const data=Buffer.from(r.bodyBase64,"base64");expect(data.length).toBe(f.sizeBytes);expect("sha256:"+sha(data)).toBe(f.checksum);
          expect(result.children).toEqual(startedChildren);
          if(version===60&&process.env.ZOEBUILD_NATIVE_MEDIA_BROWSER_PROBE==="1")browserMedia.set(f.path,r);
        }
      };
      if(process.env.ZOEBUILD_NATIVE_MEDIA_LINUX_PREVIEW_ACCEPTANCE==="1"){
        runtime=await openLinuxPreview(actor,secret);
        const t=Date.now();const start=await runtime.command("start",v60.request);
        if(start.status!==200)console.log(JSON.stringify({previewStartStatus:start.status,code:start.body?.code}));
        expect(start.status).toBe(200);expect(start.body?.preview?.sourceVersion).toBe(60);expect(start.body?.preview?.buildProjectId).toBe(scope.buildProjectId);
        startedChildren=start.children;expect(startedChildren?.length).toBe(1);
        expect(runtime.stats.reads).toBe(1);expect(runtime.stats.bytes).toBe(7374154);expect(runtime.stats.attests).toBeGreaterThanOrEqual(3);
        const home=await runtime.command("fetch",fetchBody(60,""));expect(home.status).toBe(200);expect(home.body?.response?.status).toBe(200);
        await verifyMedia(60);
        expect((await runtime.command("foreign",fetchBody(60,""))).status).toBe(404);
        console.log(JSON.stringify({previewStartMs:Date.now()-t,mediaFiles:7,authorityReads:runtime.stats.reads,authorityBinaryBytes:runtime.stats.bytes}));
        console.log("NATIVE_LINUX_PREVIEW_V60=PASS");
        if(process.env.ZOEBUILD_NATIVE_MEDIA_BROWSER_PROBE==="1"){
          await probeNativeMediaInChrome(browserMedia);browserMedia.clear();
        }
      }
      const css=candidate.nodes.find(n=>n.kind==="file"&&!n.binary&&n.name.endsWith(".css")&&v60.request.files.some(f=>f.path===pathOf(candidate.nodes,n.id)));
      if(!css||css.kind!=="file")throw Error("REHEARSAL_CSS_NOT_FOUND");
      if(runtime){
        const cssPath=pathOf(candidate.nodes,css.id);
        const warm=await runtime.command("fetch",fetchBody(60,cssPath+"?direct","text/css"));
        expect(warm.status).toBe(200);expect(warm.body?.response?.status).toBe(200);
        const connected=await runtime.command("hmr_open",{buildProjectId:scope.buildProjectId,sourceVersion:60,css:cssPath});
        expect(connected.status).toBe(200);expect(connected.body?.action).toBe("connected");
        console.log("NATIVE_VITE_GATEWAY_CONNECTED=PASS");
      }
      const marker="\n:root { --zoebuild-preview-rehearsal: 61; }\n";
      const next=parseBuildWorkspaceMutation({...candidate,nodes:candidate.nodes.map(n=>n.id===css.id&&n.kind==="file"?{...n,content:n.content+marker,updatedAt:Date.now()}:n)});
      await guard();
      const updated=await writer.saveOwnedBuildProjectSource({...scope,baseVersion:60,workspace:next});expect(updated?.sourceVersion).toBe(61);
      const v61=await readSaved(61);
      expect(v61.request.binaryManifest).toEqual(v60.request.binaryManifest);
      const oldFiles=new Map(v60.request.files.map(f=>[f.path,f.content]));
      const changedFiles=v61.request.files.filter(f=>oldFiles.get(f.path)!==f.content);
      expect(changedFiles.length).toBe(1);expect(changedFiles[0]?.path).toBe(pathOf(candidate.nodes,css.id));
      expect((await call(v60.request,"attest")).status).toBe(409);
      expect((await call(v61.request,"attest")).status).toBe(200);
      const read61=await call(v61.request,"read");expect(read61.status).toBe(200);
      expect(sha(new Uint8Array(await read61.arrayBuffer()))).toBe(sha(bytes));
      if(runtime){
        const before={...runtime.stats};const t=Date.now();
        const result=await runtime.command("update",v61.request);
        if(result.status!==200)console.log(JSON.stringify({previewUpdateStatus:result.status,code:result.body?.code}));
        expect(result.status).toBe(200);expect(result.body?.action).toBe("updated");expect(result.body?.sourceVersion).toBe(61);expect(result.children).toEqual(startedChildren);
        expect(runtime.stats.reads).toBe(before.reads);expect(runtime.stats.bytes).toBe(before.bytes);expect(runtime.stats.attests-before.attests).toBeGreaterThanOrEqual(2);
        const updateMs=Date.now()-t;
        const hmr=await runtime.command("hmr_result",{});
        expect(hmr.status).toBe(200);expect(hmr.body?.action).toBe("css_update");
        console.log("NATIVE_VITE_CSS_UPDATE_EVENT=PASS");
        const cssPath=changedFiles[0]?.path;if(!cssPath)throw Error("PREVIEW_CSS_PATH_MISSING");
        const cssResponse=await runtime.command("fetch",fetchBody(61,cssPath,"text/css"));
        expect(cssResponse.status).toBe(200);expect(cssResponse.body?.response?.status).toBe(200);
        expect(Buffer.from(cssResponse.body?.response?.bodyBase64??"","base64").toString("utf8")).toContain("--zoebuild-preview-rehearsal");
        await verifyMedia(61);
        expect((await runtime.command("stale",v60.request)).status).toBe(409);
        expect((await runtime.command("fetch",fetchBody(60,""))).status).not.toBe(200);
        console.log(JSON.stringify({updateMs,unchangedContainer:true,changedTextFiles:1,verifiedMediaFiles:7,updateAuthorityBinaryBytes:runtime.stats.bytes-before.bytes,updateAttestations:runtime.stats.attests-before.attests}));
        console.log("MEDIA4E2R4B3B3B_LINUX_PREVIEW_UPDATE=PASS");
      }
      console.log(JSON.stringify({isolatedBase:59,isolatedStart:60,isolatedUpdate:61,binaryFiles:7,binaryBytes:offset,changedTextFiles:1,changedPath:changedFiles[0]?.path}));
      console.log("MEDIA4E2R4B3B3A_SAVED_SOURCE_AUTHORITY=PASS");
    }finally{try{await runtime?.close();}finally{await prisma.$disconnect();}}
  },process.env.ZOEBUILD_NATIVE_MEDIA_LINUX_PREVIEW_ACCEPTANCE==="1"?1100000:180000);
});
