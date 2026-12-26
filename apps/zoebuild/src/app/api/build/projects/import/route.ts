import {initializeFirstPreviewInventory,requireRetainedStorageCapacity} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import { NextResponse } from "next/server";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { assertCanCreateBuildProject, BuildAccessError, parseProjectSpecification } from "@zoeskoul/build-application";
import { Prisma } from "@zoeskoul/db";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { saveCodeProjectInTransaction } from "@zoeskoul/platform-server/projects/saveCodeProject";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { enforceBuildMutationOrigin } from "@/lib/server/enforceBuildMutationOrigin";
import { isBuildActorAdmin } from "@/lib/build/buildActorAdmin";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { parseQuickImportZip, readBoundedImportBody, QuickImportError } from "@/lib/build/quickImportZip";
import {validateQuickImportImages,quickImportTextBase,syncQuickImportImages} from "@/lib/build/quickImportImages";
import {ManagedBinaryCapacityRequired} from "@/lib/build/managedBinaryResource";
import { BuildWorkspaceMutationError } from "@/lib/build/buildWorkspaceMutation";
import {assertQuickSupportActor} from "@/lib/build/quickSupport";
import { createStarterProjectSpecification } from "@/lib/build/starterProjectSpecifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: object,status = 200) => NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export async function POST(req: Request) {
  if (!enforceBuildMutationOrigin(req)) return json({message:"Forbidden."},403);
  try {
    const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
    const ownerId = assertCanCreateBuildProject(access);
    if(!await isBuildActorAdmin(prisma,access))throw new BuildAccessError("BUILD_ACCESS_DENIED","ZIP import is available only to administrators.");
    const limited = await rateLimit("zoebuild-import:"+ownerId,{bucket:"zoebuild-project-create",limit:10,window:"1 h"});
    if (!limited.ok) return json({message:"Too many imports."},429);
    const {title,workspace} = await parseQuickImportZip(await readBoundedImportBody(req));
    const mediaCount=await validateQuickImportImages(workspace);
    const baseWorkspace=mediaCount?quickImportTextBase(workspace):workspace;
    const specification = parseProjectSpecification(createStarterProjectSpecification(title));
    const stackId = "tanstack-start-v1";
    const project = await prisma.$transaction(async tx => {
      if(access.supportActor)await assertQuickSupportActor(tx,access.supportActor);
      // Recheck the role after reading and validating the ZIP, before creating any project.
      if(!await isBuildActorAdmin(tx,access))throw new BuildAccessError("BUILD_ACCESS_DENIED","ZIP import is available only to administrators.");
      // Explicit owner-authored source import, not an AI generation or an
      // approved build. Dependency signing, preview and publication stay separate.
      const saved = await saveCodeProjectInTransaction(tx,{
        ownerId,title,language:workspace.language,workspace:asJson(baseWorkspace),
        settings:asJson({zoeBuild:{schemaVersion:1,stackId,templateId:stackId,dependencyLock:{manager:"pnpm",policy:"generate-once",lockfilePath:"pnpm-lock.yaml"},projectSpecification:specification}}),
        meta:asJson({product:"zoebuild",stackId,templateId:stackId,buildSpecificationVersion:1,sourceOrigin:"zip-import"}),
        entryPath:"src/router.tsx",activePath:pathOf(workspace.nodes,workspace.activeFileId),visibility:"private",scope:{kind:"personal"},
        createRevision:true,revisionNote:access.supportActor?"Admin support ZIP import: "+access.supportActor.reason:"Owner ZIP source import",createdById:access.supportActor?.userId??ownerId,
      });
      await initializeFirstPreviewInventory(tx,ownerId);
      const project=await tx.buildProject.create({data:{codeProjectId:saved.project.id,status:"draft",stackId,specVersion:1,specification:asJson(specification)},select:{id:true}});
      await requireRetainedStorageCapacity(tx,ownerId);
      return project;
    });
    if(mediaCount){
      try{
        await syncQuickImportImages({client:prisma,ownerId,buildProjectId:project.id,workspace,...(access.supportActor?{supportActor:access.supportActor}:{})});
      }catch(error){
        // Do not delete the project or its durable R2 upload intents: they
        // are needed by normal owner deletion/reconciliation. Never return
        // successful import until the managed source revision was committed.
        // Only mark our unchanged base; never overwrite a concurrent edit.
        await prisma.buildProject.updateMany({where:{id:project.id,status:"draft",codeProject:{ownerId,currentVersion:1}},data:{status:"failed"}}).catch(()=>undefined);
        const message=error instanceof ManagedBinaryCapacityRequired?error.message:"Media synchronization could not be completed.";
        return json({message:message+" An incomplete draft may remain in Projects; delete it through the normal project deletion flow before retrying.",buildProjectId:project.id},error instanceof ManagedBinaryCapacityRequired?422:503);
      }
    }
    return json({ok:true,buildProjectId:project.id,mediaSynchronized:mediaCount},201);
  } catch (error) {
    if (error instanceof BuildAccessError) return json({message:error.message},error.code==="BUILD_AUTH_REQUIRED"?401:403);
    if (error instanceof QuickImportError || error instanceof BuildWorkspaceMutationError) return json({message:error.message},400);
    console.error("[ZoeBuild ZIP import] failed");
    return json({message:"Import could not be saved."},503);
  }
}
