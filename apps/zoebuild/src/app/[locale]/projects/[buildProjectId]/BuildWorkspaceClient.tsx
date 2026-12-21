"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";

import FullIDE from "@zoeskoul/learner-workspace/fullide/FullIDE";
import { PersistentReactPreviewSlot } from "@/components/builder/PersistentReactPreviewHost";
import { hasUnsavedZoeWorkspaceSource } from "@/lib/build/zoeWorkspaceSourceDirty";
import {useZoeProjectMediaExplorer} from "@/components/builder/useZoeProjectMediaExplorer";
import {useNativeStorageCapacity} from "@/lib/billing/useNativeStorageCapacity";
import {nativeStorageWarning} from "@/lib/billing/nativeStorageDisplay";
import actionStyles from "./ZoeAssistantActions.module.css";
import ProjectImageReplacementPopup from "@/components/builder/ProjectImageReplacementPopup";
import {ZoeFileAction} from "@/components/builder/ZoeFileAction";
import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";

function selectedTextFile(workspace:WorkspaceStateV2){
  const node=workspace.nodes.find(n=>n.id===workspace.activeFileId);
  return node?.kind==="file"&&!node.binary&&resolveWorkspaceFileCapability(node.name)?.storage==="text"?node.id:null;
}

export type BuildWorkspaceShellProject = Readonly<{
  buildProjectId: string;
  codeProjectId: string;
  title: string;
  description: string | null;
  status: string;
  stackId: string | null;
  sourceVersion: number;
  language: WorkspaceStateV2["language"];
  workspace: WorkspaceStateV2;
}>;

type SaveState =
  | { kind: "idle"; message: string | null }
  | { kind: "saving"; message: string | null }
  | { kind: "saved"; message: string }
  | { kind: "error"; message: string; capacityRequired?: boolean };

