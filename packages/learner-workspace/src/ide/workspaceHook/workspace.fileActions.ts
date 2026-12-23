"use client";

import type React from "react";
import { resolveWorkspaceFileCapability } from "@zoeskoul/code-contracts";
import type { WorkspaceLanguage } from "@zoeskoul/learner-workspace/contracts/practiceTypes";

import type {
  FileNode,
  FolderNode,
  FSNode,
  InlineEdit,
  NodeId,
  Toast,
} from "@zoeskoul/learner-workspace/ide/types";
import { workspaceFileBinaryMetadata } from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import { uid } from "@zoeskoul/learner-workspace/ide/utils";
import { defaultExt } from "@zoeskoul/learner-workspace/ide/languageDefaults";
import { ensureUniqueSiblingName, findFile, subtreeIds } from "@zoeskoul/learner-workspace/ide/fsTree";
import { fileIdsOf, pickFirstRemainingFileId } from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.normalization";
import type { IdeWorkspaceAccess } from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.types";
import type { IdeWorkspacePolicy } from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.policy";
import {
  validateImportedFiles,
  validateWorkspaceDraftNodes,
  type WorkspaceBinaryReferences,
  type ImportedWorkspaceFile,
} from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.policy";

type Setters = {
  setNodes: React.Dispatch<React.SetStateAction<FSNode[]>>;
  setOpenTabs: React.Dispatch<React.SetStateAction<NodeId[]>>;
  setActiveFileId: React.Dispatch<React.SetStateAction<NodeId>>;
  setEntryFileId: React.Dispatch<React.SetStateAction<NodeId>>;
  setExpanded: React.Dispatch<React.SetStateAction<Set<NodeId>>>;
  setInlineEdit: React.Dispatch<React.SetStateAction<InlineEdit>>;
  setPendingDeleteId: React.Dispatch<React.SetStateAction<NodeId | null>>;
  setToast: React.Dispatch<React.SetStateAction<Toast>>;
};

function denyWithToast(setToast: Setters["setToast"], text: string) {
  setToast({ kind: "error", text });
}

