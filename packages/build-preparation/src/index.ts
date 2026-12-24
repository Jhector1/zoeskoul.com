import { firstInvalidImportedJson } from "@zoeskoul/build-contracts";
import type {
  BuildArtifactDefinition,
  BuildStackDefinition,
  ProjectSpecification,
} from "@zoeskoul/build-contracts";
import {
  BUILD_EXECUTOR_PROTOCOL_VERSION,
  BuildExecutorContractError,
  requiresDetachedWorkerTransport,
  parseTrustedBuildJobRequest,
  splitDetachedTanstackBuildRequest,
  parseDetachedTanstackBuildRequest,
  type DetachedTanstackBinaryDescriptor,
  type BuildExecutorBinaryFile,
  type DependencyLockBootstrapJobRequestV1,
  type DependencyLockBootstrapExecutionResponseV1,
  type ProductionBuildJobRequestV1,
} from "@zoeskoul/build-executor-contracts";
import { requireBuildStack as lookupRegisteredStack } from "@zoeskoul/build-registry";
import {
  requireBuildTemplate as lookupRegisteredTemplate,
  type BuildDependencyLockPolicy,
  type BuildTemplateDefinition,
} from "@zoeskoul/build-template-registry";
import type { WorkspaceStateV2 } from "@zoeskoul/workspace-contracts";
import { REGISTERED_FULLSTACK_MANIFEST } from "./registeredFullStackDependencyProfile";
export { registeredFullStackLock, canonicalRegisteredFullStackManifest, REGISTERED_FULLSTACK_MANIFEST, REGISTERED_FULLSTACK_LOCK } from "./registeredFullStackDependencyProfile";
import {
  PROJECT_DEPENDENCY_APPROVAL_PATH,
  assertNoUntrustedInstallControls,
  canonicalProjectDependencyManifest,
  verifyProjectDependencies,
} from "./projectDependencyApproval";
export { prepareSavedTanstackRuntimeCutover, CanonicalRuntimeCutoverError } from "./canonicalRuntimeCutover";
export {
  sealProjectDependencies,
  canonicalProjectDependencyManifest,
  PROJECT_DEPENDENCY_APPROVAL_PATH,
  inspectProjectOwnedDependencyPreparation,
  ProjectDependencyApprovalError,
  verifyProjectDependencies,
  assertNoUntrustedInstallControls,
} from "./projectDependencyApproval";

/**
 * The registry can reject retired templates before preparation checks run.
 * Normalize that rejection so API and runner callers always receive the
 * stable preparation error contract instead of a generic registry Error.
 * Do not register or emulate removed legacy stacks.
 */
function requireBuildStack(stackId: string): BuildStackDefinition {
  try {
    return lookupRegisteredStack(stackId);
  } catch {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `Unsupported ZoeBuild stack: ${stackId}.`,
    );
  }
}

function requireBuildTemplate(templateId: string): BuildTemplateDefinition {
  try {
    return lookupRegisteredTemplate(templateId);
  } catch {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `Unsupported ZoeBuild template: ${templateId}.`,
    );
  }
}

export const BUILD_PREPARATION_VERSION = 1 as const;

export type BuildDependencyLockState =
  | "not-required"
  | "bootstrap-required"
  | "present";

export type BuildDependencyBootstrapPlan = Readonly<{
  manager: "pnpm";
  lockfilePath: "pnpm-lock.yaml";
  command: readonly ["pnpm", "install", "--lockfile-only", "--ignore-scripts"];
  trustedTemplateManifestRequired: true;
}>;

export type BuildArtifactPreparationPlan = Readonly<{
  version: typeof BUILD_PREPARATION_VERSION;
  stackId: string;
  templateId: string;
  sourceVersion: number;
  runtimeProfileId: string;
  dependencyLock: Readonly<{
    state: BuildDependencyLockState;
    manager: "pnpm" | null;
    path: string | null;
    bootstrap: BuildDependencyBootstrapPlan | null;
    installCommand: readonly string[] | null;
    trustedTemplateManifest: boolean;
  }>;
  buildCommand: readonly string[];
  preview: BuildStackDefinition["preview"];
  artifact: BuildArtifactDefinition;
  deploymentAdapterId: string;
  buildReady: boolean;
}>;

export type PrepareBuildArtifactInput = Readonly<{
  specification: ProjectSpecification;
  workspace: WorkspaceStateV2;
  sourceVersion: number;
  buildProjectId?: string;
}>;

export type BuildPreparationErrorCode =
  | "BUILD_PREPARATION_INVALID"
  | "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED"
  | "BUILD_DEPENDENCY_LOCK_INVALID";

export class BuildPreparationError extends Error {
  constructor(
    readonly code: BuildPreparationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BuildPreparationError";
  }
}

/** Convert detached-media contract failures into actionable, non-sensitive
 * preparation messages. Never forward arbitrary exception text or paths from
 * untrusted workspace data to API responses. */
