"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";

import FullIDE from "@zoeskoul/learner-workspace/fullide/FullIDE";
import { PersistentReactPreviewSlot } from "@/components/builder/PersistentReactPreviewHost";
import { hasUnsavedZoeWorkspaceSource } from "@/lib/build/zoeWorkspaceSourceDirty";
import {useZoeProjectMediaExplorer} from "@/components/builder/useZoeProjectMediaExplorer";
import {useNativeStorageCapacity} from "@/lib/billing/useNativeStorageCapacity";
import {nativeStorageWarning} from "@/lib/billing/nativeStorageDisplay";
import actionStyles from "./ZoeAssistantActions.module.css";
import ProjectImageReplacementPopup,{ProjectImageReplacementActivity} from "@/components/builder/ProjectImageReplacementPopup";
import {firstInvalidImportedJson} from "@zoeskoul/build-executor-contracts";
import {createWorkspacePathResolver,pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {replacementMediaKind} from "@/lib/build/managedImageReplacementCommand";
import {savedSourceMediaUrls} from "@/lib/build/sourceMediaDelivery";
import {encodeRetainedBinarySource,type RetainedBinarySourcePayload} from "@/lib/build/retainedBinarySourceTransport";
import {assertEditorReferenceWorkspace,encodeEditorReferenceDraft,acknowledgeEditorReferenceDraft,EDITOR_REFERENCE_WORKSPACE_FORMAT,type EditorReferenceWorkspace} from "@/lib/build/editorReferenceWorkspace";
import {workspaceFileBinaryMetadata} from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import {reconcileSubmittedSource} from "@/lib/build/reconcileSubmittedSource";
import {requestSavedSourceDownload} from "@/lib/build/requestSavedSourceDownload";
import {mutateApplicationAssets,type ApplyApplicationAssetMutation} from "@/lib/build/applicationAssetMutation";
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
  editorReferences?:EditorReferenceWorkspace["references"];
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
  previewResolutionTarget,
  replacementBlocked=false,
  onManageStorage,
  fileOpenRequest,
  applicationAssetMutationRef,
  importRequest,
}: {
  project: BuildWorkspaceShellProject;
  locale: string;
  onWorkspaceSnapshot?: (workspace: WorkspaceStateV2) => void;
  onWorkspaceViewChange?: (workspace: WorkspaceStateV2) => void;
  onSourceVersionChange?: (sourceVersion: number) => void;
  onDirtyChange?: (dirty: boolean) => void;
  remoteWebPreview: RemoteWebPreviewDescriptor;
  remotePreviewActive: boolean;
  previewResolutionTarget?: HTMLDivElement | null;
  replacementBlocked?: boolean;
  onManageStorage?:()=>void;
  fileOpenRequest?:Readonly<{nodeId:string;requestId:string}>;
  importRequest?:CustomEvent;
  applicationAssetMutationRef?:{current:ApplyApplicationAssetMutation|null};
}) {
  const [referenceBase,setReferenceBase]=useState<EditorReferenceWorkspace|undefined>(()=>{
    if(!project.editorReferences)return undefined;
    const value:EditorReferenceWorkspace={format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion:project.sourceVersion,workspace:project.workspace,references:project.editorReferences};
    assertEditorReferenceWorkspace(value);return value;
  });
  const referenceBaseRef=useRef(referenceBase);
  const binaryReferences=useMemo(()=>referenceBase?new Map(referenceBase.references.map(ref=>[ref.nodeId,ref])):undefined,[referenceBase]);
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
    !hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current,latestWorkspaceRef.current,binaryReferences);

  const capacityBlocked = saveState.kind === "error" && saveState.capacityRequired === true;
  const {snapshot:storageCapacity}=useNativeStorageCapacity(`${sourceVersion}:${capacityBlocked}`,remotePreviewActive);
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
      if (!hasUnsavedZoeWorkspaceSource(previous, workspace,binaryReferences)) return;
      onWorkspaceSnapshot?.(workspace);
      editRevisionRef.current += 1;
      const nextDirty = hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, workspace,binaryReferences);
      onDirtyChange?.(nextDirty||saveInFlightRef.current);
      setDirty(nextDirty);
      if(!saveInFlightRef.current)setSaveState({ kind: "idle", message: null });
    },
    [onWorkspaceSnapshot, onWorkspaceViewChange, onDirtyChange,binaryReferences],
  );

  // FullIDE receives a read-only *projection* of R2 media. Every event sent
  // into source save / Runner is stripped back to canonical application files.
  const mediaExplorer = useZoeProjectMediaExplorer({
    buildProjectId:project.buildProjectId,
    sourceWorkspaceRef:latestWorkspaceRef,
    onCanonicalWorkspaceChange:handleWorkspaceChange,
    binaryReferences,importRequest,
  });

  const saveSource = useCallback(async (explicitDraft?:WorkspaceStateV2):Promise<boolean> => {
    if ((!dirty&&!explicitDraft) || saveInFlightRef.current || saveState.kind === "saving" || (explicitDraft && explicitDraft!==latestWorkspaceRef.current)) return false;
    saveInFlightRef.current=true;

    const workspace = latestWorkspaceRef.current;
    const savingRevision = editRevisionRef.current;
    const baseVersion = sourceVersion;

    setSaveState({ kind: "saving", message: null });

    let invalidJson:string|null=null;
    let outcomeMayHaveCommitted=false;
    let submittedPayload:RetainedBinarySourcePayload|undefined;
    const acknowledge=(nextVersion:number)=>{
      if(!aliveRef.current)return;
      const base=referenceBaseRef.current;
      if(base){const next=acknowledgeEditorReferenceDraft(base,workspace,nextVersion);referenceBaseRef.current=next;setReferenceBase(next);}
      savedWorkspaceRef.current=workspace;
      setSourceVersion(nextVersion);
      const newerChangesRemain=editRevisionRef.current!==savingRevision&&hasUnsavedZoeWorkspaceSource(workspace,latestWorkspaceRef.current,binaryReferences);
      setDirty(newerChangesRemain);
      setSaveState(newerChangesRemain?{kind:"idle",message:`Source v${nextVersion} saved. Newer local edits remain unsaved.`}:{kind:"saved",message:invalidJson?`Saved as source v${nextVersion}. Preview cannot start until invalid JSON is corrected: ${invalidJson}.`:`Saved as source v${nextVersion}.`});
    };
    try {
      const resolvePath=createWorkspacePathResolver(workspace.nodes);
      invalidJson=firstInvalidImportedJson(new Map(workspace.nodes.flatMap(node=>node.kind==="file"&&!node.binary?[[resolvePath(node.id),node.content] as const]:[])));
      submittedPayload=referenceBaseRef.current?encodeEditorReferenceDraft(referenceBaseRef.current,workspace):encodeRetainedBinarySource(workspace,savedWorkspaceRef.current);
      outcomeMayHaveCommitted=true;
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(project.buildProjectId)}/source`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseVersion,
            ...submittedPayload,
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
        return false;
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
      return true;
    } catch (error) {
      // A 502/reset may occur after the transaction commits. Read once; never
      // replay PATCH or adopt a different source over unsaved editor changes.
      if(outcomeMayHaveCommitted){
        try{
          const result=await reconcileSubmittedSource({buildProjectId:project.buildProjectId,codeProjectId:project.codeProjectId,baseVersion,submitted:workspace,retained:submittedPayload?.retainedBinaries});
          if(!aliveRef.current)return false;
          if(result.kind==="confirmed"){acknowledge(result.sourceVersion);return true;}
          setSaveState({kind:"error",message:result.kind==="conflict"?`A newer source version (${result.sourceVersion}) exists. Your local edits are preserved; reload after copying them.`:"Save was not confirmed. Your local edits are preserved. You may retry."});
          return false;
        }catch{if(aliveRef.current)setSaveState({kind:"error",message:"Save outcome unknown. Your local edits are preserved. Verify the saved revision before retrying."});return false;}
      }
      if(aliveRef.current)setSaveState({kind:"error",message:error instanceof Error?error.message:"Source could not be saved."});
      return false;
    } finally { saveInFlightRef.current=false; }
  }, [dirty, project.buildProjectId, project.codeProjectId, saveState.kind, sourceVersion,binaryReferences]);

  // Restore only the last acknowledged source. The existing authoritative
  // saved-head watcher will reconcile any concurrent server revision.
  const discardSource = () => {
    if(saveInFlightRef.current || saveState.kind==="saving" || !dirty)return;
    if(!window.confirm("Discard all unsaved code changes? This cannot be undone."))return;
    try {
      mediaExplorer.applyApplicationDraft(latestWorkspaceRef.current,savedWorkspaceRef.current);
      setSaveState({kind:"idle",message:null});
    } catch(error) {
      setSaveState({kind:"error",message:error instanceof Error?error.message:"Unsaved changes could not be discarded."});
    }
  };
  const resolutionRequired=dirty||saveState.kind==="saving";
  const resolutionPanel=resolutionRequired?<div data-preview-source-resolution role="region" aria-label="Resolve unsaved code changes"
    className="zb-preview-source-resolution">
    <div className="zb-preview-source-resolution-card">
      <strong>{saveState.kind==="saving"?"Saving changes…":"Unsaved code changes"}</strong>
      <p>Save your changes to update the preview, or discard them to return to the last saved source.</p>
      {saveState.kind==="error"?<p role="alert">{saveState.message}</p>:null}
      <div className="zb-preview-source-resolution-actions">
        <button type="button" className="ui-btn-ide-border" disabled={saveState.kind==="saving"} onClick={discardSource}>Discard changes</button>
        <button type="button" className={`zb-code-savebar-button ${actionStyles.primary}`} disabled={saveState.kind==="saving"} onClick={()=>void saveSource()}>{saveState.kind==="saving"?"Saving…":"Save & preview"}</button>
      </div>
      {saveState.kind==="error"&&saveState.capacityRequired?<button type="button" className="underline" onClick={onManageStorage}>Manage storage</button>:null}
    </div>
  </div>:null;

  useLayoutEffect(()=>{
    if(!applicationAssetMutationRef)return;
    const apply:ApplyApplicationAssetMutation=async(baseVersion,command)=>{
      if(!replacementAllowed(baseVersion))throw Error("Save or reload Code and finish pending changes before organizing application assets.");
      const before=latestWorkspaceRef.current;
      const next=mutateApplicationAssets(before,command,Date.now(),()=>crypto.randomUUID(),binaryReferences);
      if(!hasUnsavedZoeWorkspaceSource(before,next,binaryReferences))return true;
      mediaExplorer.applyApplicationDraft(before,next);
      return saveSource(next);
    };
    applicationAssetMutationRef.current=apply;
    return ()=>{if(applicationAssetMutationRef.current===apply)applicationAssetMutationRef.current=null;};
  });
  const replacementSnapshot=latestWorkspaceRef.current;
  const replacementNodes=new Map(replacementSnapshot.nodes.map(node=>[node.id,node]));
  const getFileReplacementAction=(nodeId:string)=>{
    if(sourceVersion<1||replacementBlocked||dirty||saveState.kind==="saving")return undefined;
    const snapshot=replacementSnapshot,node=replacementNodes.get(nodeId);
    if(node?.kind!=="file")return undefined;
    const binary=workspaceFileBinaryMetadata(node,binaryReferences);
    if(binary?(!pathOf(snapshot.nodes,nodeId).startsWith("public/")||!replacementMediaKind(binary.mimeType)):resolveWorkspaceFileCapability(node.name)?.storage!=="text")return undefined;
    return ()=>{
      if(!replacementAllowed(sourceVersion)||latestWorkspaceRef.current!==snapshot)return;
      if(binary)setReplacementNode({nodeId,baseVersion:sourceVersion});
      else{replacementSelectionRef.current={nodeId,workspace:snapshot,baseVersion:sourceVersion};replaceInputRef.current?.click();}
    };
  };

  const getSavedProjectDownloadWorkspace = useCallback(() => {
    if (sourceVersion < 1 || dirty || saveState.kind === "saving" || saveState.kind === "error" ||
        replacementBlocked || hasUnsavedZoeWorkspaceSource(savedWorkspaceRef.current, latestWorkspaceRef.current,binaryReferences)) {
      throw new Error("Save the current project revision and finish pending changes before downloading.");
    }
    return savedWorkspaceRef.current;
  }, [sourceVersion, dirty, saveState.kind, replacementBlocked,binaryReferences]);

  return (
    <div className="zb-code-workspace">
      {previewResolutionTarget&&resolutionPanel?createPortal(resolutionPanel,previewResolutionTarget):null}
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
      <ProjectImageReplacementActivity projectId={project.buildProjectId} sourceVersion={sourceVersion}/>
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
                binaryReferences={binaryReferences}
                readOnly={!!binaryReferences&&saveState.kind==="saving"}
                downloadSavedSourceSelection={selection=>{getSavedProjectDownloadWorkspace();requestSavedSourceDownload(project.buildProjectId,sourceVersion,selection.kind==="project"?{kind:"project"}:selection);}}
                getFileReplacementAction={getFileReplacementAction}
                getSavedBinaryFileDelivery={file=>savedSourceMediaUrls(project.buildProjectId,sourceVersion,file,savedWorkspaceRef.current,binaryReferences)}
                fileOpenRequest={fileOpenRequest}
                externalWorkspace={mediaExplorer.externalWorkspace}
                externalWorkspaceRevision={mediaExplorer.externalWorkspaceRevision}
                onWorkspaceChange={mediaExplorer.onWorkspaceChange}
                remoteWebPreview={remoteWebPreview}
                webPreviewSessionKey={project.buildProjectId}
                remoteWebPreviewSurface={
                  <div className="relative h-full min-h-0 w-full">
                    <PersistentReactPreviewSlot
                      buildProjectId={project.buildProjectId}
                      slotId="code-preview"
                      preview={remoteWebPreview}
                      active={remotePreviewActive&&!resolutionRequired}
                    />
                    {resolutionPanel}
                  </div>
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