function normalizeImportPath(input: string) {
  return String(input ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .map((x) => x.trim())
      .filter((x) => !!x && x !== "." && x !== "..");
}

function findFolderChild(
    nodes: FSNode[],
    parentId: NodeId | null,
    name: string,
): FolderNode | undefined {
  const want = name.toLocaleLowerCase();

  return nodes.find(
      (n): n is FolderNode =>
          n.kind === "folder" &&
          n.parentId === parentId &&
          n.name.toLocaleLowerCase() === want,
  );
}

function splitCreationPath(input: string) {
  const parts = normalizeImportPath(input);
  if (!parts.length) return null;

  return {
    parentNames: parts.slice(0, -1),
    leafName: parts[parts.length - 1],
  };
}

function ensureFolderPath(args: {
  nodes: FSNode[];
  baseParentId: NodeId | null;
  folderNames: string[];
}) {
  const nextNodes = [...args.nodes];
  let parentId = args.baseParentId;
  const expandedIds = new Set<NodeId>();

  if (parentId) {
    expandedIds.add(parentId);
  }

  for (const rawName of args.folderNames) {
    const found = findFolderChild(nextNodes, parentId, rawName);
    if (found) {
      parentId = found.id;
      expandedIds.add(found.id);
      continue;
    }

    const safeName = ensureUniqueSiblingName(nextNodes, parentId, rawName);
    const folderId = uid();

    nextNodes.push({
      id: folderId,
      kind: "folder",
      name: safeName,
      parentId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as FolderNode);

    parentId = folderId;
    expandedIds.add(folderId);
  }

  return {
    nodes: nextNodes,
    parentId,
    expandedIds,
  };
}

export function openFile(args: {
  nodes: FSNode[];
  id: NodeId;
  setActiveFileId: Setters["setActiveFileId"];
  setOpenTabs: Setters["setOpenTabs"];
}) {
  const { nodes, id, setActiveFileId, setOpenTabs } = args;
  const f = findFile(nodes, id);
  if (!f) return;

  setActiveFileId(id);
  setOpenTabs((prev) => (prev.includes(id) ? prev : [...prev, id]));
}

export function closeTab(args: {
  id: NodeId;
  activeFileId: NodeId;
  setActiveFileId: Setters["setActiveFileId"];
  setOpenTabs: Setters["setOpenTabs"];
}) {
  const { id, activeFileId, setActiveFileId, setOpenTabs } = args;
  setOpenTabs((prev) => {
    const nextTabs = prev.filter((x) => x !== id);

    if (id === activeFileId) {
      const pick = nextTabs[nextTabs.length - 1] ?? "";
      setActiveFileId(pick);
    }

    return nextTabs;
  });
}

export function onChangeCode(args: {
  activeFile: FileNode | undefined;
  references?: WorkspaceBinaryReferences;
  code: string;
  setNodes: Setters["setNodes"];
}) {
  const { activeFile, code, setNodes, references } = args;
  if (!activeFile || workspaceFileBinaryMetadata(activeFile,references)) return;

  setNodes((prev) =>
      prev.map((n) =>
          n.id === activeFile.id && n.kind === "file" && !workspaceFileBinaryMetadata(n,references) && (!references||resolveWorkspaceFileCapability(n.name)?.storage==="text")
              ? { ...n, content: code, updatedAt: Date.now() }
              : n,
      ),
  );
}

export function toggleFolder(args: {
  id: NodeId;
  setInlineEdit: Setters["setInlineEdit"];
  setExpanded: Setters["setExpanded"];
}) {
  const { id, setInlineEdit, setExpanded } = args;
  setInlineEdit(null);
  setExpanded((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
}

export function startNewFile(args: {
  access: IdeWorkspaceAccess;
  policy: IdeWorkspacePolicy;
  language: WorkspaceLanguage;
  nodes: FSNode[];
  parentId: NodeId | null;
  setExpanded: Setters["setExpanded"];
  setInlineEdit: Setters["setInlineEdit"];
  setToast: Setters["setToast"];
}) {
  const {
    access,
    policy,
    language,
    nodes,
    parentId,
    setExpanded,
    setInlineEdit,
    setToast,
  } = args;

  if (!policy.canCreateFiles) {
    denyWithToast(
        setToast,
        access.hasUser
            ? "Creating files is not available for this account."
            : "Log in to create files.",
    );
    return;
  }

  const desired = ensureUniqueSiblingName(
      nodes,
      access.canUseMultiFile ? parentId : null,
      `untitled${defaultExt(language)}`,
  );

  if (access.canUseMultiFile && parentId) {
    setExpanded((s) => new Set(s).add(parentId));
  }

  setInlineEdit({
    mode: "new-file",
    parentId: access.canUseMultiFile ? parentId : null,
    value: desired,
  });
}

export function startNewFolder(args: {
  policy: IdeWorkspacePolicy;
  nodes: FSNode[];
  parentId: NodeId | null;
  setExpanded: Setters["setExpanded"];
  setInlineEdit: Setters["setInlineEdit"];
  setToast: Setters["setToast"];
}) {
  const { policy, nodes, parentId, setExpanded, setInlineEdit, setToast } = args;

  if (!policy.canCreateFolders) {
    denyWithToast(setToast, "Folders are not available in this workspace.");
    return;
  }

  const desired = ensureUniqueSiblingName(nodes, parentId, "folder");

  if (parentId) {
    setExpanded((s) => new Set(s).add(parentId));
  }

  setInlineEdit({ mode: "new-folder", parentId, value: desired });
}

export function startRename(args: {
  access: IdeWorkspaceAccess;
  policy: IdeWorkspacePolicy;
  nodes: FSNode[];
  nodeId: NodeId;
  setInlineEdit: Setters["setInlineEdit"];
  setToast: Setters["setToast"];
}) {
  const { access, policy, nodes, nodeId, setInlineEdit, setToast } = args;

  if (!policy.canRenameNodes) {
    denyWithToast(
        setToast,
        access.hasUser
            ? "Renaming is not available for this account."
            : "Log in to rename files.",
    );
    return;
  }

  const n = nodes.find((x) => x.id === nodeId);
  if (!n) return;

  setInlineEdit({
    mode: "rename",
    parentId: n.parentId,
    targetId: n.id,
    value: n.name,
  });
}

export function requestDelete(args: {
  policy: IdeWorkspacePolicy;
  nodes: FSNode[];
  id: NodeId;
  language: WorkspaceLanguage;
  entryFileId: NodeId;
  setPendingDeleteId: Setters["setPendingDeleteId"];
  setToast: Setters["setToast"];
}) {
  const { policy, nodes, id, language, entryFileId, setPendingDeleteId, setToast } = args;

  if (!policy.canDeleteNodes) {
    denyWithToast(setToast, "Delete is not available in this workspace.");
    return;
  }

  const n = nodes.find((x) => x.id === id);
  if (!n) return;

  if (language !== "sql") {
    if (n.kind === "file" && n.id === entryFileId) {
      setToast({
        kind: "error",
        text: "Entry file can’t be deleted. Set another Entry first.",
      });
      return;
    }

    if (n.kind === "folder") {
      const ids = subtreeIds(nodes, n.id);
      if (ids.has(entryFileId)) {
        setToast({
          kind: "error",
          text: "This folder contains the Entry file. Change Entry first.",
        });
        return;
      }
    }
  }

  setPendingDeleteId(id);
}

export function performDelete(args: {
  nodes: FSNode[];
  id: NodeId;
  language: WorkspaceLanguage;
  entryFileId: NodeId;
  setNodes: Setters["setNodes"];
  setOpenTabs: Setters["setOpenTabs"];
  setActiveFileId: Setters["setActiveFileId"];
  setExpanded: Setters["setExpanded"];
  setPendingDeleteId: Setters["setPendingDeleteId"];
  setToast: Setters["setToast"];
}) {
  const {
    nodes,
    id,
    language,
    entryFileId,
    setNodes,
    setOpenTabs,
    setActiveFileId,
    setExpanded,
    setPendingDeleteId,
    setToast,
  } = args;

  setNodes((prevNodes) => {
    const target = prevNodes.find((x) => x.id === id);
    if (!target) return prevNodes;

    const toDelete =
        target.kind === "folder"
            ? subtreeIds(prevNodes, target.id)
            : new Set<NodeId>([target.id]);

    if (language !== "sql" && toDelete.has(entryFileId)) {
      setToast({ kind: "error", text: "Delete blocked: contains Entry file." });
      setPendingDeleteId(null);
      return prevNodes;
    }

    const nextNodes = prevNodes.filter((x) => !toDelete.has(x.id));
    const nextFileIds = fileIdsOf(nextNodes);

    setOpenTabs((prevTabs) => {
      const nextTabs = prevTabs.filter((t) => !toDelete.has(t));

      setActiveFileId((prevActive) => {
        if (!toDelete.has(prevActive)) return prevActive;

        const preferredOpen = nextTabs[nextTabs.length - 1];
        if (preferredOpen && nextFileIds.has(preferredOpen)) {
          return preferredOpen;
        }

        return pickFirstRemainingFileId(nextNodes);
      });

      return nextTabs;
    });

    setExpanded((prevExpanded) => {
      const next = new Set(prevExpanded);
      for (const did of toDelete) next.delete(did);
      return next;
    });

    setPendingDeleteId(null);
    return nextNodes;
  });
}

export function commitInlineEdit(args: {
  references?: WorkspaceBinaryReferences;
  access: IdeWorkspaceAccess;
  policy: IdeWorkspacePolicy;
  inlineEdit: InlineEdit;
  language: WorkspaceLanguage;
  nodes: FSNode[];
  activeFileId: NodeId;
  setNodes: Setters["setNodes"];
  setExpanded: Setters["setExpanded"];
  setInlineEdit: Setters["setInlineEdit"];
  setActiveFileId: Setters["setActiveFileId"];
  setOpenTabs: Setters["setOpenTabs"];
  setToast: Setters["setToast"];
}) {
  const {
    access,
    policy,
    inlineEdit,
    language,
    nodes,
    activeFileId,
    setNodes,
    setExpanded,
    setInlineEdit,
    setActiveFileId,
    setOpenTabs,
    setToast,
  } = args;

  if (!inlineEdit) return;

  const raw = inlineEdit.value.trim();
  const split = splitCreationPath(raw);

  if (!split) {
    setToast({ kind: "error", text: "Name can’t be empty." });
    return;
  }

  if (inlineEdit.mode === "rename") {
    if (!policy.canRenameNodes) {
      denyWithToast(setToast, "Renaming is not available in this workspace.");
      setInlineEdit(null);
      return;
    }

    const id = inlineEdit.targetId!;
    const current = nodes.find((node) => node.id === id);
    if (current?.kind === "file") {
      const capability = resolveWorkspaceFileCapability(raw);
      const binary=workspaceFileBinaryMetadata(current,args.references);
      const currentStorage = binary ? "binary" : "text";
      if (!capability || capability.storage !== currentStorage || (binary&&capability.mimeType!==binary.mimeType)) {
        setToast({
          kind: "error",
          text:
              currentStorage === "binary"
                  ? "Keep a binary file extension that matches its stored bytes."
                  : "Create binary files by uploading them instead of renaming a text file.",
        });
        return;
      }
    }

    const candidate = nodes.map(node=>node.id===id?{...node,name:ensureUniqueSiblingName(nodes.filter(x=>x.id!==id),node.parentId,raw)}:node);
    if(args.references){const error=validateWorkspaceDraftNodes(candidate,policy,args.references);if(error){denyWithToast(setToast,error);return;}}
    setNodes((prev) => {
      const cur = prev.find((x) => x.id === id);
      if (!cur) return prev;

      const safe = ensureUniqueSiblingName(
          prev.filter((x) => x.id !== id),
          cur.parentId,
          raw,
      );

      return prev.map((x) =>
          x.id === id ? { ...x, name: safe, updatedAt: Date.now() } : x,
      );
    });

    setInlineEdit(null);
    return;
  }

  if (inlineEdit.mode === "new-folder") {
    if (!policy.canCreateFolders) {
      denyWithToast(setToast, "Folders are not available in this workspace.");
      setInlineEdit(null);
      return;
    }

    let nextNodes = [...nodes];
    let targetParentId = inlineEdit.parentId;
    const expandedIds = new Set<NodeId>();

    if (split.parentNames.length) {
      const ensured = ensureFolderPath({
        nodes: nextNodes,
        baseParentId: targetParentId,
        folderNames: split.parentNames,
      });

      nextNodes = ensured.nodes;
      targetParentId = ensured.parentId;
      for (const id of ensured.expandedIds) expandedIds.add(id);
    } else if (targetParentId) {
      expandedIds.add(targetParentId);
    }

    const folderId = uid();
    const safe = ensureUniqueSiblingName(nextNodes, targetParentId, split.leafName);

    nextNodes = [
      ...nextNodes,
      {
        id: folderId,
        kind: "folder",
        name: safe,
        parentId: targetParentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as FolderNode,
    ];

    const quotaError = validateWorkspaceDraftNodes(nextNodes, policy,args.references);
    if (quotaError) {
      setToast({ kind: "error", text: quotaError });
      return;
    }

    setNodes(nextNodes);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const id of expandedIds) next.add(id);
      if (targetParentId) next.add(targetParentId);
      next.add(folderId);
      return next;
    });
    setInlineEdit(null);
    return;
  }

  if (!policy.canCreateFiles) {
    denyWithToast(
        setToast,
        access.hasUser
            ? "Creating files is not available for this account."
            : "Log in to create files.",
    );
    setInlineEdit(null);
    return;
  }

  const newFileCapability = resolveWorkspaceFileCapability(split.leafName);
  if (!newFileCapability || newFileCapability.storage !== "text") {
    setToast({
      kind: "error",
      text: newFileCapability?.storage === "binary"
          ? "Create binary files by uploading them so their bytes stay intact."
          : "Choose a supported text file type.",
    });
    return;
  }

  if (!access.canUseMultiFile) {
    const fileNameOnly = split.leafName;

    const target =
        findFile(nodes, activeFileId) ??
        nodes.find((n): n is FileNode => n.kind === "file");

    const replacementId = target?.id ?? uid();

    const nextNodes: FSNode[] = [
      {
        id: replacementId,
        kind: "file",
        name: fileNameOnly,
        parentId: null,
        content: target?.content ?? "",
        createdAt: target?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      } as FileNode,
    ];

    const quotaError = validateWorkspaceDraftNodes(nextNodes, policy,args.references);
    if (quotaError) {
      setToast({ kind: "error", text: quotaError });
      return;
    }

    setNodes(nextNodes);
    setOpenTabs([replacementId]);
    setActiveFileId(replacementId);
    setExpanded(new Set());
    setInlineEdit(null);
    return;
  }

  let nextNodes = [...nodes];
  let targetParentId = inlineEdit.parentId;
  const expandedIds = new Set<NodeId>();

  if (split.parentNames.length) {
    const ensured = ensureFolderPath({
      nodes: nextNodes,
      baseParentId: targetParentId,
      folderNames: split.parentNames,
    });

    nextNodes = ensured.nodes;
    targetParentId = ensured.parentId;
    for (const id of ensured.expandedIds) expandedIds.add(id);
  } else if (targetParentId) {
    expandedIds.add(targetParentId);
  }

  const fileId = uid();
  const safeName = ensureUniqueSiblingName(
      nextNodes,
      targetParentId,
      split.leafName,
  );

  nextNodes = [
    ...nextNodes,
    {
      id: fileId,
      kind: "file",
      name: safeName,
      parentId: targetParentId,
      content: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as FileNode,
  ];

  const quotaError = validateWorkspaceDraftNodes(nextNodes, policy,args.references);
  if (quotaError) {
    setToast({ kind: "error", text: quotaError });
    return;
  }

  setNodes(nextNodes);
  setOpenTabs((prev) => (prev.includes(fileId) ? prev : [...prev, fileId]));
  setActiveFileId(fileId);
  setExpanded((prev) => {
    const next = new Set(prev);
    for (const id of expandedIds) next.add(id);
    if (targetParentId) next.add(targetParentId);
    return next;
  });
  setInlineEdit(null);
}

export function moveNode(args: {
  references?: WorkspaceBinaryReferences;
  policy: IdeWorkspacePolicy;
  nodes: FSNode[];
  id: NodeId;
  parentId: NodeId | null;
  setNodes: Setters["setNodes"];
  setExpanded: Setters["setExpanded"];
  setToast: Setters["setToast"];
}) {
  const { policy, nodes, id, parentId, setNodes, setExpanded, setToast } = args;

  if (!policy.canMoveNodes) {
    denyWithToast(setToast, "Moving files is not available in this workspace.");
    return;
  }

  const moving = nodes.find((n) => n.id === id);
  if (!moving) return;
  if (moving.id === parentId) return;

  if (moving.kind === "folder" && parentId != null) {
    const descendants = subtreeIds(nodes, moving.id);
    if (descendants.has(parentId)) {
      setToast({ kind: "error", text: "Folder cannot be moved into itself." });
      return;
    }
  }

  if(parentId!==null&&nodes.find(node=>node.id===parentId)?.kind!=="folder")return;
  if(args.references){
    const candidate=nodes.map(node=>node.id===id?{...node,parentId,name:ensureUniqueSiblingName(nodes.filter(n=>n.id!==id),parentId,node.name)}:node);
    const error=validateWorkspaceDraftNodes(candidate,policy,args.references);
    if(error){denyWithToast(setToast,error);return;}
  }
  setNodes((prev) => {
    const target = prev.find((n) => n.id === id);
    if (!target) return prev;

    const safeName = ensureUniqueSiblingName(
        prev.filter((n) => n.id !== id),
        parentId,
        target.name,
    );

    return prev.map((n) =>
        n.id === id
            ? {
              ...n,
              parentId,
              name: safeName,
              updatedAt: Date.now(),
            }
            : n,
    );
  });

  if (parentId) {
    setExpanded((prev) => new Set(prev).add(parentId));
  }
}

export function importExternalFiles(args: {
  references?: WorkspaceBinaryReferences;
  access: IdeWorkspaceAccess;
  policy: IdeWorkspacePolicy;
  nodes: FSNode[];
  activeFileId: NodeId;
  files: ImportedWorkspaceFile[];
  setNodes: Setters["setNodes"];
  setOpenTabs: Setters["setOpenTabs"];
  setActiveFileId: Setters["setActiveFileId"];
  setExpanded: Setters["setExpanded"];
  setToast: Setters["setToast"];
}) {
  const {
    access,
    policy,
    nodes,
    activeFileId,
    files,
    setNodes,
    setOpenTabs,
    setActiveFileId,
    setExpanded,
    setToast,
  } = args;

  const cleaned = files
      .map((file) => ({
        path: normalizeImportPath(file.path).join("/"),
        content: file.binary ? "" : String(file.content ?? ""),
        ...(file.binary ? { binary: file.binary } : {}),
      }))
      .filter((file) => !!file.path);

  const importError = validateImportedFiles(cleaned, policy);
  if (importError) {
    setToast({ kind: "error", text: importError });
    return;
  }

  if (!access.canUseMultiFile) {
    const imported = cleaned[0];
    const parts = normalizeImportPath(imported.path);
    const fileName = parts[parts.length - 1] ?? "file";

    const target =
        findFile(nodes, activeFileId) ??
        nodes.find((n): n is FileNode => n.kind === "file");

    const chosenId = target?.id ?? uid();

    const nextNodes: FSNode[] = [
      {
        id: chosenId,
        kind: "file",
        name: fileName,
        parentId: null,
        content: imported.binary ? "" : imported.content,
        ...(imported.binary ? { binary: imported.binary } : {}),
        createdAt: target?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      } as FileNode,
    ];

    const quotaError = validateWorkspaceDraftNodes(nextNodes, policy,args.references);
    if (quotaError) {
      setToast({ kind: "error", text: quotaError });
      return;
    }

    setNodes(nextNodes);
    setExpanded(new Set());
    setActiveFileId(chosenId);
    setOpenTabs([chosenId]);
    setToast({ kind: "success", text: `Opened ${fileName}.` });
    return;
  }

  const importedFileIds: NodeId[] = [];
  const expandedIds = new Set<NodeId>();
  const sorted = [...cleaned].sort(
      (a, b) => normalizeImportPath(a.path).length - normalizeImportPath(b.path).length,
  );

  const next = [...nodes];

  for (const imported of sorted) {
    const parts = normalizeImportPath(imported.path);
    if (!parts.length) continue;

    const fileNameRaw = parts[parts.length - 1];
    const folderParts = parts.slice(0, -1);

    let parentId: NodeId | null = null;

    for (const part of folderParts) {
      const found = findFolderChild(next, parentId, part);
      if (found) {
        parentId = found.id;
        expandedIds.add(found.id);
        continue;
      }

      const folderId = uid();
      next.push({
        id: folderId,
        kind: "folder",
        name: part,
        parentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as FolderNode);

      expandedIds.add(folderId);
      parentId = folderId;
    }

    const fileName = ensureUniqueSiblingName(next, parentId, fileNameRaw);
    const fileId = uid();

    next.push({
      id: fileId,
      kind: "file",
      name: fileName,
      parentId,
      content: imported.binary ? "" : imported.content,
      ...(imported.binary ? { binary: imported.binary } : {}),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as FileNode);

    importedFileIds.push(fileId);
  }

  const quotaError = validateWorkspaceDraftNodes(next, policy,args.references);
  if (quotaError) {
    setToast({ kind: "error", text: quotaError });
    return;
  }

  setNodes(next);
  setExpanded((prev) => {
    const merged = new Set(prev);
    for (const id of expandedIds) merged.add(id);
    return merged;
  });

  if (importedFileIds.length) {
    setOpenTabs((prev) => [...prev, ...importedFileIds.filter((id) => !prev.includes(id))]);
    setActiveFileId(importedFileIds[0]);
    setToast({
      kind: "success",
      text:
          importedFileIds.length === 1
              ? "Imported 1 file."
              : `Imported ${importedFileIds.length} files.`,
    });
  }
}