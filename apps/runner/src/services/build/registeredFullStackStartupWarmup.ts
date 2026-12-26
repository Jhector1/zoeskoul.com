import { env } from "../../lib/env.js";
import { docker } from "../docker/dockerClient.js";
import { resolveSandboxProfile } from "../execution/sandboxProfile.js";
import { createWorkspace } from "../workspace/createWorkspace.js";
import { ensureWorkspaceWritableForShellUser } from "../workspace/workspacePermissions.js";
import { createTanstackRecoveryJournal, removeTanstackWorkspaceStrict } from "./tanstackPreviewDurableRecovery.js";
import { registeredFullStackStartupLayer } from "./registeredStarterDependencyLayer.js";
import { prepareTanstackPreviewDependencies } from "./tanstackPreviewDockerDriver.js";
import { previewDependencyLayerStore } from "./previewDependencyLayerStore.js";
import { executeBuildStep } from "./executeProductionBuild.js";
import { trustedPrismaNativeToolCommand } from "./trustedBuildOperations.js";
import { TANSTACK_PREVIEW_INSTALL_COMMAND } from "./tanstackPreviewRuntimePolicy.js";

/** Single Runner startup only: after orphan reconciliation, before listening.
 * No project, actor, approval document, database grant or untrusted input.
 * Cold installation and complete attestation are deployment work, not a
 * customer's first preview. All existing layer and quota checks still apply. */
export async function warmRegisteredFullStackAtStartup(): Promise<"not-applicable"|"hit"|"published"> {
  if (process.env.RUNNER_EXECUTION_POOL !== "zoebuild") return "not-applicable";
  const image = resolveSandboxProfile("build-preview-install").image;
  if (image !== resolveSandboxProfile("build").image) throw Error("REGISTERED_WARMUP_IMAGE_MISMATCH");
  const runtimeImageId = (await docker.getImage(image).inspect()).Id;
  const profile = registeredFullStackStartupLayer(runtimeImageId);
  if (!profile) throw Error("REGISTERED_WARMUP_PROFILE_UNAVAILABLE");
  let lookup = await previewDependencyLayerStore.lookup(profile.key);
  for(let attempt=1;lookup.outcome==="unavailable";attempt++){
    console.warn("REGISTERED_WARMUP_STORAGE_UNAVAILABLE",{attempt,reason:lookup.reason,
      action:"Check workspace mount, permissions, disk and inode headroom"});
    if(attempt>=3)throw Error("REGISTERED_WARMUP_LAYER_UNAVAILABLE: "+lookup.reason);
    await new Promise(resolve=>setTimeout(resolve,attempt*250));
    lookup = await previewDependencyLayerStore.lookup(profile.key);
  }
  if (lookup.lease) { lookup.lease.release(); return "hit"; }
  if (lookup.outcome !== "miss" && lookup.outcome !== "corrupt" && lookup.reason !== "expired")
    throw Error("REGISTERED_WARMUP_INVALID_LOOKUP");
  // publishExclusive detaches and attests the replacement before reclaiming
  // an invalid target. A crash on either side of rename is a miss or a hit.
  console.info("REGISTERED_WARMUP_REBUILD",{reason:lookup.reason??lookup.outcome,key:profile.key});
  const journal = createTanstackRecoveryJournal(env.workspaceRoot);
  await journal.write();
  try {
    const workspaceDir = await createWorkspace([...profile.files], {
      sourcePolicy:"zoebuild-build",
      onWorkspaceAllocated: async allocated => journal.write({workspaceDir:allocated}),
    });
    const prepared = await prepareTanstackPreviewDependencies({
      store:previewDependencyLayerStore, key:profile.key, workspaceDir,
      lookup:async()=>lookup, pinPublishedForRuntime:true,
      install:async()=>{
        await ensureWorkspaceWritableForShellUser(workspaceDir);
        const options = {workspaceDir,step:"install" as const,resourceContext:"tanstack-preview-install" as const,
          strictCleanup:true,tanstackRunId:journal.runId,immutableImageId:runtimeImageId,
          onContainerCreated:async (id:string)=>journal.write({containerId:id}),
          onContainerRemoved:async()=>journal.write({containerId:null})};
        await executeBuildStep({...options,command:TANSTACK_PREVIEW_INSTALL_COMMAND});
        const nativeTool = trustedPrismaNativeToolCommand({files:profile.files},"prepare");
        if (!nativeTool) throw Error("REGISTERED_WARMUP_NATIVE_TOOL_MISSING");
        await executeBuildStep({...options,command:nativeTool});
      },
    });
    if (!prepared.lease) throw Error("REGISTERED_WARMUP_PUBLICATION_UNAVAILABLE");
    prepared.lease.release();
    return "published";
  } finally {
    // Do not reclaim a workspace or erase a journal if strict container
    // teardown was unconfirmed. The existing startup reaper owns recovery.
    if (journal.current.containerId) throw Error("REGISTERED_WARMUP_CLEANUP_UNCONFIRMED");
    if (journal.current.workspaceDir) {
      await removeTanstackWorkspaceStrict(env.workspaceRoot,journal.current.workspaceDir);
      await journal.write({workspaceDir:null});
    }
    await journal.clear();
  }
}
