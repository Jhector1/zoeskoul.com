import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { authorizeTanstackBuildDependencies } from "./tanstackPreviewSourceAuthorization.js";
import { executeBuildStep } from "./executeProductionBuild.js";
import { trustedPrismaNativeToolCommand } from "./trustedBuildOperations.js";
import { STANDALONE_PRISMA_MIGRATION_COMMAND, isStandaloneMigrationExecutionScope, type StandaloneDatabaseSandbox, type StandaloneMigrationExecutionScope } from "./standaloneDatabaseSandbox.js";
import type { DependencyLayerLease } from "./previewDependencyLayerStore.js";

function requireThat(ok:unknown):asserts ok {if(!ok)throw new Error("APP_DATABASE_MIGRATION_SOURCE_DENIED");}
const digest=(value:Buffer|string)=>createHash("sha256").update(value).digest("hex");

/** Internal canonical Worker stage, not an HTTP job type. The caller must own
 * the admitted build slot, a fresh recovery-journal workspace, the exact
 * signed dependency installation and an authorized isolated allocation. Run
 * after dependency preparation, before any candidate-controlled build code.
 * Development DDL additionally requires an exact live migration drain. No
 * schema generation, automatic promotion or publication.
 * A migration-only result is deliberately not a runtime/build receipt. */
export async function runStandaloneVerificationMigration<S extends StandaloneMigrationExecutionScope>(input:Readonly<{
 request:ProductionBuildJobRequestV1;scope:S;
 workspaceDir:string;immutableImageId:string;dependencyLease?:DependencyLayerLease;
 runId:string;onContainerCreated(id:string):Promise<void>;onContainerRemoved(id:string):Promise<void>;
 openMigrationBinding(scope:S):Promise<StandaloneDatabaseSandbox>;
}>) {
 const scope=Object.freeze({...input.scope}) as S;
 requireThat(isStandaloneMigrationExecutionScope(scope)&&/^u:[a-f0-9]{64}$/.test(scope.ownerKey)&&
  scope.projectId===input.request.buildProjectId&&scope.sourceVersion===input.request.sourceVersion&&
  scope.snapshotSha256===digest(JSON.stringify({files:input.request.files,binaryFiles:input.request.binaryFiles??[]}))&&
  /^sha256:[a-f0-9]{64}$/.test(input.immutableImageId)&&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.runId));
 authorizeTanstackBuildDependencies(input.request);
 const packageJson=input.request.files.find(file=>file.path==="package.json")?.content;
 requireThat(packageJson);
 const manifest=JSON.parse(packageJson) as {dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>};
 requireThat(typeof (manifest.dependencies?.prisma??manifest.devDependencies?.prisma)==="string");
 const root=path.resolve(input.workspaceDir);
 requireThat(root===input.workspaceDir&&await fs.realpath(root)===root&&(await fs.lstat(root)).isDirectory());
 const expected=new Map<string,string>();
 for(const file of input.request.files){requireThat(!expected.has(file.path));expected.set(file.path,digest(file.content));}
 for(const file of input.request.binaryFiles??[]){requireThat(!expected.has(file.path));expected.set(file.path,digest(Buffer.from(file.data,"base64")));}
 // The existing fixed migration argv consumes prisma.config.ts. Preserve
 // multi-file schemas and all candidate-authored migration SQL.
 requireThat(expected.has("prisma.config.ts")&&[...expected.keys()].some(name=>/^prisma\/.+\.prisma$/.test(name))&&[...expected.keys()].some(name=>/^prisma\/migrations\/[^/]+\/migration\.sql$/.test(name)));
 for(const [name,hash] of expected){
  const absolute=path.resolve(root,name);
  requireThat(absolute.startsWith(root+path.sep)&&path.relative(root,absolute)===name&&await fs.realpath(absolute)===absolute&&(await fs.lstat(absolute)).isFile());
  requireThat(digest(await fs.readFile(absolute))===hash);
 }
 // Do not admit undeclared migrations, extra schema inputs or symlinks in the
 // Prisma tree. The rest of the workspace is owned by the canonical installer.
 async function verifyPrismaTree(dir:string):Promise<void>{
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   const absolute=path.join(dir,entry.name);requireThat(!entry.isSymbolicLink());
   if(entry.isDirectory())await verifyPrismaTree(absolute);
   else requireThat(entry.isFile()&&expected.has(path.relative(root,absolute)));
  }
 }
 await verifyPrismaTree(path.join(root,"prisma"));
 const tool=trustedPrismaNativeToolCommand(input.request,"check");requireThat(tool);
 const options={workspaceDir:root,step:"build" as const,strictCleanup:true,
   tanstackRunId:input.runId,immutableImageId:input.immutableImageId,...(input.dependencyLease?{dependencyLease:input.dependencyLease}:{}),
   onContainerCreated:input.onContainerCreated,onContainerRemoved:input.onContainerRemoved};
 // Prove the native executable and its version inside the exact offline
 // sandbox before opening credentials or consuming the authority claim.
 try {await executeBuildStep({...options,command:tool});}
 catch {console.warn("[ZOE-DB-MIGRATION]",{stage:"native-tool-check",outcome:"failed"});throw Error("APP_DATABASE_NATIVE_TOOL_NOT_READY");}
 console.info("[ZOE-DB-MIGRATION]",{stage:"native-tool-check",outcome:"completed"});
 let binding:StandaloneDatabaseSandbox;
 try {binding=await input.openMigrationBinding(scope);}
 catch {console.warn("[ZOE-DB-MIGRATION]",{stage:"credential-relay",outcome:"failed"});throw Error("APP_DATABASE_MIGRATION_BINDING_FAILED");}
 console.info("[ZOE-DB-MIGRATION]",{stage:"credential-relay",outcome:"completed"});
 try{
  await executeBuildStep({...options,command:STANDALONE_PRISMA_MIGRATION_COMMAND,databaseMigrationBinding:{binding,scope}});
  console.info("[ZOE-DB-MIGRATION]",{stage:"prisma-execution",outcome:"completed"});
 }catch{console.warn("[ZOE-DB-MIGRATION]",{stage:"prisma-execution",outcome:"failed"});throw Error("APP_DATABASE_MIGRATION_EXECUTION_FAILED");}
 finally{await binding.close();}
 return Object.freeze({state:"migration-complete" as const,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,sourceVersion:scope.sourceVersion,projectId:scope.projectId});
}