export default function BuildWorkspaceClient({
  project,
  locale,
  onWorkspaceSnapshot,
  onWorkspaceViewChange,
  onSourceVersionChange,
  onDirtyChange,
  remoteWebPreview,
  remotePreviewActive,
  replacementBlocked=false,
  onManageStorage,
}: {
  project: BuildWorkspaceShellProject;
  locale: string;
  onWorkspaceSnapshot?: (workspace: WorkspaceStateV2) => void;
  onWorkspaceViewChange?: (workspace: WorkspaceStateV2) => void;
  onSourceVersionChange?: (sourceVersion: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  remoteWebPreview: RemoteWebPreviewDescriptor;
  remotePreviewActive: boolean;
  replacementBlocked?: boolean;
  onManageStorage?:()=>void;
}) {
  const latestWorkspaceRef = useRef<WorkspaceStateV2>(project.workspace);
  const savedWorkspaceRef = useRef<WorkspaceStateV2>(project.workspace);
  const editRevisionRef = useRef(0);
  const clientInstanceIdRef = useRef<string | null>(null);

  const [sourceVersion, setSourceVersion] = useState(project.sourceVersion);
  const [dirty, setDirty] = useState(false);
  const [selectedImageNode,setSelectedImageNode]=useState<string|null>(()=>{const node=project.workspace.nodes.find(n=>n.id===project.workspace.activeFileId);return node?.kind==="file"&&node.binary?.mimeType.startsWith("image/")?node.id:null;});
  const [replacementNode,setReplacementNode]=useState<string|null>(null);
  const [selectedTextNode,setSelectedTextNode]=useState(()=>selectedTextFile(project.workspace));
  const selectedTextNodeRef=useRef(selectedTextNode);
  const replaceInputRef=useRef<HTMLInputElement>(null);
  const replacementSelectionRef=useRef<{nodeId:string;workspace:WorkspaceStateV2}|null>(null);
  const [saveState, setSaveState] = useState<SaveState>({
    kind: "idle",
    message: null,
  });

  const textReplacementBlockedRef=useRef(replacementBlocked||dirty||saveState.kind==="saving");
  useLayoutEffect(()=>{textReplacementBlockedRef.current=replacementBlocked||dirty||saveState.kind==="saving";},[replacementBlocked,dirty,saveState.kind]);

  const capacityBlocked = saveState.kind === "error" && saveState.capacityRequired === true;
  const {snapshot:storageCapacity}=useNativeStorageCapacity(`${sourceVersion}:${capacityBlocked}`);
  const storageWarning=nativeStorageWarning(storageCapacity);

  useEffect(() => {
    onSourceVersionChange?.(sourceVersion);
  }, [onSourceVersionChange, sourceVersion]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const handleWorkspaceChange = useCallback(
    (
      workspace: WorkspaceStateV2 | null,
      meta?: { origin?: "user" | "sync" | "programmatic" },
    ) => {
      if (!workspace) return;
      onWorkspaceViewChange?.(workspace);
      const active=workspace.nodes.find(node=>node.id===workspace.activeFileId);
      setSelectedImageNode(active?.kind==="file"&&active.binary?.mimeType.startsWith("image/")?active.id:null);
      selectedTextNodeRef.current=selectedTextFile(workspace);
      setSelectedTextNode(selectedTextNodeRef.current);
      if (meta?.origin !== "user") return;

      const previous = latestWorkspaceRef.current;
      latestWorkspaceRef.current = workspace;
      // FullIDE emits user-origin metadata events too. Only source differences
      // count as unsaved edits or require a live-preview synchronization.
      if (!hasUnsavedZoeWorkspaceSource(previous, workspace)) return;
      onWorkspaceSnapshot?.(workspace);
      editRevisionRef.current += 1;
      const nextDirty = hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, workspace);
      onDirtyChange?.(nextDirty);
      setDirty(nextDirty);
      setSaveState({ kind: "idle", message: null });
    },
    [onWorkspaceSnapshot, onWorkspaceViewChange, onDirtyChange],
  );

  // FullIDE receives a read-only *projection* of R2 media. Every event sent
  // into source save / Runner is stripped back to canonical application files.
  const mediaExplorer = useZoeProjectMediaExplorer({
    buildProjectId:project.buildProjectId,
    sourceWorkspaceRef:latestWorkspaceRef,
    onCanonicalWorkspaceChange:handleWorkspaceChange,
  });

  const saveSource = useCallback(async () => {
    if (!dirty || saveState.kind === "saving") return;

    const workspace = latestWorkspaceRef.current;
    const savingRevision = editRevisionRef.current;
    const baseVersion = sourceVersion;

    setSaveState({ kind: "saving", message: null });

    try {
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(project.buildProjectId)}/source`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseVersion,
            workspace,
            clientInstanceId:
              clientInstanceIdRef.current ??
              (clientInstanceIdRef.current = crypto.randomUUID()),
            clientDraftUpdatedAt: new Date().toISOString(),
          }),
        },
      );

      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            code?: string;
            message?: string;
            shortfall?: string;
            source?: {
              sourceVersion?: number;
            };
            conflict?: {
              serverVersion?: number;
            };
          }
        | null;

      if (payload?.code === "RESOURCE_CAPACITY_REQUIRED") {
        const missing = typeof payload.shortfall === "string" && /^[1-9][0-9]*$/.test(payload.shortfall)
          ? ` At least ${BigInt(payload.shortfall).toLocaleString("en-US")} more bytes are required.` : "";
        setSaveState({kind:"error",capacityRequired:true,
          message:`Native file storage capacity reached.${missing} Your unsaved edits remain in the editor. Review account storage in Manage before retrying.`});
        return;
      }

      if (response.status === 409) {
        const serverVersion = payload?.conflict?.serverVersion;
        setSaveState({
          kind: "error",
          message:
            typeof serverVersion === "number"
              ? `A newer source version (${serverVersion}) exists. Reload the project before saving again.`
              : "A newer source version exists. Reload the project before saving again.",
        });
        return;
      }

      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.message || "Source could not be saved.");
      }

      const nextVersion = payload.source?.sourceVersion;
      if (typeof nextVersion !== "number" || !Number.isInteger(nextVersion)) {
        throw new Error("The server returned an invalid source version.");
      }

      // Advance the saved-source baseline to the exact workspace submitted,
      // not to a later user edit that arrived while PATCH was in flight.
      savedWorkspaceRef.current = workspace;
      setSourceVersion(nextVersion);

      if (editRevisionRef.current === savingRevision) {
        setDirty(false);
        setSaveState({
          kind: "saved",
          message: `Saved as source v${nextVersion}.`,
        });
      } else {
        const newerChangesRemain = hasUnsavedZoeWorkspaceSource(
          workspace, latestWorkspaceRef.current,
        );
        setDirty(newerChangesRemain);
        setSaveState(newerChangesRemain
          ? { kind: "idle", message: `Source v${nextVersion} saved. Newer local edits remain unsaved.` }
          : { kind: "saved", message: `Saved as source v${nextVersion}.` });
      }
    } catch (error) {
      setSaveState({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Source could not be saved.",
      });
    }
  }, [dirty, project.buildProjectId, saveState.kind, sourceVersion]);

  const getSavedProjectDownloadWorkspace = useCallback(() => {
    if (sourceVersion < 1 || dirty || saveState.kind === "saving" || saveState.kind === "error" ||
        replacementBlocked || hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, latestWorkspaceRef.current)) {
      throw new Error("Save the current project revision and finish pending changes before downloading.");
    }
    return savedWorkspaceRef.current;
  }, [sourceVersion, dirty, saveState.kind, replacementBlocked]);

  return (
    <div className="zb-code-workspace">
      <div className="zb-code-savebar">
        <span className="zb-code-savebar-status">
          {sourceVersion===0?"Initial workspace — no saved revision":dirty
            ? `Unsaved changes · source v${sourceVersion}`
            : `Source v${sourceVersion}`}
        </span>


        {selectedImageNode&&sourceVersion>0?<ZoeFileAction label="Replace selected image" icon="replace" disabled={replacementBlocked||dirty||saveState.kind==="saving"} onClick={()=>setReplacementNode(selectedImageNode)}>Replace</ZoeFileAction>:null}
        {selectedTextNode&&sourceVersion>0?<ZoeFileAction label="Replace selected source file" icon="replace" disabled={replacementBlocked||dirty||saveState.kind==="saving"} onClick={()=>{
          if(textReplacementBlockedRef.current||selectedTextNodeRef.current!==selectedTextNode)return;
          replacementSelectionRef.current={nodeId:selectedTextNode,workspace:latestWorkspaceRef.current};
          replaceInputRef.current?.click();
        }}>Replace</ZoeFileAction>:null}
        <input ref={replaceInputRef} type="file" hidden aria-label="Choose replacement source file" onChange={event=>{
          const file=event.currentTarget.files?.[0],selection=replacementSelectionRef.current;
          event.currentTarget.value="";replacementSelectionRef.current=null;
          if(file&&selection)void mediaExplorer.replaceTextFile(file,selection.nodeId,selection.workspace,()=>!textReplacementBlockedRef.current&&selectedTextNodeRef.current===selection.nodeId);
        }}/>
        <button
          type="button"
          onClick={() => void saveSource()}
          disabled={!dirty || saveState.kind === "saving"}
          className={`zb-code-savebar-button ${actionStyles.primary}`}
        >
          {saveState.kind === "saving"
            ? "Saving..."
            : dirty
              ? "Save"
              : "Saved"}
        </button>
      </div>


      {replacementNode?<ProjectImageReplacementPopup key={replacementNode} projectId={project.buildProjectId} selection={{nodeId:replacementNode,baseVersion:sourceVersion}} blocked={replacementBlocked||dirty||saveState.kind==="saving"} onDismiss={()=>setReplacementNode(null)}/>:null}
      {mediaExplorer.status ? (
        <div role="status" className="zb-code-save-message">{mediaExplorer.status}</div>
      ) : null}

      {storageWarning && !capacityBlocked ? (
        <div role="status" className="zb-code-save-message">
          {storageWarning}{" "}<button type="button" className="underline" onClick={onManageStorage}>Manage storage</button>
        </div>
      ) : null}

      {saveState.message ? (
        <div
          role={saveState.kind === "error" ? "alert" : "status"}
          className="zb-code-save-message"
        >
          {saveState.message}
          {saveState.kind === "error" && saveState.capacityRequired && <>
            {" "}<button type="button" className="underline" onClick={onManageStorage}>Manage storage</button>
          </>}
        </div>
      ) : null}

      <div className="zb-code-fullide">
        <FullIDE
                title={project.title}
                language={project.language}
                access={{
                  hasUser: true,
                  canUseMultiFile: true,
                  canSaveCloud: false,
                  canCreateProjects: false,
                }}
                initialProjectId={null}
                projectTitle={project.title}
                projectDescription={project.description}
                initialWorkspace={project.workspace}
                getSavedProjectDownloadWorkspace={getSavedProjectDownloadWorkspace}
                externalWorkspace={mediaExplorer.externalWorkspace}
                externalWorkspaceRevision={mediaExplorer.externalWorkspaceRevision}
                onWorkspaceChange={mediaExplorer.onWorkspaceChange}
                remoteWebPreview={remoteWebPreview}
                webPreviewSessionKey={project.buildProjectId}
                remoteWebPreviewSurface={
                  <PersistentReactPreviewSlot
                    buildProjectId={project.buildProjectId}
                    slotId="code-preview"
                    preview={remoteWebPreview}
                    active={remotePreviewActive}
                  />
                }
                draftStorageMode="off"
                fullHeight
                showTopLanguageButtons={false}
                storageKey={`zoeskoul.build.${project.buildProjectId}.workspace`}
                servicePreset="workspace"
                services={{
                  chrome: {
                    showHeader: false,
                    showBackButton: false,
                    showLessonLink: false,
                    showActivePath: false,
                    showStatus: false,
                    showTopLanguageButtons: false
                  },
                  explorer: {
                    showActions: true,
                    showHistoryControls: false,
                    showFooter: false,
                    showStdin: false,
                    fileActions: {
                      enabled: true,
                      createFile: true,
                      createFolder: true,
                      rename: true,
                      delete: true,
                      dragDrop: true,
                    },
                  },
                  runner: {
                    allowRun: false,
                    showTerminal: true,
                    showTerminalDockToggle: true,
                    initialTerminalDock: "right",
                    showOpenTerminalButton: false,
                    showRestartTerminalButton: false,
                    showSqlDialectPicker: false,
                    enableWorkspaceTerminal: false,
                  },
                  projects: {
                    showProjectSwitcher: false,
                    showCloudProjects: false,
                    showSaveControls: false,
                    showSaveAs: false,
                  },
                }}
              />
      </div>
    </div>
  );
}