function detachedMediaPreparationError(error: unknown, audience: "TanStack" | "Worker"): BuildPreparationError {
  const messages: Readonly<Record<string, string>> = {
    "Invalid detached media request.": "The detached media request has an invalid shape.",
    "Invalid detached TanStack source.": "Detached media is supported only for the registered TanStack Start stack and template.",
    "Conflicting detached source path.": "Workspace files contain duplicate, overlapping, or unsafe paths.",
    "Unhydrated detached media source.": "A media file is stored as text instead of verified binary data. Re-import or re-upload that file.",
    "Invalid detached media descriptor.": "A media descriptor contains unsupported fields.",
    "Invalid detached media metadata.": "A media file has an unsupported extension or MIME type, or invalid size/checksum metadata.",
    "Detached source exceeds canonical workspace budget.": "Combined source and media exceed ZoeBuild's 64 MiB decoded workspace limit.",
    "Detached source exceeds metadata transport limit.": "The media manifest exceeds the transport metadata limit.",
    "Invalid detached media data.": "A media file's Base64 payload does not match its declared size or encoding.",
    "Trusted image request exceeds transport limit.": "The media request exceeds the transport limit.",
    "Trusted media exceeds the canonical workspace byte limit.": "Combined source and media exceed ZoeBuild's 64 MiB decoded workspace limit.",
  };
  const detail = error instanceof BuildExecutorContractError
    ? messages[error.message] ?? "The media request failed trusted format, integrity, or resource validation."
    : "The media request could not be validated.";
  const issue=error instanceof BuildExecutorContractError ? error.mediaIssue : undefined;
  return new BuildPreparationError("BUILD_PREPARATION_INVALID", `${audience} source rejected: ${detail}${issue?` Media descriptor ${issue.descriptorIndex}: ${issue.reason}.`:""}`);
}

type WorkspaceNode = WorkspaceStateV2["nodes"][number];

function requirePositiveSourceVersion(value: number, allowUncommitted = false): number {
  if (!Number.isSafeInteger(value) || value < (allowUncommitted ? 0 : 1)) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "ZoeBuild artifact preparation requires a positive source version.",
    );
  }
  return value;
}

function requireSafeArtifactDefinition(
  artifact: BuildArtifactDefinition | undefined,
): BuildArtifactDefinition {
  if (!artifact) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "ZoeBuild stack does not declare a publishable artifact.",
    );
  }

  if (artifact.type === "node-server-bundle") {
    // Portable TanStack Vite builds emit these two distinct outputs. This
    // stage validates metadata only: executable bundle attestation and
    // tenant-scoped deployment must be performed by a future trusted adapter.
    if (artifact.outputPath !== "dist/server" ||
        artifact.assetsPath !== "dist/client" ||
        artifact.entrypoint !== "server.js") {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        "Unsupported TanStack Start worker output contract.",
      );
    }
    return artifact;
  }

  if (artifact.type !== "static-directory") {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Unsupported ZoeBuild artifact type.",
    );
  }

  const path = artifact.outputPath;
  if (
    typeof path !== "string" ||
    !path ||
    path.trim() !== path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "ZoeBuild artifact output path is unsafe.",
    );
  }

  if (
    path !== "." &&
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `ZoeBuild artifact output path is unsafe: ${path}.`,
    );
  }

  return artifact;
}

export type TrustedBuildBinaryReference = Omit<DetachedTanstackBinaryDescriptor,"mimeType"> & Readonly<{nodeId:string;mimeType:string}>;
function workspaceBuildFiles(
  workspace: WorkspaceStateV2,
  references:readonly TrustedBuildBinaryReference[] = [],
): Readonly<{ text: ReadonlyMap<string, string>; binary: readonly BuildExecutorBinaryFile[]; manifest:readonly Omit<TrustedBuildBinaryReference,"nodeId">[] }> {
  const byReference=new Map(references.map(ref=>[ref.nodeId,ref]));
  if(byReference.size!==references.length)throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Duplicate source reference.");
  const manifest:Omit<TrustedBuildBinaryReference,"nodeId">[]=[];
  const byId = new Map<string, WorkspaceNode>();

  for (const node of workspace.nodes) {
    if (byId.has(node.id)) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `Duplicate ZoeBuild workspace node id: ${node.id}.`,
      );
    }
    byId.set(node.id, node);
  }

  const visiting = new Set<string>();
  const complete = new Set<string>();
  const paths = new Map<string, string>();

  const resolvePath = (id: string): string => {
    const cached = paths.get(id);
    if (cached) return cached;

    if (visiting.has(id)) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `ZoeBuild workspace parent cycle detected at ${id}.`,
      );
    }

    const node = byId.get(id);
    if (!node) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `Missing ZoeBuild workspace node: ${id}.`,
      );
    }

    visiting.add(id);

    let path = node.name;
    if (node.parentId) {
      const parent = byId.get(node.parentId);
      if (!parent || parent.kind !== "folder") {
        throw new BuildPreparationError(
          "BUILD_PREPARATION_INVALID",
          `Invalid ZoeBuild workspace parent for ${id}.`,
        );
      }
      path = `${resolvePath(node.parentId)}/${node.name}`;
    }

    visiting.delete(id);
    complete.add(id);
    paths.set(id, path);
    return path;
  };

  for (const id of byId.keys()) {
    if (!complete.has(id)) resolvePath(id);
  }

  const files = new Map<string, string>();
  const binary: BuildExecutorBinaryFile[] = [];
  const allPaths = new Set<string>();
  for (const node of workspace.nodes) {
    if (node.kind !== "file") continue;

    const path = paths.get(node.id);
    if (!path) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `Missing ZoeBuild workspace path for ${node.id}.`,
      );
    }

    const folded = path.toLocaleLowerCase("en-US");
    if (allPaths.has(folded)) {
      throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "Duplicate ZoeBuild workspace file path.");
    }
    allPaths.add(folded);

    const binaryValue = (node as WorkspaceNode & {binary?: unknown}).binary;
    const reference=byReference.get(node.id);
    if(reference){
      if(reference.path!==path||binaryValue!==undefined||(node as WorkspaceNode & {content?:unknown}).content!=="")throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Invalid source reference binding.");
      const {nodeId:_nodeId,...descriptor}=reference;
      manifest.push(descriptor);byReference.delete(node.id);continue;
    }
    if (binaryValue !== undefined) {
      const value = binaryValue as Record<string, unknown>;
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          (node as WorkspaceNode & {content?:unknown}).content !== "" ||
          value.encoding !== "base64" || typeof value.data !== "string" ||
          typeof value.mimeType !== "string" || typeof value.checksum !== "string" ||
          !/^sha256:[a-f0-9]{64}$/.test(value.checksum) ||
          !Number.isSafeInteger(value.sizeBytes)) {
        throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "Invalid verified image source.");
      }
      binary.push({path, encoding:"base64", data:value.data,
        mimeType:value.mimeType as BuildExecutorBinaryFile["mimeType"],
        sizeBytes:Number(value.sizeBytes), checksum:value.checksum});
      const {data:_data,encoding:_encoding,...descriptor}=binary[binary.length-1]!;
      manifest.push(descriptor);
      continue;
    }
    // Never materialize image data as an empty text file. Legacy binary data
    // must be promoted to the verified managed form first.
    if (/\.(?:png|jpe?g|webp|avif|mp4|webm|mp3|m4a|wav|ogg|oga|aac|flac)$/i.test(path)) {
      throw new BuildPreparationError("BUILD_PREPARATION_INVALID", "Unhydrated image in trusted source.");
    }
    const content = (node as WorkspaceNode & { content?: unknown }).content;
    if (typeof content !== "string") {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `ZoeBuild preparation requires text content for ${path}.`,
      );
    }

    files.set(path, content);
  }

  if(byReference.size)throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Missing source reference node.");
  return {text: files, binary, manifest};
}

