import "server-only";

import {
  getBuildProjectCommand,
  saveBuildProjectSourceCommand,
  type BuildAccessSnapshot,
  type BuildProjectReadPort,
  type BuildProjectSourceWritePort,
  type BuildSourceSavePersistenceResult,
} from "@zoeskoul/build-application";
import type {
  DependencyLockBootstrapExecutionResponseV1,
  DependencyLockBootstrapJobRequestV1,
} from "@zoeskoul/build-executor-contracts";
import {
  BuildBootstrapOutputError,
  BuildPreparationError,
  prepareCompatibleProject,
  applyDependencyLockBootstrapExecution,
  createRegisteredDependencyLockBootstrapJob,
  sealProjectDependencies,
  verifyProjectDependencies,
  canonicalProjectDependencyManifest,
  PROJECT_DEPENDENCY_APPROVAL_PATH,
  prepareSavedTanstackRuntimeCutover, CanonicalRuntimeCutoverError,
} from "@zoeskoul/build-preparation";

import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";

export type BuildDependencyLockExecutor = (input: Readonly<{
  actorKey: string;
  request: DependencyLockBootstrapJobRequestV1;
}>) => Promise<DependencyLockBootstrapExecutionResponseV1>;

export class BuildDependencyLockExecutionError extends Error {
  readonly code = "BUILD_DEPENDENCY_LOCK_EXECUTION_FAILED" as const;

  constructor(
    message = "Trusted dependency-lock bootstrap execution failed.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "BuildDependencyLockExecutionError";
  }
}

export type BuildDependencyLockBootstrapResult = Readonly<{
  bootstrappedFromVersion: number;
  outputPath: "pnpm-lock.yaml";
  source: BuildSourceSavePersistenceResult;
}>;

type OwnedProject = NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>;
type LockPreparationInput = Pick<Parameters<typeof bootstrapOwnedBuildProjectDependencyLock>[0],
  "actorKey"|"execute"|"nodeId"|"now"|"reconcileExisting"|"desiredDependencies"|"approvalSecret">;

/** Shared private preparation boundary. Only the owner-approved saved-source
 * caller below persists. The standalone checkpoint caller returns a draft. */
