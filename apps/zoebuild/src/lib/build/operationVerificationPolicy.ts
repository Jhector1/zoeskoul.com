import {projectRequiresDatabase} from "@zoeskoul/build-preparation";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {isBrowserQualityEvidence,publicMediaResource,type TanstackWorkerRuntimeSmokeV1} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {assertBuildMediaImageSignature} from "@zoeskoul/build-application";
import {
  isNativeAvMime, isWebsitePassiveAssetMime, publicMediaInventory,
  type ProductionBuildJobRequestV1,
} from "@zoeskoul/build-executor-contracts";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {applicationBinaryPath} from "./projectApplicationBinary";
import {ManagedBinaryRevisionError,validateServerVerifiedBinaryAsset} from "./managedBinaryRevision";
import type {VerifiedManagedVariantNode} from "./managedBinaryStaging";
import {assertZipAvSignature} from "./quickImportAvSignature";
import {assertWebsitePassiveAssetStructure} from "./websitePassiveAssetStructure";

type Replacement = Readonly<{
  boundary:"replacement";
  ownerId:string;
  buildProjectId:string;
  sourceVersion:number;
  workspace:WorkspaceStateV2;
  next:WorkspaceStateV2;
  before:ProductionBuildJobRequestV1;
  after:ProductionBuildJobRequestV1;
  verified:readonly VerifiedManagedVariantNode[];
}>;

type QualityReview = Readonly<{
  boundary:"browser-quality"; before:WorkspaceStateV2; request:ProductionBuildJobRequestV1;
  smoke:TanstackWorkerRuntimeSmokeV1; database:boolean; commerce:boolean;
  requiredPath?:string;
}>;