/** A missing platform health route is a recoverable source omission, not a
 * runtime success receipt. Only add the exact registered template file; never
 * replace an existing route, guess a parent folder or overwrite user source.
 * The caller must establish owner/version authority and the database-free lane. */
export function prepareMissingTanstackHealthRoute(workspace:WorkspaceStateV2,nodeId:string,now:number):WorkspaceStateV2|null {
  const template=requireBuildTemplate("tanstack-start-v1");
  const health=template.files.find(f=>f.path==="src/routes/api.health.ts");
  if(!health||workspace.language!=="web"||!nodeId||workspace.nodes.some(n=>n.id===nodeId)||!Number.isSafeInteger(now)||now<=0)return null;
  const {text,binary}=workspaceBuildFiles(workspace);
  if(!text.has("src/router.tsx")||!text.has("src/routes/__root.tsx")||text.has("src/main.tsx")||text.has("src/App.tsx"))return null;
  // An alternate route or an existing health-related route belongs to the
  // application's route graph; do not introduce an ambiguous second handler.
  if([...text.keys(),...binary.map(f=>f.path)].some(path=>path.toLowerCase().startsWith("src/routes/")&&/[./_-]health(?:[./_-]|$)/i.test(path)))return null;
  if([...text].some(([path,content])=>path.startsWith("src/routes/")&&content.includes("/api/health")))return null;
  const src=workspace.nodes.filter(n=>n.parentId===null&&n.name.toLowerCase()==="src");
  if(src.length!==1||src[0]?.kind!=="folder"||src[0].name!=="src")return null;
  const routes=workspace.nodes.filter(n=>n.parentId===src[0]!.id&&n.name.toLowerCase()==="routes");
  if(routes.length!==1||routes[0]?.kind!=="folder"||routes[0].name!=="routes")return null;
  const parentId=routes[0].id;
  if(workspace.nodes.some(n=>n.parentId===parentId&&n.name.toLowerCase()==="api.health.ts"))return null;
  return {...workspace,nodes:[...workspace.nodes,{id:nodeId,kind:"file",name:"api.health.ts",parentId,content:health.content,createdAt:now,updatedAt:now}]};
}

function workspaceTextFiles(workspace: WorkspaceStateV2): ReadonlyMap<string,string> {
  return workspaceBuildFiles(workspace).text;
}

type DependencyManifest = Readonly<{
  packageManager: string | null;
  dependencies: Readonly<Record<string, string>>;
  devDependencies: Readonly<Record<string, string>>;
}>;

function normalizeStringMap(
  value: unknown,
  label: string,
): Readonly<Record<string, string>> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      `${label} must be an object of pinned package versions.`,
    );
  }

  const result: Record<string, string> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const version = (value as Record<string, unknown>)[key];
    if (typeof version !== "string" || !version.trim()) {
      throw new BuildPreparationError(
        "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
        `${label}.${key} must be a pinned string version.`,
      );
    }
    result[key] = version;
  }
  return result;
}

function dependencyManifest(
  content: string,
  label: string,
): DependencyManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      `${label} is not valid JSON.`,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      `${label} must contain a JSON object.`,
    );
  }

  const record = parsed as Record<string, unknown>;
  const packageManager =
    typeof record.packageManager === "string"
      ? record.packageManager.trim()
      : null;

  return {
    packageManager,
    dependencies: normalizeStringMap(
      record.dependencies,
      `${label} dependencies`,
    ),
    devDependencies: normalizeStringMap(
      record.devDependencies,
      `${label} devDependencies`,
    ),
  };
}

