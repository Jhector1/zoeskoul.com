"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ArrowLeftRight } from "lucide-react";
import { useLearnerWorkspaceTranslations as useTranslations } from "@zoeskoul/learner-workspace/runtime/appRuntime";
import type { FSNode, InlineEdit, NodeId } from "@zoeskoul/learner-workspace/ide/types";
import { cn } from "@zoeskoul/learner-workspace/ide/utils";
import {
    childrenOf,
    folderHasMatchFactory,
    nodeMatchesFilterFactory,
    pathOf,
    subtreeIds,
} from "@zoeskoul/learner-workspace/fullide/ExplorerTreeHelpers";
import NodeMenu, { type MenuAction } from "@zoeskoul/learner-workspace/fullide/NodeMenu";
import WorkspaceFileIcon from "./WorkspaceFileIcon";
import {
    IconChevronDown,
    IconChevronRight,
    IconFolder,
    IconPlay,
    IconPlus,
    IconPencil,
    IconTrash,
} from "@zoeskoul/learner-workspace/ide/fullide/icons";
import {IdeWorkspacePolicy} from "@zoeskoul/learner-workspace/ide/workspaceHook/workspace.policy";
import type { EditorSplitPlacement } from "@zoeskoul/learner-workspace/runner/types";

function setInlineValuePreserveCaret(
    setInlineEdit: React.Dispatch<React.SetStateAction<InlineEdit>>,
    el: HTMLInputElement,
    next: string,
) {
    const start = el.selectionStart ?? next.length;
    const end = el.selectionEnd ?? next.length;

    setInlineEdit((s) => (s ? { ...s, value: next } : s));

    requestAnimationFrame(() => {
        if (document.activeElement === el) {
            try {
                el.setSelectionRange(start, end);
            } catch {}
        }
    });
}

function explorerTestIdForNode(name: string) {
    return `tools-file-node-${String(name ?? "")
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, "-")}`;
}

function explorerPathAttr(path: string) {
    return String(path ?? "").replace(/\\/g, "/");
}

function IndentGuides({ depth }: { depth: number }) {
    if (depth <= 0) return null;

    return (
        <div
            aria-hidden="true"
            data-tree-indent-guides="true"
            className="flex self-stretch"
        >
            {Array.from({ length: depth }).map((_, i) => {
                const isBranch = i === depth - 1;

                return (
                    <div
                        key={i}
                        data-tree-indent-lane="true"
                        className="relative min-h-[30px] w-5 shrink-0 self-stretch"
                    >
                        <div className="absolute -inset-y-[2px] left-1/2 w-px -translate-x-1/2 bg-neutral-200/90 dark:bg-white/10" />
                        {isBranch ? (
                            <div
                                data-tree-branch-guide="true"
                                className="absolute left-1/2 right-0 top-1/2 h-px -translate-y-1/2 bg-neutral-200/90 dark:bg-white/10"
                            />
                        ) : null}
                    </div>
                );
            })}
        </div>
    );
}

function InlineNameRow(props: {
    depth: number;
    kind: "file" | "folder";
    initialFocus?: boolean;
    value: string;
    setInlineEdit: React.Dispatch<React.SetStateAction<InlineEdit>>;
    commitInlineEdit: () => void;
    cancelInlineEdit: () => void;
    pendingAction?: string | null;
}) {
    const {
        depth,
        kind,
        initialFocus,
        value,
        setInlineEdit,
        commitInlineEdit,
        cancelInlineEdit,
        pendingAction,
    } = props;

    const inputRef = useRef<HTMLInputElement | null>(null);
    const t = useTranslations("ide.explorer.tree");

    useEffect(() => {
        if (!initialFocus) return;
        setTimeout(() => inputRef.current?.focus(), 0);
    }, [initialFocus]);

    return (
        <div className="rounded-md border border-neutral-200 bg-white px-2 py-2 dark:border-white/10 dark:bg-white/[0.04]">
            <div className="flex min-h-[30px] items-center">
                <IndentGuides depth={depth} />
                <div className="grid h-5 w-5 place-items-center opacity-50" />
                <div className="grid h-5 w-5 place-items-center text-neutral-600 dark:text-white/70">
                    {kind === "folder" ? (
                        <IconFolder className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    ) : (
                        <WorkspaceFileIcon fileName={value} className="h-3.5 w-3.5" />
                    )}
                </div>

                <input
                    ref={inputRef}
                    disabled={Boolean(pendingAction)}
                    value={value}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                        setInlineValuePreserveCaret(
                            setInlineEdit,
                            e.currentTarget,
                            e.target.value,
                        )
                    }
                    onKeyDown={(e) => {
                        if (e.key === "Enter") { e.preventDefault(); if (!pendingAction) commitInlineEdit(); }
                        if (e.key === "Escape" && !pendingAction) cancelInlineEdit();
                    }}
                    className="h-8 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-[12px] font-medium text-neutral-900 outline-none transition-colors dark:border-white/10 dark:bg-black/20 dark:text-white/85"
                />
            </div>

            <div className="mt-2 flex items-center gap-1.5 sm:ml-[24px]">
                <button
                    type="button"
                    disabled={Boolean(pendingAction)}
                    aria-busy={Boolean(pendingAction)}
                    onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!pendingAction) commitInlineEdit();
                    }}
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-emerald-600/20 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-900 transition-colors hover:bg-emerald-500/15 dark:border-emerald-300/20 dark:bg-emerald-300/10 dark:text-emerald-100 dark:hover:bg-emerald-300/15 disabled:opacity-50"
                >
                    {pendingAction ? <><span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />{pendingAction}</> : t("save")}
                </button>

                <button
                    type="button"
                    disabled={Boolean(pendingAction)}
                    onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!pendingAction) cancelInlineEdit();
                    }}
                    className="inline-flex h-8 items-center justify-center rounded-md px-2.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-white/65 dark:hover:bg-white/[0.06] dark:hover:text-white/90"
                >
                    {t("cancel")}
                </button>
            </div>
        </div>
    );
}