export async function prepareDependencyLockWorkspace(project:OwnedProject,
  sourceWorkspace:WorkspaceStateV2,input:LockPreparationInput & Readonly<{
    /** Authenticated private checkpoint result, never an HTTP input. Rebuild
     * through the same canonical lock output transform without new Runner IO. */
    retainedLock?:Readonly<{lockfile:string;approval:string}>;
    allowUncommitted?: true;
  }>):Promise<WorkspaceStateV2> {
  if (!project.specification) throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "Project specification is unavailable.");
  const secret = input.approvalSecret ?? process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET ?? "";
  const rootFile = (name: string) => sourceWorkspace.nodes.find(
    (node) => node.kind === "file" && node.parentId === null && node.name === name,
  );
  const packageNode = rootFile("package.json");
  if (!packageNode || packageNode.kind !== "file") {
    throw new BuildPreparationError("BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", "Missing root package.json.");
  }
  const oldLockNode = rootFile("pnpm-lock.yaml");
  if (oldLockNode && !input.reconcileExisting) {
    throw new BuildPreparationError("BUILD_DEPENDENCY_LOCK_INVALID", "Dependency lock already exists; request an owner-approved reconciliation.");
  }

  let packageContent = packageNode.content;
  if (input.desiredDependencies) {
    let pkg: Record<string, unknown>;
    try { pkg = JSON.parse(packageContent) as Record<string, unknown>; } catch {
      throw new BuildPreparationError("BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", "Invalid package.json.");
    }
    pkg.dependencies = input.desiredDependencies.dependencies;
    pkg.devDependencies = input.desiredDependencies.devDependencies;
    packageContent = JSON.stringify(pkg, null, 2) + "\n";
  }
  // Independently enforce pinned, registry-only manifest policy BEFORE minting.
  canonicalProjectDependencyManifest(packageContent);

  const approvalNode = rootFile(PROJECT_DEPENDENCY_APPROVAL_PATH);
  const approvalId = approvalNode?.id ?? `${input.nodeId}-approval`;
  const previousCreatedAt = approvalNode?.createdAt ?? input.now;
  const bootstrapSeal = sealProjectDependencies({
    projectId: project.buildProjectId,
    packageJson: packageContent,
    secret,
  });

  const preparedWorkspace = {
    ...sourceWorkspace,
    // The old lock node is being regenerated with a new id; keep tab and
    // active-path references valid across the single canonical source save.
    openTabs: sourceWorkspace.openTabs.filter((id) => id !== oldLockNode?.id),
    activeFileId: sourceWorkspace.activeFileId === oldLockNode?.id
      ? packageNode.id : sourceWorkspace.activeFileId,
    entryFileId: sourceWorkspace.entryFileId === oldLockNode?.id
      ? packageNode.id : sourceWorkspace.entryFileId,
    nodes: [
      ...sourceWorkspace.nodes.filter((node) =>
        node.id !== packageNode.id &&
        node.id !== approvalNode?.id &&
        !(node.kind === "file" && node.parentId === null && node.name === "pnpm-lock.yaml"),
      ),
      { ...packageNode, content: packageContent, updatedAt: input.now },
      {
        id: approvalId,
        kind: "file" as const,
        parentId: null,
        name: PROJECT_DEPENDENCY_APPROVAL_PATH,
        content: bootstrapSeal,
        createdAt: previousCreatedAt,
        updatedAt: input.now,
      },
    ],
  };

  const job = createRegisteredDependencyLockBootstrapJob({
    buildProjectId: project.buildProjectId,
    specification: project.specification,
    workspace: preparedWorkspace,
    sourceVersion: project.sourceVersion,
  }, input.allowUncommitted === true);

  let execution: DependencyLockBootstrapExecutionResponseV1;
  try {
    if(input.retainedLock){
      verifyProjectDependencies({projectId:project.buildProjectId,packageJson:packageContent,lockfile:input.retainedLock.lockfile,approval:input.retainedLock.approval,secret});
      // This is the existing pure output transformation, not a new Runner
      // receipt or dispatch. Only previously authenticated exact bytes enter it.
      execution={ok:true,result:{protocolVersion:job.protocolVersion,operation:"dependency-lock-bootstrap",buildProjectId:job.buildProjectId,sourceVersion:job.sourceVersion,output:{path:"pnpm-lock.yaml",content:input.retainedLock.lockfile}}};
    }else execution = await input.execute({
      actorKey: input.actorKey,
      request: job,
    });
  } catch (error) {
    throw new BuildDependencyLockExecutionError(
      "Trusted dependency-lock bootstrap execution failed.",
      { cause: error },
    );
  }

  const workspace = applyDependencyLockBootstrapExecution({
    workspace: preparedWorkspace,
    buildProjectId: project.buildProjectId,
    sourceVersion: project.sourceVersion,
    execution,
    nodeId: input.nodeId,
    now: input.now,
  }, input.allowUncommitted === true);

  const lockfile = workspace.nodes.find(
    (node) => node.kind === "file" && node.parentId === null && node.name === "pnpm-lock.yaml",
  );
  if (!lockfile || lockfile.kind !== "file") {
    throw new BuildBootstrapOutputError("Dependency bootstrap did not produce a lockfile.");
  }
  const oldLockTabIndex = oldLockNode
    ? sourceWorkspace.openTabs.indexOf(oldLockNode.id) : -1;
  const updatedTabs = [...workspace.openTabs];
  if (oldLockTabIndex !== -1) {
    updatedTabs.splice(Math.min(oldLockTabIndex, updatedTabs.length), 0, lockfile.id);
  }
  const sealedWorkspace = {
    ...workspace,
    openTabs: updatedTabs,
    activeFileId: sourceWorkspace.activeFileId === oldLockNode?.id
      ? lockfile.id : workspace.activeFileId,
    nodes: workspace.nodes.map((node) => node.id === approvalId && node.kind === "file"
      ? {
        ...node,
        content: sealProjectDependencies({
          projectId: project.buildProjectId,
          packageJson: packageContent,
          lockfile: lockfile.content,
          secret,
        }),
        updatedAt: input.now,
      }
      : node),
  };

  if(input.retainedLock){
    const final=sealedWorkspace.nodes.find(n=>n.id===approvalId&&n.kind==="file");
    if(!final||final.kind!=="file"||final.content!==input.retainedLock.approval)throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Retained dependency approval changed.");
  }
  return sealedWorkspace;
}