function stableManifest(value: DependencyManifest): string {
  return JSON.stringify(value);
}

function templateDependencyManifest(
  template: BuildTemplateDefinition,
): DependencyManifest {
  const packageFile = template.files.find(
    (file) => file.path === "package.json",
  );
  if (!packageFile) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `ZoeBuild template ${template.id} declares a dependency lock without package.json.`,
    );
  }
  return dependencyManifest(
    packageFile.content,
    `Template ${template.id} package.json`,
  );
}

function assertTrustedDependencyManifest(args: {
  template: BuildTemplateDefinition;
  files: ReadonlyMap<string, string>;
  buildProjectId?: string;
}): void {
  const packageJson = args.files.get("package.json");
  if (packageJson == null) {
    throw new BuildPreparationError("BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED", "Dependency projects require package.json.");
  }

  try {
    assertNoUntrustedInstallControls(args.files);
    canonicalProjectDependencyManifest(packageJson);
    const approval = args.files.get(PROJECT_DEPENDENCY_APPROVAL_PATH);
    if (approval !== undefined) {
      if (!args.buildProjectId) {
        throw new Error("A sealed project dependency approval requires a project identity.");
      }
      verifyProjectDependencies({
        projectId: args.buildProjectId,
        packageJson,
        lockfile: args.files.get("pnpm-lock.yaml"),
        approval,
        secret: process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET,
      });
      return;
    }
  } catch (error) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      error instanceof Error ? error.message : "Project dependency authorization failed.",
    );
  }

  // Transitional bootstrap for fresh registered starter projects only.
  // Existing saved projects with another manifest must explicitly authorize
  // their *own* manifest; never compare them to a moving template forever.
  const expected = templateDependencyManifest(args.template);
  const actual = dependencyManifest(packageJson, "Workspace package.json");
  if (stableManifest(actual) !== stableManifest(expected)) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
      "Project dependencies require owner-approved, versioned resolution.",
    );
  }
}

function requireFrozenInstallCommand(
  stack: BuildStackDefinition,
  policy: BuildDependencyLockPolicy,
): readonly string[] {
  const command = stack.commands.install;
  if (
    policy.manager !== "pnpm" ||
    !command ||
    command.length !== 3 ||
    command[0] !== "pnpm" ||
    command[1] !== "install" ||
    command[2] !== "--frozen-lockfile"
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `ZoeBuild stack ${stack.id} does not define the required frozen-lock install contract.`,
    );
  }

  // Third-party lifecycle scripts are not authorized by a dependency approval.
  return [...command, "--ignore-scripts"];
}

function dependencyPlan(args: {
  stack: BuildStackDefinition;
  template: BuildTemplateDefinition;
  files: ReadonlyMap<string, string>;
  buildProjectId?: string;
}): BuildArtifactPreparationPlan["dependencyLock"] {
  const policy = args.template.dependencyLock;

  if (!policy) {
    if (args.stack.commands.install?.length) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `ZoeBuild stack ${args.stack.id} installs dependencies but its template has no lock policy.`,
      );
    }

    return {
      state: "not-required",
      manager: null,
      path: null,
      bootstrap: null,
      installCommand: null,
      trustedTemplateManifest: true,
    };
  }

  assertTrustedDependencyManifest({
    template: args.template,
    files: args.files,
    buildProjectId: args.buildProjectId,
  });

  const installCommand = requireFrozenInstallCommand(args.stack, policy);
  const lockfile = args.files.get(policy.lockfilePath);

  if (lockfile != null) {
    if (!lockfile.trim()) {
      throw new BuildPreparationError(
        "BUILD_DEPENDENCY_LOCK_INVALID",
        `ZoeBuild dependency lock ${policy.lockfilePath} is empty.`,
      );
    }

    return {
      state: "present",
      manager: policy.manager,
      path: policy.lockfilePath,
      bootstrap: null,
      installCommand,
      trustedTemplateManifest: true,
    };
  }

  return {
    state: "bootstrap-required",
    manager: policy.manager,
    path: policy.lockfilePath,
    bootstrap: {
      manager: "pnpm",
      lockfilePath: "pnpm-lock.yaml",
      command: [
        "pnpm",
        "install",
        "--lockfile-only",
        "--ignore-scripts",
      ],
      trustedTemplateManifestRequired: true,
    },
    installCommand,
    trustedTemplateManifest: true,
  };
}

export function prepareBuildArtifactPlan(
  input: PrepareBuildArtifactInput & Readonly<{
    stack: BuildStackDefinition;
    template: BuildTemplateDefinition;
  }>,
  allowUncommitted = false,
): BuildArtifactPreparationPlan {
  return prepareBuildArtifactPlanFromFiles(input,workspaceTextFiles(input.workspace),allowUncommitted);
}

