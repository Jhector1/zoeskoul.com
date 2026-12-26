import { isBuildActorAdmin } from "@/lib/build/buildActorAdmin";
import {supportCookie} from "@/lib/auth/supportSession";
import {initialHomepageAttemptScope,readOwnedInitialBuildGeneration} from "@/lib/build/initialBuildGenerationAuthority";
import {isZoeOperationUuid} from "@/lib/build/aiBillingOperationIdentity";
import { buildZoeBuildWebAuthenticateUrl } from "@/lib/webAuthHandoff";
import {
  notFound,
  redirect,
} from "next/navigation";

import {
  getBuildProjectCommand,
} from "@zoeskoul/build-application";

import {
  loadCurrentBuildAccessSnapshot,
} from "@/lib/build/currentBuildAccess";
import {
  createPrismaBuildProjectReader,
} from "@/lib/build/readBuildProjects";
import {
  readLatestOwnedPublishedDeployment,
} from "@/lib/build/publishedDeploymentStatus";
import {
  prisma,
} from "@zoeskoul/platform-server/prisma";

import ProjectBuilderShell from "./ProjectBuilderShell";
import {generationEmailEnabled} from "@/lib/build/zoeGenerationEmailConfig";
import {projectThumbnailEnabled} from "@/lib/build/projectThumbnail";
import {loadOrActivateV1FreeAccount} from "@/lib/billing/v1FreeChatPresentation";
import { productionHostedUiAllowed } from "@/lib/build/hostedProductionPolicy";
import { hasReactCommerceCapability,canConnectShopify } from "@/lib/build/reactCommerceCapability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ZoeBuildWorkspacePage({
  params, searchParams,
}: {
  params: Promise<{
    locale: string;
    buildProjectId: string;
  }>;
  searchParams: Promise<{initialGeneration?:string|string[]}>;
}) {
  const {
    locale,
    buildProjectId,
  } = await params;
  const requested=(await searchParams).initialGeneration;
  const requestedOperation=isZoeOperationUuid(requested)&&requested===requested.toLowerCase()?requested:null;

  const access =
    await loadCurrentBuildAccessSnapshot();

  if (!access.userId) {
    if((await supportCookie())!==undefined)return <main style={{padding:24}}>Support session expired or unavailable. Exit to Admin to start a new session.</main>;
    const callbackUrl =
      `/${locale}/projects/${encodeURIComponent(buildProjectId)}${requestedOperation?`?initialGeneration=${encodeURIComponent(requestedOperation)}`:""}`;

    redirect(
      buildZoeBuildWebAuthenticateUrl({
          callbackUrl,
          locale,
        }),
    );
  }

  const referenceMetadata=process.env.ZOEBUILD_EDITOR_REFERENCE_MODE==="1"?await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{metadataOnly:true,allowUncommitted:true})}):null;
  const editor=referenceMetadata&&referenceMetadata.sourceVersion>0&&referenceMetadata.language==="web"&&referenceMetadata.stackId==="tanstack-start-v1"?await (await import("@/lib/build/prismaManagedBinaryRead")).readOwnedEditorReferenceWorkspace({client:prisma,ownerId:access.userId,buildProjectId,sourceVersion:referenceMetadata.sourceVersion}):null;
  const project = editor&&referenceMetadata?{...referenceMetadata,workspace:editor.workspace}:
    await getBuildProjectCommand({
      access,
      buildProjectId,
      reader:
        createPrismaBuildProjectReader(prisma,{allowUncommitted:true}),
    });

  if (!project) notFound();

  // Direct editor entry must not require a visit to Projects or Billing to
  // receive the normal monthly Free allowance. Keep manual editing available
  // if the funding service is temporarily unavailable.
  if (access.entitlements.length===0) {
    try { await loadOrActivateV1FreeAccount(access.userId); }
    catch { console.warn("[ZoeBuild workspace] Free allowance unavailable"); }
  }

  // Both are independently owner-scoped reads, after project authorization
  // and Free allowance initialization. Avoid serializing their database I/O.
  const [initialReceipt,initialDeployment]=await Promise.all([
    (requestedOperation||(project.sourceVersion===0&&project.status==="draft"))&&project.stackId==="tanstack-start-v1"
      ? readOwnedInitialBuildGeneration(prisma,{ownerId:access.userId,buildProjectId:project.buildProjectId,codeProjectId:project.codeProjectId},prisma) : null,
    readLatestOwnedPublishedDeployment(prisma,{ownerId:access.userId,buildProjectId:project.buildProjectId}),
  ]);
  const initialGeneration=initialReceipt?.queued??initialReceipt?.retry??null;
  // Admin-only historical draft presentation; this does not change task ownership or permissions.
  const showOlderDrafts=await isBuildActorAdmin(prisma,access).catch(()=>false);

  return (
    <ProjectBuilderShell
      key={project.buildProjectId}
      locale={locale}
      project={{
        buildProjectId:
          project.buildProjectId,
        codeProjectId:
          project.codeProjectId,
        title: project.title,
        description:
          project.description,
        status: project.status,
        stackId: project.stackId,
        sourceVersion:
          project.sourceVersion,
        language: project.language,
        workspace: project.workspace,
        ...(editor?{editorReferences:editor.references}:{}),
      }}
      showOlderDrafts={showOlderDrafts}
      thumbnailsEnabled={projectThumbnailEnabled() && project.stackId==="tanstack-start-v1"}
      commerceEnabled={hasReactCommerceCapability(project)}
      shopifyConnectable={canConnectShopify(project)}
      privateHydrationAllowed={project.sourceVersion>0 && productionHostedUiAllowed(project.buildProjectId,access.userId,project.stackId,process.env)}
      generationEmailEnabled={generationEmailEnabled()&&!access.supportActor}
      initialDeployment={initialDeployment}
      initialGeneration={initialGeneration}
      initialApplicationRequested={initialReceipt?.applicationRequested===true}
      initialHomepageAttemptScope={initialHomepageAttemptScope(access.userId)}
      initialReceiptOperation={initialReceipt?.operationId??null}
    />
  );
}