function canMoveInto(args: {
    nodes: FSNode[];
    sourceId: NodeId;
    targetParentId: NodeId | null;
}) {
    const { nodes, sourceId, targetParentId } = args;

    if (sourceId === targetParentId) return false;
    if (targetParentId == null) return true;

    const source = nodes.find((n) => n.id === sourceId);
    if (!source) return false;

    if (source.kind === "folder") {
        const descendants = subtreeIds(nodes, sourceId);
        if (descendants.has(targetParentId)) return false;
    }

    return true;
}

type TreeProps = {
    parentId: NodeId | null;
    depth: number;

    nodes: FSNode[];
    expanded: Set<NodeId>;
    activeFileId: NodeId;
    entryFileId: NodeId;
    isSql?: boolean;

    filterLower: string;
    nodeMatchesFilter: (id: NodeId) => boolean;
    folderHasMatch: (id: NodeId) => boolean;

    inlineEdit: InlineEdit;
    setInlineEdit: React.Dispatch<React.SetStateAction<InlineEdit>>;

    openFile: (id: NodeId) => void;
    openFileInSplit?: (id: NodeId, placement: EditorSplitPlacement) => void;
    toggleFolder: (id: NodeId) => void;

    startNewFile: (parentId: NodeId | null) => void;
    startNewFolder: (parentId: NodeId | null) => void;
    startRename: (id: NodeId) => void;

    setEntry: (id: NodeId) => void;
    requestDelete: (id: NodeId) => void;
    getFileReplacementAction?: import("../ide/types").FullIDEProps["getFileReplacementAction"];
    onDownloadNode?: (path:string,kind:"file"|"folder") => void;
    moveNode: (id: NodeId, parentId: NodeId | null) => void;
    allowSetEntry: boolean;
    allowRecoverableFolderTrash: boolean;

    commitInlineEdit: () => void;
    cancelInlineEdit: () => void;
    pendingAction?: string | null;
    pendingActionPath?: string | null;

    openContextMenu: (e: React.MouseEvent, actions: MenuAction[]) => void;
    policy: IdeWorkspacePolicy;
    dragState: {
        draggingId: NodeId | null;
        dropParentId: NodeId | null;
        setDraggingId: React.Dispatch<React.SetStateAction<NodeId | null>>;
        setDropParentId: React.Dispatch<React.SetStateAction<NodeId | null>>;
        scheduleAutoExpand: (folderId: NodeId, isOpen: boolean) => void;
        clearAutoExpand: (folderId?: NodeId) => void;
    };

    touchState: {
        isTouchLike: boolean;
        pendingMoveId: NodeId | null;
        setPendingMoveId: React.Dispatch<React.SetStateAction<NodeId | null>>;
        finishMove: (targetParentId: NodeId | null) => void;
    };
};