function prepareBuildArtifactPlanFromFiles(input: Omit<PrepareBuildArtifactInput,"workspace"> & Readonly<{stack:BuildStackDefinition;template:BuildTemplateDefinition}>,files:ReadonlyMap<string,string>,allowUncommitted=false):BuildArtifactPreparationPlan {
  const sourceVersion = requirePositiveSourceVersion(input.sourceVersion, allowUncommitted);

  if (input.specification.stackId !== input.stack.id) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `ZoeBuild specification selects ${input.specification.stackId}, not ${input.stack.id}.`,
    );
  }

  if (
    input.stack.templateId !== input.template.id ||
    !input.template.stackIds.includes(input.stack.id)
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      `ZoeBuild stack/template binding is inconsistent for ${input.stack.id}.`,
    );
  }

  const dependencyLock = dependencyPlan({
    stack: input.stack,
    template: input.template,
    files,
    buildProjectId: input.buildProjectId,
  });
  const artifact = requireSafeArtifactDefinition(input.stack.artifact);

  return {
    version: BUILD_PREPARATION_VERSION,
    stackId: input.stack.id,
    templateId: input.template.id,
    sourceVersion,
    runtimeProfileId: input.stack.runtimeProfileId,
    dependencyLock,
    buildCommand: [...input.stack.commands.build],
    preview: input.stack.preview,
    artifact,
    deploymentAdapterId: input.stack.deploymentAdapterId,
    buildReady: dependencyLock.state !== "bootstrap-required",
  };
}

export function prepareRegisteredBuildArtifactPlan(
  input: PrepareBuildArtifactInput,
  allowUncommitted = false,
): BuildArtifactPreparationPlan {
  const stack = requireBuildStack(input.specification.stackId);
  const template = requireBuildTemplate(stack.templateId);

  return prepareBuildArtifactPlan({
    ...input,
    stack,
    template,
  }, allowUncommitted);
}

export type CreateDependencyLockBootstrapJobInput = Readonly<{
  buildProjectId: string;
  specification: ProjectSpecification;
  workspace: WorkspaceStateV2;
  sourceVersion: number;
}>;

export function createRegisteredDependencyLockBootstrapJob(
  input: CreateDependencyLockBootstrapJobInput,
  allowUncommitted = false,
): DependencyLockBootstrapJobRequestV1 {
  const buildProjectId = typeof input.buildProjectId === "string" ? input.buildProjectId.trim() : "";
  if (!buildProjectId) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "ZoeBuild dependency bootstrap requires a BuildProject id.",
    );
  }

  const plan = prepareRegisteredBuildArtifactPlan({
    specification: input.specification,
    workspace: input.workspace,
    sourceVersion: input.sourceVersion,
    buildProjectId,
  }, allowUncommitted);

  if (
    plan.dependencyLock.state !== "bootstrap-required" ||
    plan.dependencyLock.manager !== "pnpm" ||
    plan.dependencyLock.path !== "pnpm-lock.yaml"
  ) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "This source version does not require trusted dependency-lock bootstrap.",
    );
  }

  const files = [...workspaceTextFiles(input.workspace)]
    .map(([path, content]) => ({ path, content }))
    .sort((a, b) => a.path.localeCompare(b.path));

  return {
    protocolVersion: BUILD_EXECUTOR_PROTOCOL_VERSION,
    operation: "dependency-lock-bootstrap",
    buildProjectId,
    sourceVersion: plan.sourceVersion,
    stackId: plan.stackId,
    templateId: plan.templateId,
    files,
  };
}

export type CreateProductionBuildJobInput = Readonly<{
  buildProjectId: string;
  specification: ProjectSpecification;
  workspace: WorkspaceStateV2;
  sourceVersion: number;
}>;

function prepareRegisteredProductionBuildSource(
  input: CreateProductionBuildJobInput,
  allowUncommitted = false,
): ProductionBuildJobRequestV1 {
  const {text,binary}=workspaceBuildFiles(input.workspace);
  return {...prepareRegisteredProductionTextSource(input,text,allowUncommitted),...(binary.length?{binaryFiles:binary}:{})};
}

/** Shared production/preview approval gate, independent of media storage. */
function prepareRegisteredProductionTextSource(input:Omit<CreateProductionBuildJobInput,"workspace">,sourceFiles:ReadonlyMap<string,string>,allowUncommitted=false):Omit<ProductionBuildJobRequestV1,"binaryFiles"> {
  const buildProjectId =
    typeof input.buildProjectId === "string"
      ? input.buildProjectId.trim()
      : "";

  if (!buildProjectId) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "ZoeBuild production build requires a BuildProject id.",
    );
  }

  const stack=requireBuildStack(input.specification.stackId);
  const template=requireBuildTemplate(stack.templateId);
  const plan=prepareBuildArtifactPlanFromFiles({...input,stack,template,buildProjectId},sourceFiles,allowUncommitted);
  if(plan.dependencyLock.state==="bootstrap-required")throw new BuildPreparationError("BUILD_DEPENDENCY_LOCK_INVALID","TanStack preview requires one-time trusted dependency preparation.");

  if (
    !plan.buildReady ||
    plan.stackId !==
      "tanstack-start-v1" ||
    plan.templateId !==
      "tanstack-start-v1" ||
    plan.dependencyLock.state !==
      "present" ||
    plan.dependencyLock.manager !==
      "pnpm" ||
    plan.dependencyLock.path !==
      "pnpm-lock.yaml" ||
    !plan.dependencyLock
      .installCommand ||
    plan.dependencyLock
      .installCommand.length !==
      4 ||
    plan.dependencyLock
      .installCommand[0] !==
      "pnpm" ||
    plan.dependencyLock
      .installCommand[1] !==
      "install" ||
    plan.dependencyLock
      .installCommand[2] !==
      "--frozen-lockfile" ||
    plan.dependencyLock
      .installCommand[3] !==
      "--ignore-scripts" ||
    plan.buildCommand.length !==
      2 ||
    plan.buildCommand[0] !==
      "pnpm" ||
    plan.buildCommand[1] !==
      "build" ||
    plan.artifact.type !==
      "node-server-bundle" ||
    plan.artifact.outputPath !==
      "dist/server" ||
    plan.artifact.assetsPath !==
      "dist/client" ||
    plan.artifact.entrypoint !==
      "server.js" ||
    plan.deploymentAdapterId !==
      "zoebuild-node-server-v1"
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "This source version is not registered for trusted TanStack Start execution.",
    );
  }

  const invalidJson=firstInvalidImportedJson(sourceFiles);
  if(invalidJson)throw new BuildPreparationError("BUILD_PREPARATION_INVALID", `Invalid JSON module: ${invalidJson}. Correct or recover this file before starting the preview or verifying the build.`);
  if (!sourceFiles.has(PROJECT_DEPENDENCY_APPROVAL_PATH)) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "TanStack preview requires a signed project dependency lock. Run trusted dependency preparation first.",
    );
  }
  // A project/template match cannot replace the server-issued HMAC. The
  // approval must bind the saved project identity and the exact lock bytes.
  try {
    verifyProjectDependencies({
      projectId: buildProjectId,
      packageJson: sourceFiles.get("package.json") ?? "",
      lockfile: sourceFiles.get("pnpm-lock.yaml"),
      approval: sourceFiles.get(PROJECT_DEPENDENCY_APPROVAL_PATH) ?? "",
      secret: process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET,
    });
  } catch {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "TanStack project dependencies are not approved for this exact saved source.",
    );
  }

  const files = [
    ...sourceFiles,
  ]
    .map(
      ([path, content]) => ({
        path,
        content,
      }),
    )
    .sort(
      (a, b) =>
        a.path.localeCompare(
          b.path,
        ),
    );

  return {
    protocolVersion: BUILD_EXECUTOR_PROTOCOL_VERSION,
    operation: "production-build", buildProjectId,
    sourceVersion: plan.sourceVersion, stackId: plan.stackId,
    templateId: plan.templateId, files,
  };
}

