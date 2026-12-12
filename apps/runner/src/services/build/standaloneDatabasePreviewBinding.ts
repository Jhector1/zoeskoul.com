import type { FullStackPreviewLease } from "./sharedPreviewRegistry.js";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { DatabaseRuntimeAuthorizationDenied, requestStandaloneDatabaseRuntimeAuthority } from "./tanstackSavedSourceAuthorityClient.js";
import { openStandaloneDatabaseSandbox, type StandaloneDatabaseSandbox } from "./standaloneDatabaseSandbox.js";

/** Derive database need only from the admitted saved source. A partial Prisma
 * setup is still database-bearing and must fail closed, not run unbound. */
export function standaloneDatabaseSourceRequiresBinding(source:Pick<ProductionBuildJobRequestV1,"files">):boolean {
  const manifest=JSON.parse(source.files.find(f=>f.path==="package.json")?.content??"{}") as {dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>};
  return [manifest.dependencies,manifest.devDependencies].some(deps=>deps&&("@prisma/client" in deps||"prisma" in deps))||
    source.files.some(f=>f.path==="prisma.config.ts"||/^prisma\/.+\.prisma$/.test(f.path)||f.path.startsWith("prisma/migrations/"));
}
function requireThat(v:unknown):asserts v {if(!v)throw Error("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");}
export function parseStandaloneDatabaseRuntimeGrant(value:unknown) {
  requireThat(value&&typeof value==="object"&&!Array.isArray(value));
  const v=value as Record<string,unknown>;
  requireThat(Object.keys(v).length===7&&v.ok===true&&typeof v.bindingFingerprint==="string"&&/^[a-f0-9]{64}$/.test(v.bindingFingerprint)&&typeof v.database==="string"&&/^zb_[a-f0-9]{40}$/.test(v.database)&&v.username===v.database+"_r"&&typeof v.password==="string"&&/^[a-f0-9]{64}$/.test(v.password)&&typeof v.port==="number"&&Number.isInteger(v.port)&&v.port>0&&v.port<=65535&&typeof v.caPem==="string"&&v.caPem.includes("-----BEGIN CERTIFICATE-----")&&v.caPem.length<=128*1024);
  return {bindingFingerprint:v.bindingFingerprint,database:v.database,username:v.database+"_r",password:v.password,port:v.port,caPem:v.caPem};
}
type RevisionHandover=(lease:FullStackPreviewLease,next:ProductionBuildJobRequestV1)=>Promise<(()=>Promise<void>)|null>;
const handovers=new WeakMap<StandaloneDatabaseSandbox,RevisionHandover>();
export function makeStandaloneDatabasePreviewBindingFactory(input:Readonly<{ownerKey:string;projectId:string;sourceVersion:number;source:ProductionBuildJobRequestV1;workspaceRoot:string;filesystemPolicy:string;sandboxUser:string}>,deps:Readonly<{env?:Readonly<Record<string,string|undefined>>;request?:typeof requestStandaloneDatabaseRuntimeAuthority;open?:typeof openStandaloneDatabaseSandbox}>={}) {
  const env=deps.env??process.env;
  requireThat(input.source.buildProjectId===input.projectId&&input.source.sourceVersion===input.sourceVersion);
  if(!standaloneDatabaseSourceRequiresBinding(input.source))return undefined;
  requireThat(env.RUNNER_EXECUTION_POOL==="zoebuild"&&/^[A-Za-z0-9_-]{4,128}$/.test(input.projectId));
  requireThat(/^u:[a-f0-9]{64}$/.test(input.ownerKey)&&Number.isSafeInteger(input.sourceVersion)&&input.sourceVersion>0&&input.filesystemPolicy==="shared-group-v1"&&input.sandboxUser==="1000:0");
  const request=deps.request??requestStandaloneDatabaseRuntimeAuthority;
  const open=deps.open??openStandaloneDatabaseSandbox;
  return async()=>{
    const scope={ownerKey:input.ownerKey,projectId:input.projectId,sourceVersion:input.sourceVersion,environment:"development" as const};
    let version=input.sourceVersion;
    let grant=parseStandaloneDatabaseRuntimeGrant(await request(input.ownerKey,{action:"resolve",projectId:input.projectId,sourceVersion:input.sourceVersion}));
    const authorize=async()=>{
      try {
        if(env.RUNNER_EXECUTION_POOL!=="zoebuild")return false;
        const v=await request(input.ownerKey,{action:"authorize",projectId:input.projectId,sourceVersion:version,bindingFingerprint:grant.bindingFingerprint});
        if(!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===1&&(v as {ok?:unknown}).ok===true)return true;
        throw Error("APP_DATABASE_RUNTIME_AUTHORITY_UNAVAILABLE");
      }catch(error){if(error instanceof DatabaseRuntimeAuthorizationDenied)return false;throw error;}
    };
    const binding=await open({workspaceRoot:input.workspaceRoot,pool:"zoebuild",filesystemPolicy:input.filesystemPolicy,sandboxUser:input.sandboxUser,scope,target:{host:"127.0.0.1",port:grant.port,caPem:grant.caPem,database:grant.database,username:grant.username,purpose:"runtime",transport:"private-unix"},password:grant.password,leaseMs:15*60_000,renewOnAuthorization:true,authorize});
    if(binding.suspendForRevision&&binding.resumeAfterRevision)handovers.set(binding,async(lease,next)=>{
      if(env.RUNNER_EXECUTION_POOL!=="zoebuild"||lease.mode!=="development"||lease.ownerKey!==input.ownerKey||lease.buildProjectId!==input.projectId||lease.sourceVersion!==version||next.buildProjectId!==input.projectId||next.sourceVersion<=version||!standaloneDatabaseSourceRequiresBinding(next)||!binding.suspendForRevision!())return null;
      let replacement:ReturnType<typeof parseStandaloneDatabaseRuntimeGrant>;
      try{
        replacement=parseStandaloneDatabaseRuntimeGrant(await request(input.ownerKey,{action:"rebind",projectId:input.projectId,sourceVersion:next.sourceVersion,previousSourceVersion:version,previousBindingFingerprint:grant.bindingFingerprint}));
      }catch{return null;}
      // A rebind authorizes the same allocation, not a replacement database
      // or credential. The already mounted URL must remain byte-equivalent.
      if(!binding.isOpen()||replacement.database!==grant.database||replacement.username!==grant.username||replacement.password!==grant.password||replacement.port!==grant.port||replacement.caPem!==grant.caPem||replacement.bindingFingerprint===grant.bindingFingerprint)return null;
      const previousVersion=version;
      let used=false;
      return async()=>{
        requireThat(!used&&version===previousVersion&&binding.isOpen());used=true;
        grant=replacement;version=next.sourceVersion;
        try{requireThat(await binding.resumeAfterRevision!()&&binding.isAvailable?.()!==false);}catch(error){await binding.close();throw error;}
      };
    });
    return binding;
  };
}
// This is only liveness metadata for the canonical preview registry, not a
// second preview lifecycle. Remove the entry only after Docker removal.
const bindings=new Map<string,StandaloneDatabaseSandbox>();
export function trackStandaloneDatabasePreview(containerId:string,binding:StandaloneDatabaseSandbox){bindings.set(containerId,binding);}
export function forgetStandaloneDatabasePreview(containerId:string){bindings.delete(containerId);}
export function standaloneDatabasePreviewIsLive(containerId:string,requiresDatabase:boolean,env:Readonly<Record<string,string|undefined>>=process.env){
  const binding=bindings.get(containerId);
  return requiresDatabase?env.RUNNER_EXECUTION_POOL==="zoebuild"&&binding?.isOpen()===true:!binding;
}

export function canPrepareStandaloneDatabasePreviewRevision(lease:FullStackPreviewLease){
  const binding=bindings.get(lease.containerId);
  return !!binding&&binding.isOpen()&&handovers.has(binding);
}
export async function prepareStandaloneDatabasePreviewRevision(lease:FullStackPreviewLease,next:ProductionBuildJobRequestV1){
  const binding=bindings.get(lease.containerId);
  return binding&&binding.isOpen()?await handovers.get(binding)?.(lease,next)??null:null;
}
export function standaloneDatabasePreviewAvailability(containerId:string){
  const binding=bindings.get(containerId);
  if(!binding)return "unbound" as const;
  if(!binding.isOpen())return "retired" as const;
  return binding.isAvailable?.()===false?"suspended" as const:"available" as const;
}

export class StandaloneDatabasePreviewUnavailable extends Error {
  constructor(){super("Application database temporarily unavailable.");}
}
