import type { BinaryFileContent, FSNode, WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { normalizeBinaryFileContent } from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import {
    resolveWorkspaceFileCapability,
    workspaceBase64DecodedByteLength,
} from "@zoeskoul/code-contracts";
import type { IdeWorkspaceAccess } from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.types";
import type { WorkspaceLanguage } from "@zoeskoul/learner-workspace/contracts/practiceTypes";

export type IdeFileActionsConfig = {
    enabled?: boolean;
    createFile?: boolean;
    createFolder?: boolean;
    rename?: boolean;
    delete?: boolean;
    dragDrop?: boolean;
};

export type ResolvedIdeFileActions = {
    enabled: boolean;
    createFile: boolean;
    createFolder: boolean;
    rename: boolean;
    delete: boolean;
    dragDrop: boolean;
};

export type IdeWorkspacePolicy = {
    canCreateFiles: boolean;
    canCreateFolders: boolean;
    canRenameNodes: boolean;
    canDeleteNodes: boolean;
    canMoveNodes: boolean;
    canUploadFiles: boolean;
    canUploadBinaryFiles: boolean;
    maxImportFiles: number;
    maxUploadFileBytes: number;
    maxWorkspaceBytes: number;
    maxNodes: number;
    maxFiles: number;
    maxDepth: number;
    maxFileContentBytes: number;
    maxStdinBytes: number;
};


export type IdeWorkspaceTierConfig = Pick<IdeWorkspacePolicy,
    | "canCreateFiles" | "canCreateFolders" | "canRenameNodes" | "canDeleteNodes"
    | "canMoveNodes" | "canUploadFiles" | "canUploadBinaryFiles"
    | "maxImportFiles" | "maxUploadFileBytes" | "maxWorkspaceBytes"
    | "maxNodes" | "maxFiles" | "maxDepth" | "maxFileContentBytes" | "maxStdinBytes">;

export type IdeProductWorkspaceConfig = Readonly<{
    guest: Readonly<{ default: IdeWorkspaceTierConfig; webSql?: IdeWorkspaceTierConfig }>;
    singleFile: IdeWorkspaceTierConfig;
    multiFile: IdeWorkspaceTierConfig;
}>;

export type ImportedWorkspaceFile = {
    path: string;
    content: string;
    binary?: BinaryFileContent;
};

export const DEFAULT_WORKSPACE_FILE_CONTENT_BYTES = 1 * 1024 * 1024;
export const DEFAULT_WORKSPACE_STDIN_BYTES = 64 * 1024;
export const DEFAULT_IDE_FILE_ACTIONS: ResolvedIdeFileActions = {
    enabled: true,
    createFile: true,
    createFolder: true,
    rename: true,
    delete: true,
    dragDrop: true,
};

export function resolveIdeFileActions(
    config?: IdeFileActionsConfig | null,
): ResolvedIdeFileActions {
    const merged: ResolvedIdeFileActions = {
        ...DEFAULT_IDE_FILE_ACTIONS,
        ...(config ?? {}),
    };

    if (!merged.enabled) {
        return {
            enabled: false,
            createFile: false,
            createFolder: false,
            rename: false,
            delete: false,
            dragDrop: false,
        };
    }

    return merged;
}

export function bytesOfText(input: string) {
    return new TextEncoder().encode(String(input ?? "")).length;
}

export function resolveWorkspacePolicy(
    access: IdeWorkspaceAccess,
    lang: WorkspaceLanguage,
    fileActions: IdeFileActionsConfig | null | undefined,
    productConfig: IdeProductWorkspaceConfig,
): IdeWorkspacePolicy {
    const resolvedFileActions = resolveIdeFileActions(fileActions);
    const applyFileActions = (policy: IdeWorkspacePolicy): IdeWorkspacePolicy => ({
        ...policy,
        canCreateFiles: policy.canCreateFiles && resolvedFileActions.createFile,
        canCreateFolders: policy.canCreateFolders && resolvedFileActions.createFolder,
        canRenameNodes: policy.canRenameNodes && resolvedFileActions.rename,
        canDeleteNodes: policy.canDeleteNodes && resolvedFileActions.delete,
        canMoveNodes: policy.canMoveNodes && resolvedFileActions.dragDrop,
        canUploadFiles: policy.canUploadFiles && resolvedFileActions.enabled,
        canUploadBinaryFiles:
            policy.canUploadBinaryFiles && resolvedFileActions.enabled,
    });

    if (!productConfig) throw new Error("IDE product workspace configuration is required.");
    const config = productConfig;
    const tier = !access.hasUser
        ? ((lang === "web" || lang === "sql") ? config.guest.webSql ?? config.guest.default : config.guest.default)
        : (!access.canUseMultiFile ? config.singleFile : config.multiFile);
    return applyFileActions({ ...tier });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function nodeDepthMap(nodes: FSNode[]) {
    const byId = new Map(nodes.map((node) => [node.id, node] as const));
    const memo = new Map<string, number>();

    function depthOf(id: string): number {
        const cached = memo.get(id);
        if (cached != null) return cached;

        const node = byId.get(id);
        if (!node) return 0;
        if (!node.parentId) {
            memo.set(id, 1);
            return 1;
        }

        const depth = 1 + depthOf(node.parentId);
        memo.set(id, depth);
        return depth;
    }

    for (const node of nodes) depthOf(node.id);
    return memo;
}

/** Optional trusted descriptor map, supplied out-of-band by a reference-aware
 * consumer. Ordinary workspace validation never accepts missing binary bytes. */
export type WorkspaceBinaryReferenceMetadata = Readonly<{mimeType:string;sizeBytes:number;checksum:string}>;
export type WorkspaceBinaryReferences = ReadonlyMap<string,WorkspaceBinaryReferenceMetadata>;

export function estimateWorkspaceUsage(nodes: FSNode[], references?: WorkspaceBinaryReferences) {
    const fileNodes = nodes.filter(
        (node): node is Extract<FSNode, { kind: "file" }> => node.kind === "file",
    );
    const totalBytes = fileNodes.reduce(
        (sum, file) =>
            sum +
            (references?.get(file.id)?.sizeBytes ?? (file.binary?.encoding === "base64"
                ? workspaceBase64DecodedByteLength(file.binary.data) ?? Number.POSITIVE_INFINITY
                : bytesOfText(file.content ?? ""))),
        0,
    );
    const maxDepth = Math.max(0, ...Array.from(nodeDepthMap(nodes).values()));

    return {
        nodeCount: nodes.length,
        fileCount: fileNodes.length,
        totalBytes,
        maxDepth,
    };
}

export function validateWorkspaceNodes(
    nodes: FSNode[],
    policy: IdeWorkspacePolicy,
    references?: WorkspaceBinaryReferences,
): string | null {
    const usage = estimateWorkspaceUsage(nodes,references);

    if (usage.nodeCount > policy.maxNodes) {
        return `Workspace limit reached: max ${policy.maxNodes} nodes.`;
    }

    if (usage.fileCount > policy.maxFiles) {
        return `Workspace limit reached: max ${policy.maxFiles} files.`;
    }

    if (usage.maxDepth > policy.maxDepth) {
        return `Workspace limit reached: max depth ${policy.maxDepth}.`;
    }

    for (const node of nodes) {
        if (node.kind !== "file") continue;

        const capability = resolveWorkspaceFileCapability(node.name);
        if (!capability) {
            return `${node.name} is not a supported workspace file type.`;
        }

        const reference=references?.get(node.id);
        if(reference){
            if(node.binary!==undefined||node.content!==""||capability.storage!=="binary"||
                reference.mimeType!==capability.mimeType||!Number.isSafeInteger(reference.sizeBytes)||reference.sizeBytes<1||
                !/^sha256:[a-f0-9]{64}$/.test(reference.checksum))return `${node.name} contains an invalid binary reference.`;
            if(reference.sizeBytes>policy.maxUploadFileBytes)return `${node.name} exceeds the binary-file limit.`;
            continue;
        }
        if (node.binary) {
            const binary = normalizeBinaryFileContent(node.binary, node.name);
            if (!binary || capability.storage !== "binary") {
                return `${node.name} contains invalid binary data.`;
            }
            if (binary.sizeBytes > policy.maxUploadFileBytes) {
                return `${node.name} exceeds the ${(policy.maxUploadFileBytes / 1024 / 1024).toFixed(1)} MB binary-file limit.`;
            }
            continue;
        }

        if (capability.storage !== "text") {
            return `${node.name} must be uploaded as a binary file.`;
        }

        const contentBytes = bytesOfText(node.content ?? "");
        if (contentBytes > policy.maxFileContentBytes) {
            return `${node.name} exceeds the ${policy.maxFileContentBytes} byte text-file limit.`;
        }
    }

    if (usage.totalBytes > policy.maxWorkspaceBytes) {
        return `Workspace limit reached: max ${(policy.maxWorkspaceBytes / 1024 / 1024).toFixed(1)} MB total content.`;
    }

    return null;
}

/** Select retained descriptors for this draft without counting deleted/replaced bytes.
 * The saved map itself remains intact for pre-save Undo. */
export function retainedWorkspaceDraftReferences(nodes:readonly FSNode[],base?:WorkspaceBinaryReferences):WorkspaceBinaryReferences|undefined {
    if(!base)return undefined;
    const retained=new Map<string,WorkspaceBinaryReferenceMetadata>();
    for(const node of nodes){
        const ref=base.get(node.id);
        if(ref&&node.kind==="file"&&!node.binary)retained.set(node.id,ref);
    }
    return retained;
}

export function validateWorkspaceDraftNodes(nodes:FSNode[],policy:IdeWorkspacePolicy,base?:WorkspaceBinaryReferences):string|null {
    if(base&&nodes.some(node=>node.kind!=="file"&&base.has(node.id)))return "A binary reference cannot change node kind.";
    return validateWorkspaceNodes(nodes,policy,retainedWorkspaceDraftReferences(nodes,base));
}

export function validateImportedFiles(
    files: ImportedWorkspaceFile[],
    policy: IdeWorkspacePolicy,
): string | null {
    if (!policy.canUploadFiles) {
        return "Uploading files is not available for this user.";
    }

    if (!files.length) {
        return "No files were selected.";
    }

    if (files.length > policy.maxImportFiles) {
        return `You can import up to ${policy.maxImportFiles} file${policy.maxImportFiles === 1 ? "" : "s"} at a time.`;
    }

    for (const file of files) {
        const capability = resolveWorkspaceFileCapability(file.path);
        if (!capability) {
            return `${file.path || "File"} is not a supported workspace file type.`;
        }

        const isBinary = file.binary?.encoding === "base64";
        if (isBinary && !policy.canUploadBinaryFiles) {
            return `${file.path || "File"} requires a multi-file workspace to preserve binary assets.`;
        }
        if ((capability.storage === "binary") !== isBinary) {
            return `${file.path || "File"} does not match its expected ${capability.storage} encoding.`;
        }

        const normalizedBinary = isBinary
            ? normalizeBinaryFileContent(file.binary, file.path)
            : undefined;
        if (isBinary && !normalizedBinary) {
            return `${file.path || "File"} contains invalid binary data.`;
        }

        const size = normalizedBinary
            ? normalizedBinary.sizeBytes
            : bytesOfText(file.content ?? "");
        if (size > policy.maxUploadFileBytes) {
            return `${file.path || "File"} exceeds the ${(policy.maxUploadFileBytes / 1024 / 1024).toFixed(1)} MB upload limit.`;
        }
    }

    const totalImportBytes = files.reduce((sum, file) => {
        const binary = file.binary
            ? normalizeBinaryFileContent(file.binary, file.path)
            : undefined;
        return sum + (binary ? binary.sizeBytes : bytesOfText(file.content ?? ""));
    }, 0);

    if (totalImportBytes > policy.maxWorkspaceBytes) {
        return `Imported content exceeds the ${(policy.maxWorkspaceBytes / 1024 / 1024).toFixed(1)} MB workspace limit.`;
    }

    return null;
}

export function validateWorkspaceState(
    workspace: unknown,
    policy: IdeWorkspacePolicy,
    references?: WorkspaceBinaryReferences,
): string[] {
    if (!isPlainObject(workspace)) {
        return ["Workspace must be an object."];
    }

    if (workspace.version !== 2) {
        return ["Workspace version must be 2."];
    }

    if (!Array.isArray(workspace.nodes)) {
        return ["Workspace nodes must be an array."];
    }

    if (typeof workspace.language !== "string" || !workspace.language.trim()) {
        return ["Workspace language must be a non-empty string."];
    }

    if (!Array.isArray(workspace.openTabs)) {
        return ["Workspace openTabs must be an array."];
    }

    if (!Array.isArray(workspace.expanded)) {
        return ["Workspace expanded must be an array."];
    }

    if (typeof workspace.activeFileId !== "string" || !workspace.activeFileId.trim()) {
        return ["Workspace activeFileId must be a non-empty string."];
    }

    if (typeof workspace.entryFileId !== "string" || !workspace.entryFileId.trim()) {
        return ["Workspace entryFileId must be a non-empty string."];
    }

    if (typeof workspace.stdin !== "string") {
        return ["Workspace stdin must be a string."];
    }

    const stdinBytes = bytesOfText(workspace.stdin);
    if (stdinBytes > policy.maxStdinBytes) {
        return [`Workspace stdin exceeds the ${policy.maxStdinBytes} byte limit.`];
    }

    const nodeIds = new Set<string>();
    const fileIds = new Set<string>();
    const folderIds = new Set<string>();
    const nodes = workspace.nodes as unknown[];

    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        if (!isPlainObject(node)) {
            return [`Workspace node ${index} must be an object.`];
        }

        const id = node.id;
        if (typeof id !== "string" || !id.trim()) {
            return [`Workspace node ${index} is missing a valid id.`];
        }

        if (nodeIds.has(id)) {
            return [`Workspace node id "${id}" is duplicated.`];
        }
        nodeIds.add(id);

        if (node.kind !== "file" && node.kind !== "folder") {
            return [`Workspace node "${id}" has an invalid kind.`];
        }

        if (typeof node.name !== "string" || !node.name.trim()) {
            return [`Workspace node "${id}" is missing a valid name.`];
        }

        if (node.parentId != null && (typeof node.parentId !== "string" || !node.parentId.trim())) {
            return [`Workspace node "${id}" has an invalid parentId.`];
        }

        if (typeof node.createdAt !== "number" || !Number.isFinite(node.createdAt)) {
            return [`Workspace node "${id}" has an invalid createdAt.`];
        }

        if (typeof node.updatedAt !== "number" || !Number.isFinite(node.updatedAt)) {
            return [`Workspace node "${id}" has an invalid updatedAt.`];
        }

        if (node.kind === "file") {
            if (typeof node.content !== "string") {
                return [`Workspace file "${id}" content must be a string.`];
            }

            const capability = resolveWorkspaceFileCapability(String(node.name));
            if (!capability) {
                return [`Workspace file "${id}" has an unsupported file type.`];
            }

            if(references?.has(id)) {
                // The shared node validator below checks MIME, checksum, bytes
                // and mutually exclusive content. No reference from JSON is used.
            } else if (typeof node.binary !== "undefined") {
                const binary = normalizeBinaryFileContent(node.binary, String(node.name));
                if (!binary || capability.storage !== "binary") {
                    return [`Workspace file "${id}" contains invalid binary data.`];
                }
                if (node.content !== "") {
                    return [`Workspace binary file "${id}" content must be empty.`];
                }
                if (binary.sizeBytes > policy.maxUploadFileBytes) {
                    return [`Workspace binary file "${id}" exceeds the ${policy.maxUploadFileBytes} byte limit.`];
                }
            } else {
                if (capability.storage !== "text") {
                    return [`Workspace file "${id}" must use binary storage.`];
                }
                const contentBytes = bytesOfText(node.content);
                if (contentBytes > policy.maxFileContentBytes) {
                    return [`Workspace file "${id}" exceeds the ${policy.maxFileContentBytes} byte limit.`];
                }
            }

            fileIds.add(id);
        } else {
            folderIds.add(id);
        }
    }

    for (const node of nodes as Array<Record<string, unknown>>) {
        if (node.parentId == null) continue;
        if (!folderIds.has(String(node.parentId))) {
            return [`Workspace node "${String(node.id)}" references a missing folder parent.`];
        }
    }

    for (const id of workspace.openTabs as unknown[]) {
        if (typeof id !== "string" || !fileIds.has(id)) {
            return ["Workspace openTabs must only reference file ids."];
        }
    }

    for (const id of workspace.expanded as unknown[]) {
        if (typeof id !== "string" || !nodeIds.has(id)) {
            return ["Workspace expanded must only reference existing node ids."];
        }
    }

    if (!fileIds.has(workspace.activeFileId)) {
        return ["Workspace activeFileId must reference an existing file."];
    }

    if (!fileIds.has(workspace.entryFileId)) {
        return ["Workspace entryFileId must reference an existing file."];
    }

    const entryNode = (workspace.nodes as Array<Record<string, unknown>>).find(
        (node) => node.id === workspace.entryFileId,
    );
    if (entryNode?.binary || references?.has(workspace.entryFileId)) {
        return ["Workspace entryFileId must reference a text file."];
    }

    if(references && [...references.keys()].some(id=>!fileIds.has(id)))return ["Workspace binary reference must target an existing file."];
    const limitError = validateWorkspaceNodes(workspace.nodes as FSNode[], policy,references);
    if (limitError) return [limitError];

    return [];
}