/** Hosted publication may use the existing detached Worker transport. The
 * legacy inline caller remains strict; committed versions are always required. */
export function createRegisteredProductionBuildJob(
  input: CreateProductionBuildJobInput,
  options?: Readonly<{detachedTransport:true}>,
): ProductionBuildJobRequestV1 {
  const source = prepareRegisteredProductionBuildSource(input);
  return prepareTrustedProductionJob(source, false, options?.detachedTransport===true);
}

function prepareTrustedProductionJob(source:ProductionBuildJobRequestV1,allowUncommitted:boolean,allowDetached:boolean):ProductionBuildJobRequestV1 {
  try {
    if (allowDetached && requiresDetachedWorkerTransport(source, allowUncommitted)) {
      const {request,binaryFiles}=splitDetachedTanstackBuildRequest(source,allowUncommitted);
      const {transport:_transport,binaryManifest:_manifest,...text}=request;
      return {...text,binaryFiles};
    }
    const parsed=parseTrustedBuildJobRequest(source,allowUncommitted);
    if(parsed.operation!=="production-build")throw Error("Invalid operation");
    return parsed;
  }catch(error){
    if(allowDetached)throw detachedMediaPreparationError(error,"Worker");
    throw new BuildPreparationError("BUILD_PREPARATION_INVALID","Trusted TanStack source contains unsupported or oversized image bytes.");
  }
}

/** Server-side candidate preparation only. The identical dependency approval
 * and registered template checks run before any detached request is emitted.
 * No live callers should select this until detached service authorization and
 * transport are installed on both ends. */
export function createRegisteredDetachedProductionBuildJob(input: CreateProductionBuildJobInput) {
  const source = prepareRegisteredProductionBuildSource(input);
  try { return splitDetachedTanstackBuildRequest(source); }
  catch (error) { throw detachedMediaPreparationError(error, "TanStack"); }
}

/** Trusted snapshot projection only; callers must authenticate and validate
 * the exact stored manifest and workspace before calling. This emits metadata,
 * not proof of object availability. Runner still independently verifies bytes. */
export function createRegisteredDetachedProductionBuildManifest(input:CreateProductionBuildJobInput,references:readonly TrustedBuildBinaryReference[]) {
  const {text,binary,manifest}=workspaceBuildFiles(input.workspace,references);
  const source=prepareRegisteredProductionTextSource(input,text);
  try {
    const inline=splitDetachedTanstackBuildRequest({...source,binaryFiles:binary});
    const request=parseDetachedTanstackBuildRequest({...inline.request,binaryManifest:manifest});
    return {request,binaryFiles:inline.binaryFiles};
  }catch(error){throw detachedMediaPreparationError(error,"TanStack");}
}

/** Server-owned Worker candidate preparation, using the same registered stack
 * and signed project dependency checks as the legacy build preparation. */
export function createRegisteredWorkerVerificationJob(input: CreateProductionBuildJobInput): ProductionBuildJobRequestV1 {
  return prepareTrustedProductionJob(prepareRegisteredProductionBuildSource(input,true),true,true);
}

export type ProductionBuildFile = Readonly<{
  path: string;
  content: string;
}>;

/**
 * Runner-side defense-in-depth policy.
 *
 * The runner receives source files but does not trust the caller to choose
 * dependency behavior, commands, output directories, or stack bindings.
 */
