import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {trustedPrismaNativeToolCommand,TRUSTED_PRISMA_VERSION} from "./trustedBuildOperations.js";

import {collectStandaloneGeneratedClient,rememberStandaloneGeneratedClient,readStandaloneGeneratedClient,restoreStandaloneGeneratedClient,standaloneCompiledCandidateKey} from "./standaloneCompiledCandidateCache.js";
import {resolveSandboxProfile} from "../execution/sandboxProfile.js";
import {trustedPnpmWorkspaceEnvironment} from "./trustedPnpmWorkspaceEnvironment.js";
import {workspaceRuntimeEnvironment} from "../workspace/workspaceFilesystemPolicy.js";
import type {DependencyLayerLease} from "./previewDependencyLayerStore.js";

const fail=():never=>{throw Error("APP_DATABASE_CLIENT_GENERATION_DENIED");};
/** No real database URL, no candidate-supplied argv, no lifecycle hooks. The
 * private Worker already owns an offline writable workspace and readonly
 * signed dependency tree. Generated client is an ephemeral build output. */
export const STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND=Object.freeze(["node","--input-type=commonjs","-e",String.raw`
const {spawnSync}=require('node:child_process');
const env={...process.env,DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/unused'};
const result=spawnSync(process.execPath,['/workspace/node_modules/prisma/build/index.js','generate','--config','/workspace/prisma.config.ts','--generator','client'],{env,stdio:'inherit',timeout:60000});
if(result.error||result.status!==0)process.exit(1);
`]);
export function standalonePrismaClientCommands(request:ProductionBuildJobRequestV1):readonly (readonly string[])[]|null{
 const manifest=JSON.parse(request.files.find(f=>f.path==="package.json")?.content??"{}") as {dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>};
 const version=manifest.dependencies?.["@prisma/client"]??manifest.devDependencies?.["@prisma/client"];
 if(version===undefined)return null;
 if(version!==TRUSTED_PRISMA_VERSION||manifest.dependencies?.["@prisma/client"]!==TRUSTED_PRISMA_VERSION||!request.files.some(f=>f.path==="prisma.config.ts")||!request.files.some(f=>/^prisma\/.+\.prisma$/.test(f.path)))return fail();
 const check=trustedPrismaNativeToolCommand(request,"check");if(!check)return fail();
 if(request.files.some(f=>f.path==="src/generated"||f.path.startsWith("src/generated/"))||request.binaryFiles?.some(f=>f.path==="src/generated"||f.path.startsWith("src/generated/")))return fail();
 return [check,STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND];
}
export async function verifyStandalonePrismaGenerationSource(request:ProductionBuildJobRequestV1,workspaceDir:string,generated:boolean):Promise<void>{
 const root=path.resolve(workspaceDir);
 if(root!==workspaceDir||await fs.realpath(root)!==root)return fail();
 for(const f of [...request.files,...request.binaryFiles??[]]){
  const absolute=path.resolve(root,f.path);
  if(!absolute.startsWith(root+path.sep)||path.relative(root,absolute)!==f.path||await fs.realpath(absolute)!==absolute||!(await fs.lstat(absolute)).isFile())return fail();
  const bytes="content" in f?Buffer.from(f.content,"utf8"):Buffer.from(f.data,"base64");
  if(!createHash("sha256").update(await fs.readFile(absolute)).digest().equals(createHash("sha256").update(bytes).digest()))return fail();
 }
 const output=path.join(root,"src/generated");
 if(!generated){
  const state=await fs.lstat(output).catch((e:NodeJS.ErrnoException)=>{if(e.code==="ENOENT")return null;throw e;});
  if(state)return fail();return;
 }
 if(await fs.realpath(output)!==output||!(await fs.lstat(output)).isDirectory())return fail();
 const client=path.join(output,"prisma/client.ts");
 if(await fs.realpath(client)!==client||!(await fs.lstat(client)).isFile()||(await fs.stat(client)).size===0)return fail();
 async function tree(dir:string):Promise<void>{
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   const p=path.join(dir,entry.name);if(entry.isSymbolicLink())return fail();
   if(entry.isDirectory())await tree(p);else if(!entry.isFile())return fail();
  }
 }
 await tree(output);
}