function Tree(props: TreeProps) {
    const t = useTranslations("ide.explorer.tree");
    const layoutT = useTranslations("ide.editorLayout");
    const {
        parentId,
        depth,
        nodes,
        expanded,
        activeFileId,
        entryFileId,
        isSql = false,
        filterLower,
        nodeMatchesFilter,
        folderHasMatch,
        inlineEdit,
        setInlineEdit,
        openFile,
        openFileInSplit,
        toggleFolder,
        startNewFile,
        startNewFolder,
        startRename,
        setEntry,
        requestDelete,
        getFileReplacementAction,
        onDownloadNode,
        moveNode,
        allowSetEntry,
        allowRecoverableFolderTrash,
        commitInlineEdit,
        cancelInlineEdit,
        pendingAction,
        pendingActionPath,
        openContextMenu,
        dragState,
        touchState,
        policy,
    } = props;

    const {
        draggingId,
        dropParentId,
        setDraggingId,
        setDropParentId,
        scheduleAutoExpand,
        clearAutoExpand,
    } = dragState;

    const { isTouchLike, pendingMoveId, setPendingMoveId, finishMove } = touchState;

    const kids = childrenOf(nodes, parentId).filter((n) => {
        if (!filterLower) return true;
        if (n.kind === "file") return nodeMatchesFilter(n.id);
        return nodeMatchesFilter(n.id) || folderHasMatch(n.id);
    });

    const showInlineNewHere =
        inlineEdit &&
        (inlineEdit.mode === "new-file" || inlineEdit.mode === "new-folder") &&
        inlineEdit.parentId === parentId;

    return (
        <div className="space-y-px">
            {showInlineNewHere ? (
                <InlineNameRow
                    depth={depth}
                    kind={inlineEdit.mode === "new-folder" ? "folder" : "file"}
                    initialFocus
                    value={inlineEdit?.value ?? ""}
                    setInlineEdit={setInlineEdit as React.Dispatch<React.SetStateAction<InlineEdit>>}
                    commitInlineEdit={commitInlineEdit}
                    pendingAction={pendingAction}
                    cancelInlineEdit={cancelInlineEdit}
                />
            ) : null}

            {kids.map((n) => {
                const isFolder = n.kind === "folder";
                const isOpen = isFolder && expanded.has(n.id);
                const isActive = n.kind === "file" && n.id === activeFileId;
                const isEntry = !isSql && n.kind === "file" && n.id === entryFileId;
                const hasChildren = isFolder && childrenOf(nodes, n.id).length > 0;
                const isRenaming = inlineEdit?.mode === "rename" && inlineEdit?.targetId === n.id;
                const nodePath = pathOf(nodes, n.id);

                const disableDelete =
                    !isSql &&
                    ((n.kind === "file" && n.id === entryFileId) ||
                        (n.kind === "folder" && !allowRecoverableFolderTrash && subtreeIds(nodes, n.id).has(entryFileId)));

                const canDropHere =
                    draggingId != null &&
                    isFolder &&
                    canMoveInto({
                        nodes,
                        sourceId: draggingId,
                        targetParentId: n.id,
                    });

                const isDropTarget = canDropHere && dropParentId === n.id;

                const canTapMoveHere =
                    pendingMoveId != null &&
                    isFolder &&
                    canMoveInto({
                        nodes,
                        sourceId: pendingMoveId,
                        targetParentId: n.id,
                    });

                const replaceFile = !isFolder ? getFileReplacementAction?.(n.id) : undefined;
                const baseFileActions: MenuAction[] = [
                    ...(openFileInSplit && !isTouchLike
                        ? [
                              {
                                  label: layoutT("openToLeft"),
                                  onClick: () => openFileInSplit(n.id, "left"),
                                  icon: <WorkspaceFileIcon fileName={n.name} className="h-4 w-4" />,
                              },
                              {
                                  label: layoutT("openToRight"),
                                  onClick: () => openFileInSplit(n.id, "right"),
                                  icon: <WorkspaceFileIcon fileName={n.name} className="h-4 w-4" />,
                              },
                          ]
                        : []),
                    ...(!isSql && allowSetEntry
                        ? [
                            {
                                label: isEntry ? t("entryFile") : t("setAsEntry"),
                                onClick: () => setEntry(n.id),
                                icon: <IconPlay className="h-4 w-4" />,
                                disabled: isEntry,
                            },
                        ]
                        : []),
                    ...(policy.canRenameNodes
                        ? [
                            {
                                label: t("rename"),
                                onClick: () => startRename(n.id),
                                icon: <IconPencil className="h-4 w-4" />,
                            },
                        ]
                        : []),
                    ...(replaceFile ? [{label:"Replace",onClick:replaceFile,icon:<ArrowLeftRight className="h-4 w-4"/>}] : []),
                    ...(onDownloadNode
                        ? [{label:"Download",onClick:()=>onDownloadNode(nodePath,"file"),
                            icon:<Download className="h-4 w-4"/>}]
                        : []),
                    ...(policy.canDeleteNodes
                        ? [
                            {
                                label: t("delete"),
                                onClick: () => requestDelete(n.id),
                                icon: <IconTrash className="h-4 w-4" />,
                                danger: true,
                                disabled: disableDelete,
                            },
                        ]
                        : []),
                ];

                const baseFolderActions: MenuAction[] = [
                    ...(policy.canCreateFiles
                        ? [
                            {
                                label: t("newFile"),
                                onClick: () => startNewFile(n.id),
                                icon: <IconPlus className="h-4 w-4" />,
                            },
                        ]
                        : []),
                    ...(policy.canCreateFolders
                        ? [
                            {
                                label: t("newFolder"),
                                onClick: () => startNewFolder(n.id),
                                icon: <IconFolder className="h-4 w-4" />,
                            },
                        ]
                        : []),
                    ...(policy.canRenameNodes
                        ? [
                            {
                                label: t("rename"),
                                onClick: () => startRename(n.id),
                                icon: <IconPencil className="h-4 w-4" />,
                            },
                        ]
                        : []),
                    ...(onDownloadNode
                        ? [{label:"Download",onClick:()=>onDownloadNode(nodePath,"folder"),
                            icon:<Download className="h-4 w-4"/>}]
                        : []),
                    ...(policy.canDeleteNodes
                        ? [
                            {
                                label: t("delete"),
                                onClick: () => requestDelete(n.id),
                                icon: <IconTrash className="h-4 w-4" />,
                                danger: true,
                                disabled: disableDelete,
                            },
                        ]
                        : []),
                ];



                const moveAction: MenuAction[] =
                    isTouchLike && policy.canMoveNodes
                        ? [
                            {
                                label: t("moveTo"),
                                onClick: () => setPendingMoveId(n.id),
                                icon: <IconFolder className="h-4 w-4" />,
                            },
                        ]
                        : [];

                const actions = isFolder
                    ? [...moveAction, ...baseFolderActions]
                    : [...moveAction, ...baseFileActions];

                const activateNode = () => {
                    if (pendingMoveId != null && isFolder && canTapMoveHere) {
                        finishMove(n.id);
                        return;
                    }

                    if (isFolder) toggleFolder(n.id);
                    else openFile(n.id);
                };

                if (isRenaming) {
                    return (
                        <div key={n.id}>
                            <InlineNameRow
                                depth={depth}
                                kind={isFolder ? "folder" : "file"}
                                initialFocus
                                value={inlineEdit?.value ?? ""}
                                setInlineEdit={setInlineEdit as React.Dispatch<React.SetStateAction<InlineEdit>>}
                                commitInlineEdit={commitInlineEdit}
                    pendingAction={pendingAction}
                                cancelInlineEdit={cancelInlineEdit}
                            />

                            {isFolder && isOpen ? (
                                <div className="mt-px">
                                    <Tree
                                        parentId={n.id}
                                        depth={depth + 1}
                                        nodes={nodes}
                                        expanded={expanded}
                                        activeFileId={activeFileId}
                                        entryFileId={entryFileId}
                                        isSql={isSql}
                                        filterLower={filterLower}
                                        nodeMatchesFilter={nodeMatchesFilter}
                                        folderHasMatch={folderHasMatch}
                                        inlineEdit={inlineEdit}
                                        setInlineEdit={setInlineEdit}
                                        openFile={openFile}
                                        openFileInSplit={openFileInSplit}
                                        toggleFolder={toggleFolder}
                                        startNewFile={startNewFile}
                                        startNewFolder={startNewFolder}
                                        startRename={startRename}
                                        setEntry={setEntry}
                                        allowSetEntry={allowSetEntry}
                                        allowRecoverableFolderTrash={allowRecoverableFolderTrash}
                                        policy={policy}
                                        requestDelete={requestDelete}
                                        getFileReplacementAction={getFileReplacementAction}
                                        onDownloadNode={onDownloadNode}
                                        moveNode={moveNode}
                                        commitInlineEdit={commitInlineEdit}
                    pendingAction={pendingAction}
                    pendingActionPath={pendingActionPath}
                                        cancelInlineEdit={cancelInlineEdit}
                                        openContextMenu={openContextMenu}
                                        dragState={dragState}
                                        touchState={touchState}
                                    />
                                </div>
                            ) : null}
                        </div>
                    );
                }

                return (
                    <div key={n.id}>
                        <div
                            data-tree-node-row="true"
                            onContextMenu={(e) => {
                                if (!actions.length) return;
                                openContextMenu(e, actions);
                            }}
                            onClick={(e) => {
                                const target = e.target as HTMLElement | null;
                                if (
                                    target?.closest(
                                        "button, a, input, textarea, select, [role='menu'], [data-tree-no-open='true']",
                                    )
                                ) {
                                    return;
                                }

                                activateNode();
                            }}
                            onDragOver={(e) => {
                                if (draggingId == null) return;
                                e.stopPropagation();

                                if (!canDropHere) return;

                                e.preventDefault();
                                e.dataTransfer.dropEffect = "move";
                                setDropParentId(n.id);
                                scheduleAutoExpand(n.id, isOpen);
                            }}
                            onDragLeave={(e) => {
                                e.stopPropagation();
                                if (dropParentId === n.id) {
                                    setDropParentId(null);
                                }
                                clearAutoExpand(n.id);
                            }}
                            onDrop={(e) => {
                                e.stopPropagation();

                                if (!canDropHere || draggingId == null) return;

                                e.preventDefault();
                                moveNode(draggingId, n.id);
                                setDraggingId(null);
                                setDropParentId(null);
                                clearAutoExpand();
                            }}
                            className={cn(
                                "group flex min-h-[30px] items-center rounded-md border border-transparent px-1 transition-colors",
                                "hover:bg-neutral-50 hover:border-neutral-200 dark:hover:bg-white/[0.06] dark:hover:border-white/10",
                                "cursor-pointer",
                                isActive &&
                                "bg-emerald-50 border-emerald-200 shadow-[inset_0_0_0_1px_rgba(16,185,129,0.08)] dark:bg-emerald-400/10 dark:border-emerald-300/30",
                                isDropTarget &&
                                "border-emerald-400 bg-emerald-50/80 dark:border-emerald-300/50 dark:bg-emerald-400/10",
                                pendingMoveId === n.id &&
                                "ring-1 ring-sky-300 bg-sky-50/70 dark:ring-sky-300/40 dark:bg-sky-400/10",
                                canTapMoveHere &&
                                "border-dashed border-emerald-400/80",
                            )}
                            title={pathOf(nodes, n.id)}
                        >
                            <IndentGuides depth={depth} />

                            {policy.canMoveNodes ? (
                                <div
                                    data-tree-no-open="true"
                                    draggable={!isTouchLike}
                                    onDragStart={(e) => {
                                        if (isTouchLike) return;
                                        e.stopPropagation();
                                        setDraggingId(n.id);
                                        e.dataTransfer.effectAllowed = "move";
                                        e.dataTransfer.setData("text/plain", String(n.id));
                                    }}
                                    onDragEnd={(e) => {
                                        e.stopPropagation();
                                        setDraggingId(null);
                                        setDropParentId(null);
                                        clearAutoExpand();
                                    }}
                                    className={cn(
                                        "mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-lg text-neutral-400",
                                        "cursor-grab hover:bg-neutral-100 hover:text-neutral-700 active:cursor-grabbing dark:hover:bg-white/[0.06] dark:hover:text-white/80",
                                        isTouchLike && "opacity-40",
                                        draggingId === n.id && "opacity-50",
                                    )}
                                    title={
                                        isTouchLike
                                            ? t("moveUsingMenu")
                                            : t("dragToMove")
                                    }
                                    aria-label={
                                        isTouchLike
                                            ? t("useMoveAction")
                                            : t("dragHandle")
                                    }
                                >
                                    <span className="select-none text-[12px] font-medium leading-none">
                                        ⋮⋮
                                    </span>
                                </div>
                            ) : null}

                            <button
                                type="button"
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    activateNode();
                                }}
                                className={cn(
                                    "grid h-7 w-7 place-items-center rounded-lg",
                                    "text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 dark:text-white/55 dark:hover:text-white/90 dark:hover:bg-white/[0.06]",
                                    !isFolder && "pointer-events-none opacity-0",
                                    isFolder && !hasChildren && "opacity-40",
                                )}
                                title={isFolder ? (isOpen ? t("collapse") : t("expand")) : ""}
                            >
                                {isFolder ? (
                                    isOpen ? (
                                        <IconChevronDown className="h-4 w-4" />
                                    ) : (
                                        <IconChevronRight className="h-4 w-4" />
                                    )
                                ) : null}
                            </button>

                            <div
                                className={cn(
                                    "grid h-7 w-7 place-items-center",
                                    isFolder ? "text-sky-600 dark:text-sky-400" : "text-neutral-700 dark:text-white/80",
                                    isActive && "text-emerald-700 dark:text-emerald-200",
                                )}
                            >
                                {isFolder ? (
                                    <IconFolder className="h-4 w-4" />
                                ) : (
                                    <WorkspaceFileIcon fileName={n.name} className="h-4 w-4" />
                                )}
                            </div>

                            <button
                                type="button"
                                className="min-w-0 flex-1 text-left"
                                data-testid={explorerTestIdForNode(n.name)}
                                data-node-path={explorerPathAttr(nodePath)}
                                data-node-kind={n.kind}
                                data-node-active={isActive ? "true" : "false"}
                                data-node-entry={isEntry ? "true" : "false"}
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    activateNode();
                                }}
                            >
                                <div
                                    className={cn(
                                        "truncate text-[12px] font-medium text-neutral-900 dark:text-white/85",
                                        isActive && "text-emerald-900 dark:text-emerald-100",
                                    )}
                                >
                                    {n.name}
                                </div>
                            </button>

                            {pendingAction && pendingActionPath === nodePath ? (
                                <span role="status" aria-live="polite" className="mr-1 inline-flex shrink-0 items-center gap-1 text-[10px] text-neutral-500 dark:text-white/60">
                                    <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                                    {pendingAction}
                                </span>
                            ) : null}

                            {isEntry ? (
                                <div
                                    className="mr-1 grid h-6 w-6 shrink-0 place-items-center text-emerald-600 dark:text-emerald-300"
                                    title={t("entryRunsOnClick")}
                                    role="img"
                                    aria-label={t("entryBadge")}
                                >
                                    <IconPlay className="h-3 w-3" />
                                </div>
                            ) : null}

                            {actions.length ? (
                                <div className="ml-1 flex items-center">
                                    <NodeMenu actions={actions} />
                                </div>
                            ) : null}
                        </div>

                        {isFolder && isOpen ? (
                            <div className="mt-px">
                                <Tree
                                    parentId={n.id}
                                    depth={depth + 1}
                                    nodes={nodes}
                                    expanded={expanded}
                                    activeFileId={activeFileId}
                                    entryFileId={entryFileId}
                                    isSql={isSql}
                                    filterLower={filterLower}
                                    nodeMatchesFilter={nodeMatchesFilter}
                                    folderHasMatch={folderHasMatch}
                                    inlineEdit={inlineEdit}
                                    setInlineEdit={setInlineEdit}
                                    openFile={openFile}
                                    openFileInSplit={openFileInSplit}
                                    toggleFolder={toggleFolder}
                                    startNewFile={startNewFile}
                                    startNewFolder={startNewFolder}
                                    startRename={startRename}
                                    setEntry={setEntry}
                                    allowSetEntry={allowSetEntry}
                                        allowRecoverableFolderTrash={allowRecoverableFolderTrash}
                                    requestDelete={requestDelete}
                                    getFileReplacementAction={getFileReplacementAction}
                                    onDownloadNode={onDownloadNode}
                                    moveNode={moveNode}
                                    commitInlineEdit={commitInlineEdit}
                    pendingAction={pendingAction}
                    pendingActionPath={pendingActionPath}
                                    cancelInlineEdit={cancelInlineEdit}
                                    openContextMenu={openContextMenu}
                                    dragState={dragState}
                                    policy={policy}
                                    touchState={touchState}
                                />
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </div>
    );
}

export default function ExplorerTree(props: {
    nodes: FSNode[];
    expanded: Set<NodeId>;
    activeFileId: NodeId;
    entryFileId: NodeId;
    isSql?: boolean;

    filter: string;
    inlineEdit: InlineEdit;
    setInlineEdit: React.Dispatch<React.SetStateAction<InlineEdit>>;

    openFile: (id: NodeId) => void;
    openFileInSplit?: (id: NodeId, placement: EditorSplitPlacement) => void;
    toggleFolder: (id: NodeId) => void;

    startNewFile: (parentId: NodeId | null) => void;
    startNewFolder: (parentId: NodeId | null) => void;
    startRename: (id: NodeId) => void;

    setEntry: (id: NodeId) => void;
    requestDelete: (id: NodeId) => void;
    getFileReplacementAction?: import("../ide/types").FullIDEProps["getFileReplacementAction"];
    onDownloadNode?: (path:string,kind:"file"|"folder") => void;
    moveNode: (id: NodeId, parentId: NodeId | null) => void;
    allowSetEntry?: boolean;
    allowRecoverableFolderTrash?: boolean;

    commitInlineEdit: () => void;
    cancelInlineEdit: () => void;
    pendingAction?: string | null;
    pendingActionPath?: string | null;
    policy: IdeWorkspacePolicy;

}) {
    const t = useTranslations("ide.explorer.tree");
    const {
        nodes,
        expanded,
        activeFileId,
        entryFileId,
        isSql = false,
        filter,
        inlineEdit,
        setInlineEdit,
        openFile,
        openFileInSplit,
        toggleFolder,
        startNewFile,
        startNewFolder,
        startRename,
        setEntry,
        requestDelete,
        getFileReplacementAction,
        onDownloadNode,
        moveNode,
        allowSetEntry = true,
        allowRecoverableFolderTrash = false,
        commitInlineEdit,
        cancelInlineEdit,
        pendingAction,
        pendingActionPath,
        policy
    } = props;

    const filterLower = filter.trim().toLowerCase();

    const nodeMatchesFilter = useMemo(
        () => nodeMatchesFilterFactory(nodes, filterLower),
        [nodes, filterLower],
    );

    const folderHasMatch = useMemo(
        () => folderHasMatchFactory(nodes, nodeMatchesFilter),
        [nodes, nodeMatchesFilter],
    );

    const [contextMenu, setContextMenu] = useState<{
        open: boolean;
        x: number;
        y: number;
        actions: MenuAction[];
    }>({
        open: false,
        x: 0,
        y: 0,
        actions: [],
    });

    const [draggingId, setDraggingId] = useState<NodeId | null>(null);
    const [dropParentId, setDropParentId] = useState<NodeId | null>(null);

    const hoverExpandTimerRef = useRef<number | null>(null);
    const hoverExpandTargetRef = useRef<NodeId | null>(null);

    const [isTouchLike, setIsTouchLike] = useState(false);
    const [pendingMoveId, setPendingMoveId] = useState<NodeId | null>(null);

    useEffect(() => {
        if (typeof window === "undefined" || !window.matchMedia) return;

        const coarseMq = window.matchMedia("(pointer: coarse)");
        const narrowMq = window.matchMedia("(max-width: 767px)");

        const update = () => {
            setIsTouchLike(coarseMq.matches || narrowMq.matches);
        };

        update();

        const add = (mq: MediaQueryList, fn: () => void) => {
            if (typeof mq.addEventListener === "function") mq.addEventListener("change", fn);
            else mq.addListener(fn);
        };

        const remove = (mq: MediaQueryList, fn: () => void) => {
            if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", fn);
            else mq.removeListener(fn);
        };

        add(coarseMq, update);
        add(narrowMq, update);

        return () => {
            remove(coarseMq, update);
            remove(narrowMq, update);
        };
    }, []);

    const clearAutoExpand = useCallback((folderId?: NodeId) => {
        if (
            folderId != null &&
            hoverExpandTargetRef.current != null &&
            hoverExpandTargetRef.current !== folderId
        ) {
            return;
        }

        if (hoverExpandTimerRef.current != null) {
            window.clearTimeout(hoverExpandTimerRef.current);
            hoverExpandTimerRef.current = null;
        }

        hoverExpandTargetRef.current = null;
    }, []);

    const scheduleAutoExpand = useCallback(
        (folderId: NodeId, isOpen: boolean) => {
            if (isOpen) {
                clearAutoExpand(folderId);
                return;
            }

            if (hoverExpandTargetRef.current === folderId && hoverExpandTimerRef.current != null) {
                return;
            }

            clearAutoExpand();

            hoverExpandTargetRef.current = folderId;
            hoverExpandTimerRef.current = window.setTimeout(() => {
                toggleFolder(folderId);
                hoverExpandTimerRef.current = null;
                hoverExpandTargetRef.current = null;
            }, 500);
        },
        [toggleFolder, clearAutoExpand],
    );

    useEffect(() => {
        return () => clearAutoExpand();
    }, [clearAutoExpand]);

    const finishMove = useCallback(
        (targetParentId: NodeId | null) => {
            if (pendingMoveId == null) return;

            if (
                !canMoveInto({
                    nodes,
                    sourceId: pendingMoveId,
                    targetParentId,
                })
            ) {
                return;
            }

            moveNode(pendingMoveId, targetParentId);
            setPendingMoveId(null);
        },
        [pendingMoveId, nodes, moveNode],
    );

    const openContextMenu = useCallback(
        (e: React.MouseEvent, actions: MenuAction[]) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
                open: true,
                x: e.clientX,
                y: e.clientY,
                actions,
            });
        },
        [],
    );
    const rootActions: MenuAction[] = useMemo(
        () => [
            ...(policy.canCreateFiles
                ? [
                    {
                        label: t("newFile"),
                        onClick: () => startNewFile(null),
                        icon: <IconPlus className="h-4 w-4" />,
                    },
                ]
                : []),
            ...(policy.canCreateFolders
                ? [
                    {
                        label: t("newFolder"),
                        onClick: () => startNewFolder(null),
                        icon: <IconFolder className="h-4 w-4" />,
                    },
                ]
                : []),
        ],
        [policy, startNewFile, startNewFolder, t],
    );
    const canDropToRoot =
        policy.canMoveNodes &&
        draggingId != null &&
        canMoveInto({
            nodes,
            sourceId: draggingId,
            targetParentId: null,
        });

    const movingNode = pendingMoveId
        ? nodes.find((n) => n.id === pendingMoveId) ?? null
        : null;

    return (
        <>
            {pendingMoveId != null ? (
                <div className="mb-2 rounded-md border border-sky-300/30 bg-sky-50/80 p-3 dark:border-sky-300/20 dark:bg-sky-400/10">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                            <div className="text-sm font-medium text-sky-950 dark:text-white/90">
                                {t("moveItem", { name: movingNode?.name ?? t("moveFallback") })}
                            </div>
                            <div className="mt-1 text-[11px] font-medium text-sky-800/80 dark:text-white/60">
                                {t("moveHint")}
                            </div>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                            <button
                                type="button"
                                onClick={() => finishMove(null)}
                                className="inline-flex h-8 items-center justify-center rounded-md border border-sky-300/30 bg-white px-2.5 text-[11px] font-medium text-sky-900 transition-colors hover:bg-sky-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-white/85 dark:hover:bg-white/[0.08]"
                            >
                                {t("moveToRoot")}
                            </button>

                            <button
                                type="button"
                                onClick={() => setPendingMoveId(null)}
                                className="inline-flex h-8 items-center justify-center rounded-md px-2.5 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-white/65 dark:hover:bg-white/[0.06] dark:hover:text-white/90"
                            >
                                {t("cancel")}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}

            <div
                onContextMenu={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("[data-tree-node-row='true']")) return;
                    if (!rootActions.length) return;
                    openContextMenu(e, rootActions);
                }}
                onDragOver={(e) => {
                    if (!canDropToRoot) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setDropParentId(null);
                }}
                onDrop={(e) => {
                    if (!canDropToRoot || draggingId == null) return;
                    e.preventDefault();
                    moveNode(draggingId, null);
                    setDraggingId(null);
                    setDropParentId(null);
                    clearAutoExpand();
                }}
                className={cn(
                    "min-h-full rounded-xl transition",
                    canDropToRoot &&
                    dropParentId === null &&
                    "bg-emerald-50/70 ring-1 ring-emerald-300 dark:bg-emerald-400/10 dark:ring-emerald-300/40",
                )}
            >
                <Tree
                    parentId={null}
                    depth={0}
                    nodes={nodes}
                    policy={policy}
                    expanded={expanded}
                    activeFileId={activeFileId}
                    entryFileId={entryFileId}
                    isSql={isSql}
                    filterLower={filterLower}
                    nodeMatchesFilter={nodeMatchesFilter}
                    folderHasMatch={folderHasMatch}
                    inlineEdit={inlineEdit}
                    setInlineEdit={setInlineEdit}
                    openFile={openFile}
                    openFileInSplit={openFileInSplit}
                    toggleFolder={toggleFolder}
                    startNewFile={startNewFile}
                    startNewFolder={startNewFolder}
                    startRename={startRename}
                    setEntry={setEntry}
                    allowSetEntry={allowSetEntry}
                                        allowRecoverableFolderTrash={allowRecoverableFolderTrash}
                    requestDelete={requestDelete}
                    getFileReplacementAction={getFileReplacementAction}
                    onDownloadNode={onDownloadNode}
                    moveNode={moveNode}
                    commitInlineEdit={commitInlineEdit}
                    pendingAction={pendingAction}
                    pendingActionPath={pendingActionPath}
                    cancelInlineEdit={cancelInlineEdit}
                    openContextMenu={openContextMenu}
                    dragState={{
                        draggingId,
                        dropParentId,
                        setDraggingId,
                        setDropParentId,
                        scheduleAutoExpand,
                        clearAutoExpand,
                    }}
                    touchState={{
                        isTouchLike,
                        pendingMoveId,
                        setPendingMoveId,
                        finishMove,
                    }}
                />
            </div>

            <NodeMenu
                trigger="none"
                open={contextMenu.open}
                onOpenChange={(next) => {
                    if (!next) {
                        setContextMenu((s) => ({ ...s, open: false }));
                    }
                }}
                anchorPoint={
                    contextMenu.open
                        ? { x: contextMenu.x, y: contextMenu.y }
                        : null
                }
                actions={contextMenu.actions}
            />
        </>
    );
}
