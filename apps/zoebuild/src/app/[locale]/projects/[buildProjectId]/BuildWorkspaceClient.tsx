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
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {replacementMediaKind} from "@/lib/build/managedImageReplacementCommand";
import {savedSourceMediaUrls} from "@/lib/build/sourceMediaDelivery";
import {encodeRetainedBinarySource} from "@/lib/build/retainedBinarySourceTransport";
import {reconcileSubmittedSource} from "@/lib/build/reconcileSubmittedSource";
import {requestSavedSourceDownload} from "@/lib/build/requestSavedSourceDownload";
import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";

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
  fileOpenRequest,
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
  fileOpenRequest?:Readonly<{nodeId:string;requestId:string}>;
}) {
  const latestWorkspaceRef = useRef<WorkspaceStateV2>(project.workspace);
  const savedWorkspaceRef = useRef<WorkspaceStateV2>(project.workspace);
  const editRevisionRef = useRef(0);
  const clientInstanceIdRef = useRef<string | null>(null);

  const [sourceVersion, setSourceVersion] = useState(project.sourceVersion);
  const [dirty, setDirty] = useState(false);
  const [replacementNode,setReplacementNode]=useState<{nodeId:string;baseVersion:number}|null>(null);
  const replaceInputRef=useRef<HTMLInputElement>(null);
  const replacementSelectionRef=useRef<{nodeId:string;workspace:WorkspaceStateV2;baseVersion:number}|null>(null);
  const saveInFlightRef=useRef(false);
  const aliveRef=useRef(true);
  useEffect(()=>{aliveRef.current=true;return ()=>{aliveRef.current=false;};},[]);
  const [saveState, setSaveState] = useState<SaveState>({
    kind: "idle",
    message: null,
  });

  const replacementStateRef=useRef({blocked:replacementBlocked||dirty,version:sourceVersion});
  useLayoutEffect(()=>{replacementStateRef.current={blocked:replacementBlocked||dirty||saveState.kind==="saving",version:sourceVersion};},[replacementBlocked,dirty,saveState.kind,sourceVersion]);
  const replacementAllowed=(version:number)=>aliveRef.current&&!saveInFlightRef.current&&!replacementStateRef.current.blocked&&replacementStateRef.current.version===version&&
    !hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current,latestWorkspaceRef.current);

  const capacityBlocked = saveState.kind === "error" && saveState.capacityRequired === true;
  const {snapshot:storageCapacity}=useNativeStorageCapacity(`${sourceVersion}:${capacityBlocked}`);
  const storageWarning=nativeStorageWarning(storageCapacity);

  useEffect(() => {
    onSourceVersionChange?.(sourceVersion);
  }, [onSourceVersionChange, sourceVersion]);

  useEffect(() => {
    onDirtyChange?.(dirty||saveState.kind==="saving");
  }, [dirty, saveState.kind, onDirtyChange]);

  const handleWorkspaceChange = useCallback(
    (
      workspace: WorkspaceStateV2 | null,
      meta?: { origin?: "user" | "sync" | "programmatic" },
    ) => {
      if (!workspace) return;
      onWorkspaceViewChange?.(workspace);
      if (meta?.origin !== "user") return;

      const previous = latestWorkspaceRef.current;
      latestWorkspaceRef.current = workspace;
      // FullIDE emits user-origin metadata events too. Only source differences
      // count as unsaved edits or require a live-preview synchronization.
      if (!hasUnsavedZoeWorkspaceSource(previous, workspace)) return;
      onWorkspaceSnapshot?.(workspace);
      editRevisionRef.current += 1;
      const nextDirty = hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, workspace);
      onDirtyChange?.(nextDirty||saveInFlightRef.current);
      setDirty(nextDirty);
      if(!saveInFlightRef.current)setSaveState({ kind: "idle", message: null });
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
    if (!dirty || saveInFlightRef.current || saveState.kind === "saving") return;
    saveInFlightRef.current=true;

    const workspace = latestWorkspaceRef.current;
    const savingRevision = editRevisionRef.current;
    const baseVersion = sourceVersion;

    setSaveState({ kind: "saving", message: null });

    let outcomeMayHaveCommitted=true;
    const acknowledge=(nextVersion:number)=>{
      if(!aliveRef.current)return;
      savedWorkspaceRef.current=workspace;
      setSourceVersion(nextVersion);
      const newerChangesRemain=editRevisionRef.current!==savingRevision&&hasUnsavedZoeWorkspaceSource(workspace,latestWorkspaceRef.current);
      setDirty(newerChangesRemain);
      setSaveState(newerChangesRemain?{kind:"idle",message:`Source v${nextVersion} saved. Newer local edits remain unsaved.`}:{kind:"saved",message:`Saved as source v${nextVersion}.`});
    };
    try {
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(project.buildProjectId)}/source`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseVersion,
            ...encodeRetainedBinarySource(workspace,savedWorkspaceRef.current),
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

      outcomeMayHaveCommitted=response.status>=500||response.status===409||response.ok;
      if (payload?.code === "RESOURCE_CAPACITY_REQUIRED") {
        const missing = typeof payload.shortfall === "string" && /^[1-9][0-9]*$/.test(payload.shortfall)
          ? ` At least ${BigInt(payload.shortfall).toLocaleString("en-US")} more bytes are required.` : "";
        setSaveState({kind:"error",capacityRequired:true,
          message:`Native file storage capacity reached.${missing} Your unsaved edits remain in the editor. Review account storage in Manage before retrying.`});
        return;
      }

      if (response.status === 409) throw new Error(typeof payload?.conflict?.serverVersion==="number" ? `A newer source version (${payload.conflict.serverVersion}) exists.` : "A newer source version exists.");

      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.message || "Source could not be saved.");
      }

      const nextVersion = payload.source?.sourceVersion;
      if (typeof nextVersion !== "number" || !Number.isSafeInteger(nextVersion) || nextVersion<baseVersion || nextVersion>baseVersion+1) {
        throw new Error("The server returned an invalid source version.");
      }
      acknowledge(nextVersion);
    } catch (error) {
      // A 502/reset may occur after the transaction commits. Read once; never
      // replay PATCH or adopt a different source over unsaved editor changes.
      if(outcomeMayHaveCommitted){
        try{
          const result=await reconcileSubmittedSource({buildProjectId:project.buildProjectId,codeProjectId:project.codeProjectId,baseVersion,submitted:workspace});
          if(!aliveRef.current)return;
          if(result.kind==="confirmed"){acknowledge(result.sourceVersion);return;}
          setSaveState({kind:"error",message:result.kind==="conflict"?`A newer source version (${result.sourceVersion}) exists. Your local edits are preserved; reload after copying them.`:"Save was not confirmed. Your local edits are preserved. You may retry."});
          return;
        }catch{if(aliveRef.current)setSaveState({kind:"error",message:"Save outcome unknown. Your local edits are preserved. Verify the saved revision before retrying."});return;}
      }
      if(aliveRef.current)setSaveState({kind:"error",message:error instanceof Error?error.message:"Source could not be saved."});
    } finally { saveInFlightRef.current=false; }
  }, [dirty, project.buildProjectId, project.codeProjectId, saveState.kind, sourceVersion]);

  const replacementSnapshot=latestWorkspaceRef.current;
  const replacementNodes=new Map(replacementSnapshot.nodes.map(node=>[node.id,node]));
  const getFileReplacementAction=(nodeId:string)=>{
    if(sourceVersion<1||replacementBlocked||dirty||saveState.kind==="saving")return undefined;
    const snapshot=replacementSnapshot,node=replacementNodes.get(nodeId);
    if(node?.kind!=="file")return undefined;
    const binary=!!node.binary;
    if(binary?(!pathOf(snapshot.nodes,nodeId).startsWith("public/")||!replacementMediaKind(node.binary!.mimeType)):resolveWorkspaceFileCapability(node.name)?.storage!=="text")return undefined;
    return ()=>{
      if(!replacementAllowed(sourceVersion)||latestWorkspaceRef.current!==snapshot)return;
      if(binary)setReplacementNode({nodeId,baseVersion:sourceVersion});
      else{replacementSelectionRef.current={nodeId,workspace:snapshot,baseVersion:sourceVersion};replaceInputRef.current?.click();}
    };
  };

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


      <input ref={replaceInputRef} type="file" hidden aria-label="Choose replacement source file" onChange={event=>{
          const file=event.currentTarget.files?.[0],selection=replacementSelectionRef.current;
          event.currentTarget.value="";replacementSelectionRef.current=null;
          if(file&&selection)void mediaExplorer.replaceTextFile(file,selection.nodeId,selection.workspace,()=>replacementAllowed(selection.baseVersion));
        }}/>
      {replacementNode?<ProjectImageReplacementPopup key={`${replacementNode.nodeId}:${replacementNode.baseVersion}`} projectId={project.buildProjectId} selection={replacementNode} blocked={replacementBlocked||dirty||saveState.kind==="saving"||sourceVersion!==replacementNode.baseVersion} onDismiss={()=>setReplacementNode(null)}/>:null}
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
                downloadSavedSourceSelection={selection=>{getSavedProjectDownloadWorkspace();requestSavedSourceDownload(project.buildProjectId,sourceVersion,selection.kind==="project"?{kind:"project"}:selection);}}
                getFileReplacementAction={getFileReplacementAction}
                getSavedBinaryFileDelivery={file=>savedSourceMediaUrls(project.buildProjectId,sourceVersion,file,savedWorkspaceRef.current)}
                fileOpenRequest={fileOpenRequest}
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