type ClientReuseScope=Readonly<{ownerKey:string;imageId:string;lease:DependencyLayerLease}>;
// Only the conventional declarative config is eligible. Other valid configs
// still execute the existing offline generation (including custom options).
const declarativeConfig=/^\s*import\s*\{\s*defineConfig\s*,\s*env\s*\}\s*from\s*(?:"prisma\/config"|'prisma\/config')\s*;?\s*export\s+default\s+defineConfig\s*\(\s*\{\s*schema\s*:\s*(?:"prisma\/schema\.prisma"|'prisma\/schema\.prisma')\s*,\s*migrations\s*:\s*\{\s*path\s*:\s*(?:"prisma\/migrations"|'prisma\/migrations')\s*,?\s*\}\s*,\s*datasource\s*:\s*\{\s*url\s*:\s*env\s*\(\s*(?:"DATABASE_URL"|'DATABASE_URL')\s*\)\s*,?\s*\}\s*,?\s*\}\s*\)\s*;?\s*$/;
const canonicalGenerator=/^\s*provider\s*=\s*"prisma-client"\s+output\s*=\s*"\.\.\/src\/generated\/prisma"\s*$/;
export function standaloneGeneratedClientKey(request:ProductionBuildJobRequestV1,scope:ClientReuseScope|undefined,commands:readonly (readonly string[])[]):string|null{
 if(!scope?.lease.verifiedLayerIdentity||request.binaryFiles?.length)return null;
 const config=request.files.find(f=>f.path==="prisma.config.ts")?.content;
 const schemas=request.files.filter(f=>/\.prisma$/.test(f.path));
 if(!config||!declarativeConfig.test(config)||schemas.length!==1||schemas[0]?.path!=="prisma/schema.prisma")return null;
 const schema=schemas[0].content;
 const generators=[...schema.matchAll(/\bgenerator\s+(\w+)\s*\{([^{}]*)\}/g)];
 if((schema.match(/\bgenerator\b/g)??[]).length!==1)return null;
 if(generators.length!==1||generators[0]?.[1]!=="client"||!canonicalGenerator.test(generators[0]?.[2]??""))return null;
 // Whole exact source, including the signed dependency approval. No schema-
 // only reuse, no cross-owner/project reuse, no unverified dependency tree.
 const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
 return standaloneCompiledCandidateKey({ownerKey:scope.ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,
  snapshotSha256:digest([...request.files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)),
  layerKey:scope.lease.verifiedLayerIdentity,layerIdentity:scope.lease.verifiedLayerIdentity,imageId:scope.imageId,
  compilerPolicy:digest(["standalone-generated-client-v1",process.arch,resolveSandboxProfile("build"),trustedPnpmWorkspaceEnvironment(),workspaceRuntimeEnvironment(),commands])});
}

/** Same offline preparation for verification and the native database preview.
 * The trusted caller supplies a strictly cleaned, pinned, networkless build
 * executor. No database credential or binding is accepted by this function. */
export async function runStandalonePrismaClientGeneration(
 request:ProductionBuildJobRequestV1,workspaceDir:string,
 execute:(command:readonly string[])=>Promise<void>,
 reuse?:ClientReuseScope,
):Promise<void>{
 const commands=standalonePrismaClientCommands(request);
 if(!commands)return;
 await verifyStandalonePrismaGenerationSource(request,workspaceDir,false);
 const key=standaloneGeneratedClientKey(request,reuse,commands);
 const cached=key?readStandaloneGeneratedClient(key):null;
 if(cached){
  // A failed restoration is terminal for this workspace; never run a
  // generator over partial output. Callers retain strict cleanup ownership.
  await restoreStandaloneGeneratedClient(cached,workspaceDir);
  await verifyStandalonePrismaGenerationSource(request,workspaceDir,true);
  console.info("[ZOE-PRISMA-CLIENT-REUSE]",{mode:"hit"});
  return;
 }
 for(const command of commands)await execute(command);
 await verifyStandalonePrismaGenerationSource(request,workspaceDir,true);
 if(key){
  const outputs=await collectStandaloneGeneratedClient(request,workspaceDir);
  if(outputs)rememberStandaloneGeneratedClient(key,outputs);
  console.info("[ZOE-PRISMA-CLIENT-REUSE]",{mode:outputs?"retained":"ineligible-output"});
 }else if(reuse)console.info("[ZOE-PRISMA-CLIENT-REUSE]",{mode:"ineligible-identity"});
}