export function assertRegisteredProductionBuildFiles(
  input: Readonly<{
    stackId: string;
    templateId: string;
    buildProjectId?: string;
    files:
      readonly ProductionBuildFile[];
  }>,
): void {
  const stack =
    requireBuildStack(
      input.stackId,
    );

  const template =
    requireBuildTemplate(
      input.templateId,
    );

  if (
    stack.id !==
      "react-vite-v1" ||
    template.id !==
      "react-vite-v1" ||
    stack.templateId !==
      template.id ||
    !template.stackIds.includes(
      stack.id,
    )
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Trusted production build is not registered for this stack/template.",
    );
  }

  if (
    stack.commands.install
      ?.length !== 3 ||
    stack.commands.install[0] !==
      "pnpm" ||
    stack.commands.install[1] !==
      "install" ||
    stack.commands.install[2] !==
      "--frozen-lockfile" ||
    stack.commands.build.length !==
      2 ||
    stack.commands.build[0] !==
      "pnpm" ||
    stack.commands.build[1] !==
      "build" ||
    stack.artifact?.type !==
      "static-directory" ||
    stack.artifact.outputPath !==
      "dist"
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Registered React production build contract is invalid.",
    );
  }

  const files =
    new Map<
      string,
      string
    >();

  for (
    const file of
    input.files
  ) {
    if (
      files.has(
        file.path,
      )
    ) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `Duplicate production-build file path: ${file.path}.`,
      );
    }

    files.set(
      file.path,
      file.content,
    );
  }

  const lockfile =
    files.get(
      "pnpm-lock.yaml",
    );

  if (
    !lockfile ||
    !lockfile.trim()
  ) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "Trusted production build requires a non-empty pnpm-lock.yaml.",
    );
  }

  assertTrustedDependencyManifest({
    template,
    files,
    buildProjectId: input.buildProjectId,
  });
}

export type DependencyBootstrapFile = Readonly<{
  path: string;
  content: string;
}>;

/**
 * Defense-in-depth dependency gate for runner-side bootstrap execution.
 *
 * This deliberately reuses the same registered stack/template dependency
 * policy as preparation planning so an internal caller cannot bypass the web
 * preparation gate with a hand-crafted package.json.
 * Returns the public resolver input only after the original request passes.
 */
export function assertRegisteredDependencyBootstrapFiles(input: Readonly<{
  stackId: string;
  templateId: string;
  buildProjectId?: string;
  files: readonly DependencyBootstrapFile[];
}>): readonly DependencyBootstrapFile[] | null {
  const stack = requireBuildStack(input.stackId);
  const template = requireBuildTemplate(input.templateId);

  if (
    stack.id !== "tanstack-start-v1" ||
    template.id !== "tanstack-start-v1" ||
    stack.templateId !== template.id ||
    !template.stackIds.includes(stack.id)
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Trusted dependency-lock bootstrap is not registered for this stack/template.",
    );
  }

  const files = new Map<string, string>();
  for (const file of input.files) {
    if (files.has(file.path)) {
      throw new BuildPreparationError(
        "BUILD_PREPARATION_INVALID",
        `Duplicate dependency-bootstrap file path: ${file.path}.`,
      );
    }
    files.set(file.path, file.content);
  }

  if (files.has("pnpm-lock.yaml")) {
    throw new BuildPreparationError(
      "BUILD_DEPENDENCY_LOCK_INVALID",
      "Trusted bootstrap requires pnpm-lock.yaml to be absent.",
    );
  }

  assertTrustedDependencyManifest({
    template,
    files,
    buildProjectId: input.buildProjectId,
  });

  // The browser flow includes a project-bound bootstrap seal. It was verified
  // above and is never resolver input for the public registered starter.
  return registeredStarterBootstrapFiles({
    stackId: input.stackId,
    templateId: input.templateId,
    files: input.files.filter(file => file.path !== PROJECT_DEPENDENCY_APPROVAL_PATH),
  });
}

/** Public registered starter lock reuse only. The bootstrap executor must
 * first authorize the original request; this helper does not grant approval.
 * Personalized source/public files are NEVER passed to a shared resolver.
 * Unknown or changed root configuration and install controls stay private.
 */
export function registeredStarterBootstrapFiles(input: Readonly<{
  stackId: string;
  templateId: string;
  files: readonly DependencyBootstrapFile[];
}>): readonly DependencyBootstrapFile[] | null {
  if (input.stackId !== "tanstack-start-v1" || input.templateId !== "tanstack-start-v1") return null;
  const template = requireBuildTemplate(input.templateId);
  const roots = new Map(template.files.filter(file => !file.path.includes("/"))
    .map(file => [file.path, file.content]));
  const fullStack = input.files.some(file => file.path === "package.json" && file.content === REGISTERED_FULLSTACK_MANIFEST);
  if (fullStack) roots.set("package.json", REGISTERED_FULLSTACK_MANIFEST);
  const seen = new Set<string>();
  for (const file of input.files) {
    const pathname = file.path;
    const parts = pathname.split("/");
    if (seen.has(pathname.toLowerCase()) || /[\\\u0000-\u001f\u007f]/.test(pathname) ||
        parts.some(part => !part || part.startsWith("."))) return null;
    seen.add(pathname.toLowerCase());
    if (roots.has(pathname)) {
      // The full-stack profile admits authored compiler configuration, but
      // these bytes are never sent to the resolver or shared install workspace.
      if (roots.get(pathname) !== file.content && !(fullStack && (pathname === "vite.config.ts" || pathname === "tsconfig.json"))) return null;
      continue;
    }
    if (fullStack && pathname === "prisma.config.ts") continue;
    if (parts.length < 2 || (parts[0] !== "src" && parts[0] !== "public" && !(fullStack && parts[0] === "prisma")) ||
        parts.some(part => /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|node_modules)$/i.test(part))) return null;
  }
  const manifest = roots.get("package.json");
  if (manifest === undefined || !input.files.some(file => file.path === "package.json" && file.content === manifest)) return null;
  // Only registry-owned manifest bytes enter the shared resolver workspace.
  return [{ path: "package.json", content: manifest }];
}