export async function bootstrapOwnedBuildProjectDependencyLock(input: Readonly<{
  access: BuildAccessSnapshot;
  buildProjectId: string;
  actorKey: string;
  reader: BuildProjectReadPort;
  writer: BuildProjectSourceWritePort;
  execute: BuildDependencyLockExecutor;
  nodeId: string;
  now: number;
  /** Set only after explicit owner approval. Allows regeneration of an existing lock. */
  reconcileExisting?: boolean;
  expectedSourceVersion?: number;
  /** Exact pinned, reviewed package choices. No arbitrary source files or commands. */
  desiredDependencies?: Readonly<{
    dependencies: Readonly<Record<string, string>>;
    devDependencies: Readonly<Record<string, string>>;
  }>;
  approvalSecret?: string;
  /** Server-selected explicit owner migration, never automatic preview repair. */
  canonicalRuntimeCutover?: Readonly<{
    verify(input: {workspace: WorkspaceStateV2; specification: NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>["specification"]; sourceVersion: number; buildProjectId: string; actorKey: string}): Promise<boolean>;
  }>;
}>): Promise<BuildDependencyLockBootstrapResult | null> {
  const project = await getBuildProjectCommand({
    access: input.access,
    buildProjectId: input.buildProjectId,
    reader: input.reader,
  });

  if (!project) return null;

  if (!project.specification) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Project specification is unavailable.",
    );
  }

  if (input.reconcileExisting || input.desiredDependencies || input.canonicalRuntimeCutover) {
    if (input.expectedSourceVersion !== project.sourceVersion) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        "Dependency approval requires the current saved source version.",
      );
    }
  }

  let sourceWorkspace = project.workspace;
  if (input.canonicalRuntimeCutover) {
    if (!input.reconcileExisting || input.desiredDependencies || project.status === "archived" || project.stackId !== "tanstack-start-v1" || project.specification.stackId !== "tanstack-start-v1") {
      throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "Runtime cutover requires explicit approval of the current TanStack revision.");
    }
    try { sourceWorkspace = prepareSavedTanstackRuntimeCutover(project.workspace, input.now); }
    catch (error) {
      if (error instanceof CanonicalRuntimeCutoverError) throw new BuildPreparationError("BUILD_PREPARATION_INVALID", error.message);
      throw error;
    }
  }
  sourceWorkspace=prepareCompatibleProject(sourceWorkspace,project.sourceVersion,project.specification.stackId).workspace;
  const sealedWorkspace = await prepareDependencyLockWorkspace(project, sourceWorkspace, input);

  if (input.canonicalRuntimeCutover && await input.canonicalRuntimeCutover.verify({workspace:sealedWorkspace,
      specification:project.specification,sourceVersion:project.sourceVersion,buildProjectId:project.buildProjectId,actorKey:input.actorKey}) !== true) {
    throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "The portable application did not pass trusted runtime verification. Your saved revision is unchanged.");
  }

  // This baseVersion is deliberately the version sent to the runner. If the
  // user edits source while package resolution is running, the canonical
  // CodeProject writer raises BuildSourceConflictError and the runner result
  // is discarded instead of being applied over newer source.
  const source = await saveBuildProjectSourceCommand({
    access: input.access,
    buildProjectId: project.buildProjectId,
    baseVersion: project.sourceVersion,
    workspace: sealedWorkspace,
    writer: input.writer,
    clientInstanceId: "zoebuild-lock-bootstrap",
    clientDraftUpdatedAt: null,
  });

  if (!source) return null;

  return {
    bootstrappedFromVersion: project.sourceVersion,
    outputPath: "pnpm-lock.yaml",
    source,
  };
}


export {
  BuildBootstrapOutputError,
  BuildPreparationError,
};