// Compare actual references per file and occurrence. Moving an old URL to a new
// file, duplicating it or admitting bytes at that URL requires a new check.
function historicalMissingMedia(input:QualityReview){
  const {smoke,request,before}=input;
  if(smoke.state!=="failed"||smoke.stage!=="browser"||smoke.functionalVerification||
    !isBrowserQualityEvidence(smoke.browserQuality,smoke.browserDiagnostic)||
    input.commerce||request.browserChecks||projectRequiresDatabase(input.database,request.files))return false;
  const admitted=new Set(request.binaryFiles?.map(f=>f.path));
  const historical=new Set<string>();
  const original=new Map<string,string>();
  for(const node of before.nodes)if(node.kind==="file"){
    const path=pathOf(before.nodes,node.id);
    if(node.binary)admitted.add(path);
    else original.set(path,node.content);
  }
  const refs=(content:string)=>{
    const counts=new Map<string,number>();
    for(const match of content.matchAll(/\/media\/[^"'\s`<>)]{1,512}/g)){
      const resource=publicMediaResource(match[0].slice(1));
      if(resource)counts.set("/"+resource.path,(counts.get("/"+resource.path)??0)+1);
    }
    return counts;
  };
  for(const file of request.files){
    if(!file.content.includes("/media/"))continue;
    const prior=refs(original.get(file.path)??"");
    for(const [url,count] of refs(file.content)){
      if(admitted.has("public"+url))continue;
      if((prior.get(url)??0)<count||request.sourceVersion===0)return false;
      historical.add(url);
    }
  }
  return smoke.browserQuality.missing.every(item=>historical.has(item.path)&&
    !admitted.has("public"+item.path)&&input.requiredPath!=="public"+item.path);
}

type Input = QualityReview | Replacement |
  {boundary:"catalog"; removed:ReadonlySet<string>; restored:ReadonlyMap<string,number>} |
  {boundary:"review"; before:WorkspaceStateV2; after:WorkspaceStateV2; allowLocalStyle:boolean} |
  {boundary:"draft"|"candidate"|"recovery"|"publication"|"preview"; sourceVersion:number;
   files?:readonly {path:string}[]};

const runtime={kind:"runtime",requireRuntimeReceipt:true,requirePublicBinaryAssets:true} as const;

// This is an additional format check on immutable, already decoded catalog
// objects. It cannot substitute for the catalog's decoder or ownership check.
function validDelta(input:Replacement):boolean {
  const {before,after,ownerId,buildProjectId,sourceVersion,verified}=input;
  if(!ownerId||!buildProjectId||!Number.isSafeInteger(sourceVersion)||sourceVersion<1||!verified.length)return false;
  for(const request of [before,after]){
    if(request.protocolVersion!==1||request.operation!=="production-build"||
       request.buildProjectId!==buildProjectId||request.sourceVersion!==sourceVersion||
       request.stackId!=="tanstack-start-v1"||request.templateId!=="tanstack-start-v1"||request.browserChecks)return false;
  }
  if(!isDeepStrictEqual(before.files,after.files))return false;
  const affected=new Set(verified.map(v=>v.nodeId));
  if(affected.size!==verified.length)return false;
  const previous=new Map(input.workspace.nodes.map(node=>[node.id,node]));
  const normalized={...input.next,nodes:input.next.nodes.map(node=>{
    if(!affected.has(node.id))return node;
    const prior=previous.get(node.id);
    if(node.kind!=="file"||!node.binary||prior?.kind!=="file"||!prior.binary||
       !Number.isSafeInteger(node.updatedAt)||node.updatedAt<prior.updatedAt)return null;
    return {...node,binary:prior.binary,updatedAt:prior.updatedAt};
  })};
  if(!isDeepStrictEqual(normalized,input.workspace))return false;
  const old=publicMediaInventory(before),current=publicMediaInventory(after);
  if(old.size!==current.size||old.size!==before.binaryFiles?.length||current.size!==after.binaryFiles?.length)return false;
  const expected=new Map<string,VerifiedManagedVariantNode["asset"]>();
  for(const {nodeId,asset} of verified){
    const path=applicationBinaryPath(input.next,nodeId);
    if(!path||applicationBinaryPath(input.workspace,nodeId)!==path||expected.has(path))return false;
    expected.set(path,validateServerVerifiedBinaryAsset(asset,{ownerId,buildProjectId}));
  }
  for(const [url,file] of current){
    const prior=old.get(url);
    if(!prior||prior.mimeType!==file.mimeType)return false;
    const asset=expected.get(file.path);
    if(!asset){if(!isDeepStrictEqual(prior,file))return false;continue;}
    if(!/^(?:image|audio|video|font)\//.test(file.mimeType)||asset.mimeType!==file.mimeType||
       asset.byteLength!==file.sizeBytes||"sha256:"+asset.sha256!==file.checksum)return false;
    // The admitted node has the same public URL and MIME in both manifests.
    // Renaming, relocating or substituting any reference fails above.
    const original=Buffer.from(prior.data,"base64");
    if(original.length!==prior.sizeBytes||original.toString("base64")!==prior.data||
       "sha256:"+createHash("sha256").update(original).digest("hex")!==prior.checksum)return false;
    const bytes=Buffer.from(file.data,"base64");
    if(bytes.length!==file.sizeBytes||bytes.toString("base64")!==file.data||
       createHash("sha256").update(bytes).digest("hex")!==asset.sha256)return false;
    try{
      if(isWebsitePassiveAssetMime(file.mimeType))assertWebsitePassiveAssetStructure(bytes,file.mimeType);
      else if(isNativeAvMime(file.mimeType))assertZipAvSignature(bytes,file.mimeType);
      else assertBuildMediaImageSignature(bytes,file.mimeType);
    }catch{throw new ManagedBinaryRevisionError("MANAGED_BINARY_INTEGRITY");}
    expected.delete(file.path);
  }
  return expected.size===0;
}

/** Server boundaries supply verified inputs, never prompts, roles or client
 * assertions. Saving an editor draft or opening a preview grants no receipt. */
export function resolveVerificationPolicy(input:Input){
  switch(input.boundary){
    case "browser-quality":
      return historicalMissingMedia(input)?{kind:"advisory"} as const:{kind:"blocked"} as const;
    case "catalog":
      return !input.removed.size&&!input.restored.size
        ? {kind:"catalog",runtimeVerification:"not-run"} as const
        : {kind:"linked-revision",runtimeVerification:"not-run"} as const;
    case "replacement":
      try{
        if(validDelta(input))return {kind:"media-only",runtimeVerification:"not-run"} as const;
      }catch(error){
        if(error instanceof ManagedBinaryRevisionError&&error.code==="MANAGED_BINARY_INTEGRITY")throw error;
      }
      return runtime;
    case "draft":
      return {kind:"draft",runtimeVerification:"not-run",acceptance:runtime.kind} as const;
    case "preview":
      if(input.sourceVersion>0&&Number.isSafeInteger(input.sourceVersion)&&input.files?.length)
        return {kind:"preview",requireSsr:true,requireMedia:true,runtimeVerification:"not-run"} as const;
      return runtime;
    case "review":{
      // Legacy local CSS drafts only. A path allowlist alone cannot prove
      // that a component, route or server handler is presentation-only.
      if(process.env.NODE_ENV==="production"||!input.allowLocalStyle||input.before.nodes.length!==input.after.nodes.length)return runtime;
      const previous=new Map(input.before.nodes.map(n=>[n.id,n]));
      const changes=input.after.nodes.filter(node=>!isDeepStrictEqual(node,previous.get(node.id)));
      const node=changes[0],old=node&&previous.get(node.id);
      if(changes.length===1&&node?.kind==="file"&&old?.kind==="file"&&!node.binary&&!old.binary&&
         node.name==="styles.css"&&node.parentId===old.parentId&&node.name===old.name&&
         !/[@\\]|url\s*\(|image-set\s*\(/i.test(old.content+node.content))
        return {kind:"local-style",runtimeVerification:"not-run"} as const;
      return runtime;
    }
    default:return runtime;
  }
}