export class BuildBootstrapOutputError extends Error {
  readonly code = "BUILD_BOOTSTRAP_OUTPUT_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "BuildBootstrapOutputError";
  }
}

export function applyDependencyLockBootstrapExecution(input: Readonly<{
  workspace: WorkspaceStateV2;
  buildProjectId: string;
  sourceVersion: number;
  execution: DependencyLockBootstrapExecutionResponseV1;
  nodeId: string;
  now: number;
}>, allowUncommitted = false): WorkspaceStateV2 {
  const buildProjectId =
    typeof input.buildProjectId === "string"
      ? input.buildProjectId.trim()
      : "";
  const nodeId =
    typeof input.nodeId === "string" ? input.nodeId.trim() : "";

  if (!buildProjectId) {
    throw new BuildBootstrapOutputError(
      "Dependency-lock bootstrap requires a BuildProject id.",
    );
  }

  if (!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion < (allowUncommitted ? 0 : 1)) {
    throw new BuildBootstrapOutputError(
      "Dependency-lock bootstrap requires a positive source version.",
    );
  }

  if (!nodeId || input.workspace.nodes.some((node) => node.id === nodeId)) {
    throw new BuildBootstrapOutputError(
      "Dependency-lock bootstrap requires a new unique workspace node id.",
    );
  }

  if (!Number.isSafeInteger(input.now) || input.now < 0) {
    throw new BuildBootstrapOutputError(
      "Dependency-lock bootstrap requires a non-negative integer timestamp.",
    );
  }

  const result = input.execution.result;
  if (
    input.execution.ok !== true ||
    result.protocolVersion !== BUILD_EXECUTOR_PROTOCOL_VERSION ||
    result.operation !== "dependency-lock-bootstrap" ||
    result.buildProjectId !== buildProjectId ||
    result.sourceVersion !== input.sourceVersion
  ) {
    throw new BuildBootstrapOutputError(
      "Runner dependency-lock bootstrap result does not match the requested source version.",
    );
  }

  if (result.output.path !== "pnpm-lock.yaml") {
    throw new BuildBootstrapOutputError(
      "Runner dependency-lock bootstrap returned an unsupported output path.",
    );
  }

  const content = result.output.content;
  if (
    typeof content !== "string" ||
    !content.trim() ||
    new TextEncoder().encode(content).byteLength > 2 * 1024 * 1024
  ) {
    throw new BuildBootstrapOutputError(
      "Runner dependency-lock bootstrap returned an invalid lockfile.",
    );
  }

  const files = workspaceTextFiles(input.workspace);
  for (const path of files.keys()) {
    if (path.toLocaleLowerCase() === "pnpm-lock.yaml") {
      throw new BuildBootstrapOutputError(
        "Dependency-lock bootstrap cannot overwrite an existing pnpm-lock.yaml.",
      );
    }
  }

  return {
    ...input.workspace,
    nodes: [
      ...input.workspace.nodes,
      {
        id: nodeId,
        kind: "file",
        name: "pnpm-lock.yaml",
        parentId: null,
        content,
        createdAt: input.now,
        updatedAt: input.now,
      },
    ],
  };
}


export type RegisteredReactPreviewServerPlan =
  Readonly<{
    stackId: "react-vite-v1";
    templateId: "react-vite-v1";
    installCommand:
      readonly [
        "pnpm",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ];
    devCommand:
      readonly string[];
    port: 5173;
  }>;

/**
 * Deterministic React/Vite development-preview contract.
 * Commands and port are registry-owned; callers provide identity only.
 */
export function resolveRegisteredReactPreviewServerPlan(
  input: Readonly<{
    stackId: string;
    templateId: string;
  }>,
): RegisteredReactPreviewServerPlan {
  const stack =
    requireBuildStack(
      input.stackId,
    );

  const template =
    requireBuildTemplate(
      stack.templateId,
    );

  if (
    stack.id !==
      "react-vite-v1" ||
    input.templateId !==
      "react-vite-v1" ||
    stack.templateId !==
      "react-vite-v1" ||
    !template.stackIds.includes(
      "react-vite-v1",
    ) ||
    stack.preview.type !==
      "server" ||
    stack.preview.port !==
      5173
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Trusted live preview is only registered for react-vite-v1.",
    );
  }

  const install =
    stack.commands.install;

  const dev =
    stack.commands.dev;

  if (
    !install ||
    install.length !== 3 ||
    install[0] !== "pnpm" ||
    install[1] !== "install" ||
    install[2] !==
      "--frozen-lockfile" ||
    !dev ||
    dev.length !== 4 ||
    dev[0] !== "pnpm" ||
    dev[1] !== "dev" ||
    dev[2] !== "--host" ||
    dev[3] !== "0.0.0.0"
  ) {
    throw new BuildPreparationError(
      "BUILD_PREPARATION_INVALID",
      "Registered React preview commands are not trusted.",
    );
  }

  return {
    stackId:
      "react-vite-v1",

    templateId:
      "react-vite-v1",

    installCommand: [
      "pnpm",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
    ],

    devCommand: [
      ...dev,
    ],

    port:
      5173,
  };
}
