"use client";

import {useEffect, useMemo, useRef, useState, type ReactNode} from "react";
import styles from "./ProjectRevisionHistory.module.css";
import {groupRevisionsByDate} from "@/lib/build/historyDateGroups";
import type {VersionFileChange} from "@/lib/build/compareSavedVersions";
import {canSwitchHistoryRevision, canDeleteHistoryRevision, historyFocusVersion, focusedHistoryQuery, focusedHistoryStatus} from "@/lib/build/historyRevisionActions";

import { matchesZoeUndo, type ZoeUndoScope } from "@/lib/build/zoeRevisionRecovery";

type Revision = Readonly<{version:number; createdAt:string; note:string|null; workspaceHash:string|null; restoreAvailable?:boolean}>;
type FilePreview = Readonly<{path:string; content:string; truncated:boolean}>;
type Preview = Readonly<{files:FilePreview[]; omitted:number}>;

export default function ProjectRevisionHistory(props: Readonly<{
  buildProjectId: string;
  stackId: string;
  currentVersion: number;
  disabled: boolean;
  openRequest?: number;
  focusVersion?: number | null;
  undoRequest?: ZoeUndoScope | null;
  buildVerification?: ReactNode;
  onRestored: (savedVersion:number, fromVersion:number) => Promise<void>;
  onBeforeSwitch?: () => Promise<void>;
  onSwitchStart?: (version:number) => void;
  onSwitchFailure?: (version:number, persisted:boolean) => void;
  onStaleSource?: (attemptedSourceVersion:number) => Promise<boolean>;
}>) {
  const [expanded,setExpanded] = useState(false);
  const [focusVersion,setFocusVersion] = useState<number|null>(null);
  const headingRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!props.openRequest) return;
    setFocusVersion(historyFocusVersion(props.focusVersion, props.currentVersion));
    setExpanded(true);
    headingRef.current?.focus({preventScroll: true});
    headingRef.current?.scrollIntoView({block: "nearest", inline: "nearest"});
  // A request is explicit; a source change must not reopen the history panel.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.openRequest]);
  const [revisions,setRevisions] = useState<Revision[]>([]);
  const [hasMore,setHasMore] = useState(false);
  // This is the active saved snapshot, distinct from the monotonic source CAS version.
  const [activeVersion,setActiveVersion] = useState<number|null>(null);
  const [historyError,setHistoryError] = useState<string|null>(null);
  const [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false);
  const restoringRef = useRef(false);
  const consumedUndoRef = useRef<ZoeUndoScope|null>(null);
  const [pendingAction,setPendingAction] = useState<{kind:"switch"|"delete";version:number;pageKey:string;activeVersion:number|null}|null>(null);
  const [deleteConfirmation,setDeleteConfirmation] = useState("");
  const confirmationDialogRef = useRef<HTMLDialogElement|null>(null);
  const [selected,setSelected] = useState<number|null>(null);
  const [preview,setPreview] = useState<Preview|null>(null);
  const [comparison,setComparison] = useState<{version:number;changes:VersionFileChange[];counts:Record<VersionFileChange["group"],number>;scannedFiles:number}|null>(null);
  const groups = useMemo(()=>groupRevisionsByDate(revisions),[revisions]);
  const baseUrl = `/api/build/projects/${encodeURIComponent(props.buildProjectId)}/source-history`;
  const pageUrl = baseUrl + focusedHistoryQuery(focusVersion);
  const pageKey = `${pageUrl}:${props.currentVersion}`;
  const [loadedPageKey,setLoadedPageKey] = useState<string|null>(null);
  const pageKeyRef = useRef(pageKey);
  pageKeyRef.current = pageKey;
  const pageReady = loadedPageKey === pageKey;
  const focusStatus = focusVersion !== null && pageReady
    ? focusedHistoryStatus(focusVersion,revisions,activeVersion,props.stackId) : null;

  // Native dialog top-layer handles focus containment and avoids clipping inside
  // the narrow, scrollable version-history sidebar. No browser confirm/prompt.
  useEffect(() => {
    const dialog = confirmationDialogRef.current;
    if (!dialog) return;
    if (pendingAction && !dialog.open) dialog.showModal();
    if (!pendingAction && dialog.open) dialog.close();
    return () => { if (dialog.open) dialog.close(); };
  }, [pendingAction]);

  function requestAction(kind:"switch"|"delete", version:number) {
    if (!pageReady || loading || busy || restoringRef.current || props.disabled || version === activeVersion) return;
    const revision = revisions.find(item => item.version === version);
    if (kind === "switch" && !canSwitchHistoryRevision(props.stackId, revision)) return;
    if (kind === "delete" && !canDeleteHistoryRevision(props.stackId)) return;
    setDeleteConfirmation("");
    setPendingAction({kind,version,pageKey,activeVersion});
  }


  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setHistoryError(null);setLoading(true);setLoadedPageKey(null);
    setRevisions([]);setHasMore(false);setActiveVersion(null);
    setSelected(null);setPreview(null);setComparison(null);setPendingAction(null);
    void fetch(pageUrl,{credentials:"same-origin",cache:"no-store"})
      .then(async response => {
        const data: unknown = await response.json().catch(() => null);
        if (!response.ok || !data || typeof data !== "object") throw new Error("Revision history is unavailable.");
        const payload = data as {ok?:boolean;revisions?:Revision[];hasMore?:boolean;activeVersion?:number|null;currentVersion?:number};
        if (!payload.ok || !Array.isArray(payload.revisions) || payload.currentVersion !== props.currentVersion ||
            !(payload.activeVersion===null||Number.isSafeInteger(payload.activeVersion))) throw new Error("Revision history is unavailable or stale.");
        if (active) {
          setRevisions(payload.revisions.filter(revision=>Number.isSafeInteger(revision.version)&&revision.version>0));
          setLoadedPageKey(pageKey);
          setHasMore(Boolean(payload.hasMore));
          setActiveVersion(Number.isSafeInteger(payload.activeVersion)&&payload.activeVersion!>0 ? payload.activeVersion! : null);
        }
      })
      .catch(() => {if (active) setHistoryError("Couldn't load saved versions. Close and reopen History to retry.");})
      .finally(() => {if (active) setLoading(false);});
    return () => {active=false;};
  },[expanded,pageUrl,pageKey,props.currentVersion]);

  // An explicit Undo click loads the exact previous snapshot using the same
  // focused history API. It can open (never auto-confirm) the existing dialog.
  useEffect(() => {
    const undo=props.undoRequest;
    if (!undo || consumedUndoRef.current===undo || !expanded || !pageReady || loading || busy ||
        props.disabled || focusVersion!==undo.target) return;
    consumedUndoRef.current=undo;
    if (!matchesZoeUndo(undo,{projectId:props.buildProjectId,sourceVersion:props.currentVersion,activeSavedVersion:activeVersion}) ||
        focusStatus!=="available") return;
    requestAction("switch",undo.target);
  },[props.undoRequest,props.buildProjectId,props.currentVersion,props.disabled,expanded,pageReady,loading,busy,focusVersion,focusStatus,activeVersion]);

  async function refreshHistoryAfterConflict() {
    // A dependency bootstrap can advance the internal source token without
    // adding a saved version. Re-read the owner-scoped current history instead
    // of leaving a stale "Current" badge or replaying a restore automatically.
    const response = await fetch(pageUrl,{credentials:"same-origin",cache:"no-store"});
    const payload = await response.json().catch(()=>null) as {
      ok?:boolean;revisions?:Revision[];hasMore?:boolean;activeVersion?:number;currentVersion?:number;
    }|null;
    if (!response.ok || !payload?.ok || !Array.isArray(payload.revisions) ||
        payload.currentVersion !== props.currentVersion) return false;
    if (pageKeyRef.current !== pageKey) return false;
    setRevisions(payload.revisions);
    setHasMore(Boolean(payload.hasMore));
    setActiveVersion(Number.isSafeInteger(payload.activeVersion) ? payload.activeVersion! : null);
    setLoadedPageKey(pageKey);
    return true;
  }

  async function loadOlderVersions() {
    if (!pageReady || loading || busy || !hasMore || !revisions.length) return;
    setLoading(true);setHistoryError(null);
    try {
      const oldest = Math.min(...revisions.map(revision=>revision.version));
      const response = await fetch(`${baseUrl}?beforeVersion=${oldest}`,{credentials:"same-origin",cache:"no-store"});
      const payload = await response.json().catch(()=>null) as {ok?:boolean;revisions?:Revision[];hasMore?:boolean;currentVersion?:number;activeVersion?:number}|null;
      if (!response.ok || !payload?.ok || !Array.isArray(payload.revisions) ||
          payload.currentVersion !== props.currentVersion || payload.activeVersion !== activeVersion) throw new Error();
      if (pageKeyRef.current !== pageKey) return;
      setRevisions(existing=>{
        const byVersion = new Map(existing.map(r=>[r.version,r]));
        payload.revisions!.forEach(r=>byVersion.set(r.version,r));
        return [...byVersion.values()];
      });
      setHasMore(Boolean(payload.hasMore));
    } catch {if (pageKeyRef.current === pageKey) setHistoryError("Older versions could not be loaded. Retry.");}
    finally {if (pageKeyRef.current === pageKey) setLoading(false);}
  }

  async function viewVersion(version:number) {
    if (busy) return;
    setBusy(true);setHistoryError(null);setPreview(null);setComparison(null);setSelected(version);
    try {
      const response = await fetch(`${baseUrl}?version=${version}`,{credentials:"same-origin",cache:"no-store"});
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok || !body || typeof body !== "object") throw new Error();
      const data = body as {ok?:boolean;preview?:Preview};
      if (!data.ok || !data.preview || !Array.isArray(data.preview.files)) throw new Error();
      setPreview(data.preview);
    } catch {setHistoryError("This version could not be inspected. No source changed.");}
    finally {setBusy(false);}
  }

  async function compareVersion(version:number) {
    if (busy || activeVersion===null || version===activeVersion) return;
    const from=activeVersion, token=props.currentVersion;
    setBusy(true);setHistoryError(null);setComparison(null);setPreview(null);setSelected(version);
    try {
      const query=new URLSearchParams({compareFrom:String(from),compareTo:String(version),expectedSourceVersion:String(token)});
      const response=await fetch(`${baseUrl}?${query}`,{credentials:"same-origin",cache:"no-store"});
      const body=await response.json().catch(()=>null) as {ok?:boolean;comparison?:{
        changes:VersionFileChange[];counts:Record<VersionFileChange["group"],number>;scannedFiles:number;
      };currentVersion?:number;message?:string}|null;
      if(!response.ok||!body?.ok||body.currentVersion!==token||!body.comparison||!Array.isArray(body.comparison.changes))
        throw new Error(body?.message??"Version comparison could not be verified. Refresh History.");
      setComparison({version,...body.comparison});
    }catch(error){setHistoryError(error instanceof Error?error.message:"Comparison unavailable.");}
    finally{setBusy(false);}
  }

  async function restoreVersion(version:number) {
    if (!pageReady || loading || busy || restoringRef.current || props.disabled || version === activeVersion || version > props.currentVersion ||
        !canSwitchHistoryRevision(props.stackId, revisions.find(item => item.version === version))) return;

    restoringRef.current = true;
    setBusy(true);setSelected(version);setHistoryError(null);
    let savedVersion: number|null = null;
    try {
      await props.onBeforeSwitch?.();
      if (pageKeyRef.current!==pageKey) throw new Error("The saved project changed before restore. Select the version again.");
      props.onSwitchStart?.(version);
      const response = await fetch(baseUrl,{
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({baseVersion:props.currentVersion,restoreVersion:version}),
      });
      const body: unknown = await response.json().catch(()=>null);
      const data = body && typeof body === "object" ? body as {
        ok?:boolean;sourceVersion?:number;activeVersion?:number;message?:string;code?:string
      } : null;
      if (response.status === 409 && data?.code === "BUILD_HISTORY_STALE") {
        // Don't blindly replay a version switch against a newly saved head.
        // It may contain newer real edits. Refresh the source and list; the
        // user can confirm the selected historical version again.
        await props.onStaleSource?.(props.currentVersion).catch(()=>false);
        const refreshed = await refreshHistoryAfterConflict().catch(()=>false);
        throw new Error(refreshed
          ? "Saved versions were refreshed after the project changed. Check Current and select the version again."
          : "The saved project changed. Reload it before selecting another version.");
      }
      if (!response.ok || !data?.ok || !Number.isSafeInteger(data.sourceVersion))
        throw new Error(data?.message ?? data?.code ?? "Restore could not be verified. Source was not changed.");
      savedVersion = data.sourceVersion!;
      setActiveVersion(data.activeVersion === version ? data.activeVersion : version);
      await props.onRestored(savedVersion,version);
      setSelected(null);setPreview(null);setComparison(null); // Keep History expanded and its date groups open.
    } catch (error) {
      props.onSwitchFailure?.(version, savedVersion !== null);
      setHistoryError(savedVersion !== null
        ? `Version ${version} was selected as current, but the editor could not refresh. Reload the project; don't repeat the restore.`
        : error instanceof Error ? error.message : "Restore unavailable. No source changed.");
    } finally {restoringRef.current=false;setBusy(false);}
  }

  async function deleteVersion(version:number) {
    if (!pageReady || loading || busy || restoringRef.current || props.disabled || version === activeVersion ||
        !canDeleteHistoryRevision(props.stackId)) return;

    setBusy(true);setHistoryError(null);
    try {
      const response = await fetch(`${baseUrl}?version=${version}`, {
        method:"DELETE", credentials:"same-origin", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({expectedSourceVersion:props.currentVersion,confirmVersion:version}),
      });
      const body: unknown = await response.json().catch(()=>null);
      const result = body && typeof body === "object" ? body as {ok?:boolean;deleted?:boolean;message?:string;code?:string} : null;
      if (!response.ok || !result?.ok || !result.deleted) throw new Error(result?.message ?? result?.code ?? "Could not delete this version.");
      setRevisions(current=>current.filter(item=>item.version!==version));
      if (selected===version) {setSelected(null);setPreview(null);setComparison(null);}
    } catch(error) {
      setHistoryError(error instanceof Error ? error.message : "Unable to delete this version.");
    } finally {setBusy(false);}
  }

  return <section className={styles.history} aria-label="Saved project versions" data-testid="zoebuild-revision-history">
    <button ref={headingRef} type="button" className={styles.headingButton} aria-expanded={expanded}
      onClick={()=>{if(expanded) consumedUndoRef.current=props.undoRequest??null;setExpanded(!expanded);setFocusVersion(null);setSelected(null);setPreview(null);setComparison(null);}}>
      <span className={styles.headingText}><span aria-hidden="true">◷</span> Revision history
        {activeVersion === null ? null : <span className={styles.headingSubtitle}>V{activeVersion}</span>}
      </span>
      <span className={styles.chevron} aria-hidden="true">{expanded?"⌃":"⌄"}</span>
    </button>
    {expanded ? <div className={styles.body}>
      <p className={styles.description}>{props.stackId === "tanstack-start-v1"
        ? "Review and switch to eligible saved versions, including supported image revisions. Ineligible versions remain read-only. Your published site is unchanged."
        : "Switch versions without adding saves. The selected version becomes Current; your live site remains unchanged."}</p>
      {props.buildVerification}
      {focusVersion !== null ? <div className={styles.preview} aria-label="Message version lookup">
        <div className={styles.previewHeading}><strong>Revision {focusVersion}</strong>
          <button type="button" disabled={busy || loading} onClick={()=>setFocusVersion(null)}>Recent revisions</button></div>
        <p className={styles.muted}>This is the message's saved-version label, not an undo of that individual edit.</p>
        {focusStatus === "current" ? <p className={styles.muted}>This version is already current.</p> : null}
        {focusStatus === "missing" ? <p className={styles.muted}>No visible saved snapshot matches this message version.</p> : null}
        {focusStatus === "read-only" ? <p className={styles.muted}>This saved version cannot be restored in the current project.</p> : null}
        {focusStatus === "available" ? <button type="button" className={styles.restoreButton}
          disabled={loading || busy || props.disabled} onClick={()=>requestAction("switch",focusVersion)}>Switch to revision {focusVersion}…</button> : null}
      </div> : null}
      {props.disabled ? <p className={styles.notice}>Save unsaved code and finish the current action before restoring.</p> : null}
      {historyError ? <p role="alert" className={styles.error}>{historyError}</p> : null}
      {loading && !revisions.length ? <p role="status" className={styles.muted}>Loading revisions…</p> : null}
      {!loading && !revisions.length && !historyError ? <p className={styles.muted}>No saved revisions yet.</p> : null}
      <div className={styles.dateList}>
        {pageReady && groups.map(group=><details key={group.key} className={styles.dateGroup}>
          <summary className={styles.dateSummary}>
            <span className={styles.dateTitle}>{group.label}</span>
            <span className={styles.dateCount}>{group.revisions.length} {group.revisions.length===1?"revision":"revisions"}</span>
          </summary>
          <div className={styles.versionList}>
            {group.revisions.map(revision => <div className={styles.versionRow} key={revision.version}>
              <div className={styles.versionInfo}>
                <div className={styles.versionHeading}>
                  <strong>Revision {revision.version}</strong>
                  {revision.version===activeVersion ? <span className={styles.currentBadge}>Current</span> : null}
                </div>
                <span className={styles.time}>
                  {new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}).format(new Date(revision.createdAt))}
                </span>
                {revision.note ? <span className={styles.note}>{revision.note}</span> : null}
              </div>
              <div className={styles.actions}>
                <button type="button" className={styles.viewButton} disabled={busy}
                  onClick={()=>void viewVersion(revision.version)}>View files</button>
                {revision.version !== activeVersion ? <>
                  {canSwitchHistoryRevision(props.stackId, revision) ? <button type="button" className={styles.restoreButton}
                    disabled={busy||props.disabled} onClick={()=>requestAction("switch",revision.version)}>
                    {busy&&selected===revision.version?"Switching…":"Switch to revision"}
                  </button> : props.stackId === "tanstack-start-v1" ?
                    <span className={styles.muted} title="This version is not an eligible managed image revision">Read-only version</span> : null}
                  <button type="button" className={styles.viewButton} disabled={busy}
                    onClick={()=>void compareVersion(revision.version)}>Compare</button>
                  {canDeleteHistoryRevision(props.stackId) ? <button type="button" className={styles.deleteButton}
                    aria-label={`Delete saved Revision ${revision.version}`}
                    disabled={busy||props.disabled} onClick={()=>requestAction("delete",revision.version)}>Delete</button> : null}
                </> : null}
              </div>
            </div>)}
          </div>
        </details>)}
      </div>
      {pageReady && hasMore ? <button type="button" className={styles.moreButton} disabled={loading||busy}
        onClick={()=>void loadOlderVersions()}>{loading?"Loading…":"Load older revisions"}</button> : null}
      {selected!==null&&comparison ? <section className={styles.preview} aria-label={`Revision ${selected} comparison`}>
        <div className={styles.previewHeading}><strong>Current vs Revision {selected}</strong>
          <button type="button" onClick={()=>{setComparison(null);setSelected(null);}}>Close</button></div>
        <p className={styles.muted}>Compared complete saved file contents, including dependencies. Source contents are not returned.</p>
        <p className={styles.muted}>{comparison.changes.length} changed file(s) · {comparison.scannedFiles} inspected ·
          {` Pages ${comparison.counts.pages}, Components ${comparison.counts.components}, Dependencies ${comparison.counts.dependencies}, Other ${comparison.counts.other}`}</p>
        {comparison.changes.length===0 ? <p className={styles.muted}>No tracked file differences.</p> :
          <ul className={styles.comparisonList}>{comparison.changes.map(change=><li key={change.path}>
            <strong>{change.kind}</strong> · {change.path} <span>({change.group})</span>
          </li>)}</ul>}
      </section> : null}
      {selected!==null&&preview ? <div className={styles.preview} aria-label={`Source version ${selected} file preview`}>
        <div className={styles.previewHeading}><strong>Revision {selected} · Saved files</strong>
          <button type="button" onClick={()=>{setPreview(null);setSelected(null);}}>Close</button></div>
        <p className={styles.muted}>Read-only excerpts; binary assets, secret files and large content are not displayed.</p>
        {preview.files.map(file=><details key={file.path} className={styles.file}>
          <summary>{file.path}{file.truncated?" · excerpt":""}</summary>
          <pre>{file.content}</pre>
        </details>)}
        {preview.omitted>0 ? <p className={styles.muted}>{preview.omitted} file(s) omitted.</p> : null}
      </div> : null}
    </div> : null}
    <dialog ref={confirmationDialogRef} className={styles.confirmDialog}
      aria-labelledby="zoebuild-version-dialog-heading"
      aria-describedby="zoebuild-version-dialog-description"
      onCancel={event => {
        event.preventDefault();
        if (!busy) setPendingAction(null);
      }}>
      {pendingAction ? <div className={styles.confirmContent}>
        <span className={styles.confirmEyebrow}>Revision history</span>
        <h3 id="zoebuild-version-dialog-heading">
          {pendingAction.kind === "switch"
            ? `Switch to Revision ${pendingAction.version}?`
            : `Delete Revision ${pendingAction.version}?`}
        </h3>
        <p id="zoebuild-version-dialog-description">
          {pendingAction.kind === "switch"
            ? (props.stackId === "tanstack-start-v1"
              ? "Its saved files and dependencies will become current. The internal source version may advance without adding a duplicate visible history entry. Your published site stays unchanged."
              : "Its saved files and dependencies will become current. Your published website, orders, and connections will not change. No new version will be created.")
            : "This permanently deletes the selected saved version. Your current website is unchanged. This cannot be undone."}
        </p>
        {pendingAction.kind === "delete" ? <label className={styles.confirmLabel}>
          Type <strong>DELETE V{pendingAction.version}</strong> to confirm
          <input className={styles.confirmInput} value={deleteConfirmation}
            onChange={event=>setDeleteConfirmation(event.target.value)}
            autoComplete="off" spellCheck={false}/>
        </label> : null}
        <div className={styles.confirmActions}>
          <button type="button" className={styles.confirmCancel}
            onClick={()=>setPendingAction(null)} autoFocus>Cancel</button>
          <button type="button"
            className={pendingAction.kind === "delete" ? styles.confirmDanger : styles.confirmPrimary}
            disabled={props.disabled || busy || !pageReady || pendingAction.pageKey!==pageKey ||
              pendingAction.activeVersion!==activeVersion || (pendingAction.kind === "delete" && deleteConfirmation !== `DELETE V${pendingAction.version}`)}
            onClick={()=>{
              const {kind,version}=pendingAction;
              setPendingAction(null);
              if (props.disabled || busy || !pageReady || pendingAction.pageKey!==pageKey || pendingAction.activeVersion!==activeVersion) return;
              if (kind === "switch") void restoreVersion(version);
              else void deleteVersion(version);
            }}>
            {pendingAction.kind === "switch" ? "Switch version" : "Delete version"}
          </button>
        </div>
      </div> : null}
    </dialog>
  </section>;
}
