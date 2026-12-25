"use client";

import {PUBLICATION_PHASE_LABELS,PUBLICATION_PHASES,publicationStageProgress,type PublicationPhase,type PublicationRetryView} from "@/lib/build/publicationProgress";
import {verifiedCustomDomainUrl} from "@/lib/build/customDomainPublicLink";
import styles from "./PublishProjectDialog.module.css";
import {zoeBillingUrl} from "@/lib/build/zoeAiBillingAction";
import {publicationAttemptMessage, publicationCommandInProgress, type PublicationCommandStatus} from "./publicationCommandState";

import {
  ProjectPublishIcon,
} from "./ProjectTopbarIcons";

import {
  useState,
  useCallback,
  useEffect,
  useRef,
  createContext,
  useContext,
  type ReactNode,
  type CSSProperties,
} from "react";

export type PublishedDeploymentView =
  Readonly<{
    deploymentId: string;
    sourceVersion: number;
    publishedVersion?: string;
    artifactHash: string;
    deployedAt: string;
    publicUrl: string;
    fenced?: true;
    hostname?: string;
  }>;

type HostedCommandView={id:string;sourceVersion:number;status:PublicationCommandStatus;errorCode:string|null;phase?:PublicationPhase|null;retry?:PublicationRetryView};
type HostedManagementCommandView={id:string;operationId:string;action:"unpublish"|"restore"|"recover"|"retry";status:PublicationCommandStatus;errorCode:string|null};
type HistoryView={managementCommand?:HostedManagementCommandView|null; nextPublishedVersion?:string;publishDenialCode?:"BUILDER_V1_FEATURE_NOT_INCLUDED"|"BUILDER_V1_ACCESS_UNAVAILABLE"|null;releases:readonly {deploymentId:string;sourceVersion:number;publishedVersion?:string;artifactHash:string;createdAt:string;restoreAvailable?:boolean;runtimeKind?:"static"|"database"|"unverified"}[];unpublishAvailable?:boolean;active:PublishedDeploymentView|null;fenced?:true;publicHosting?:boolean;retentionLimit?:number;generation?:string;command?:HostedCommandView|null;hostname?:string|null;publicHostname?:string|null;supersessionAvailable?:boolean;pending?:{operationId:string;action:string}|null};
export function publishedDeploymentLabel(deployment:Pick<PublishedDeploymentView,"sourceVersion"|"publishedVersion">){
  return deployment.publishedVersion?`Version ${deployment.publishedVersion}`:`Published source revision ${deployment.sourceVersion}`;
}
function managementBusy(history:HistoryView|null|undefined){return publicationCommandInProgress(history?.managementCommand?.status);}
function historyMessage(state:HistoryView) {
  if(state.command?.retry?.state==="reconciling")return `Recovering after a temporary failure · automatic retry ${state.command.retry.attempt} of ${state.command.retry.maxAttempts}`;
  if(state.command?.retry?.state==="retrying")return `Automatic retry ${state.command.retry.attempt} of ${state.command.retry.maxAttempts} · ${state.command.status}`;
  if(state.command?.retry?.state==="exhausted")return "Automatic retries exhausted · publication not confirmed";
  if(managementBusy(state))return state.managementCommand?.action==="unpublish"?"Unpublishing site…":"Updating deployment…";
  return publicationAttemptMessage({status:state.command?.status,pending:!!state.pending,
    supersessionAvailable:!!state.supersessionAvailable,hasActive:!!state.active})??
    (state.active ? publishedDeploymentLabel(state.active) : "Site unpublished");
}
type PublishPayload =
  | {ok:true;state:"committed";deployment:unknown}
  | {ok:true;state:PublicationCommandStatus;command:HostedCommandView}
  | {
      ok: true;

      deployment:
        PublishedDeploymentView &
        Readonly<{
          reused: boolean;
        }>;
    }
  | {
      ok: false;
      code?: string;
      message?: string;
    };

function privatePublishMessage(code?: string): string {
  switch (code) {
    case "BUILDER_V1_FEATURE_NOT_INCLUDED": return "Your current plan does not include publishing. Review your plan in Billing.";
    case "BUILDER_V1_ACCESS_UNAVAILABLE": return "Publishing eligibility could not be verified. Refresh deployments.";
    case "BUILD_PROJECT_NOT_FOUND": return "Project could not be found for this account. Reopen it from your project list.";
    case "BUILD_PUBLISH_NOT_FOUND": return "The saved application could not be found for publication. Refresh its saved revision.";
    case "BUILD_FORBIDDEN": return "Publishing is not authorized for this project revision.";
    case "BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH": return "Publishing could not verify the editor connection. Refresh deployments; if this persists, contact support.";
    case "BUILD_HOSTING_UNAVAILABLE":
    case "BUILD_STANDALONE_HOSTING_NOT_READY": return "Production hosting is unavailable.";
    case "BUILD_FENCED_OPERATION_PENDING": return "Publication pending. Open Deployments to recover the existing operation.";
    case "BUILD_PREPARATION_INVALID": return "Saved source contains an invalid or unsupported file. Check the saved revision before publishing.";
    case "BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED": return "The saved application has an unsupported dependency manifest.";
    case "BUILD_DEPENDENCY_LOCK_INVALID": return "The saved dependencies need verification before publication.";
    case "BUILD_RATE_LIMITED": return "Too many publish attempts. Try again later.";
    default: return "Project could not be published.";
  }
}

class PublishingHistoryUnavailable extends Error {}

function usePublishingController(
  props: {
    buildProjectId:
      string;

    privateHydrationAllowed?: boolean;

    initialDeployment?:
      PublishedDeploymentView | null;
  },
) {
  const [
    publishing,
    setPublishing,
  ] =
    useState(false);

  const [
    deployment,
    setDeployment,
  ] =
    useState<
      PublishedDeploymentView | null
    >(
      props.initialDeployment ??
        null,
    );

  const [
    message,
    setMessage,
  ] =
    useState<
      string | null
    >(
      props.initialDeployment
        ? publishedDeploymentLabel(props.initialDeployment)
        : null,
    );

  const [publishError, setPublishError] = useState<string | null>(null);
  const publishAttempt = useRef(0);
  const [history,setHistory]=useState<HistoryView|null>(null);
  const [privateManagementAvailable,setPrivateManagementAvailable]=useState(false);
  const [managing,setManaging]=useState(false);
  const [managementMessage,setManagementMessage]=useState<string|null>(null);
  const operation=useRef(false);
  const [checking,setChecking]=useState(props.privateHydrationAllowed===true);
  const canReadPrivate=()=>props.privateHydrationAllowed===true;
  const fencedProject=props.privateHydrationAllowed===true;
  const managementUrl=`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/publish/manage`;
  const [customLink,setCustomLink]=useState<{deploymentId:string;url:string}|null>(null);
  const [domainLinkRefresh,setDomainLinkRefresh]=useState(0);
  const refreshCustomDomainLink=useCallback(()=>{
    setCustomLink(null);
    setDomainLinkRefresh(value=>value+1);
  },[]);
  const hostedDeploymentId=props.privateHydrationAllowed===true&&deployment?.fenced&&history?.publicHosting?deployment.deploymentId:null;
  useEffect(()=>{
    if(!hostedDeploymentId){setCustomLink(null);return;}
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh=async()=>{
      if(controller.signal.aborted)return;
      if(document.visibilityState!=="hidden"){
        try{
          const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/custom-domain?view=link`,{
            credentials:"same-origin",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])
          });
          const data=await response.json().catch(()=>null);
          if(controller.signal.aborted)return;
          const url=response.ok&&data?.ok===true&&typeof data.customDomainUrl==="string"?new URL(data.customDomainUrl):null;
          const safe=url&&verifiedCustomDomainUrl(url.hostname)===url.href?url.href:null;
          setCustomLink(safe?{deploymentId:hostedDeploymentId,url:safe}:null);
        }catch{if(!controller.signal.aborted)setCustomLink(null);}
      }
      if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),30000);
    };
    void refresh();
    return ()=>{controller.abort();if(timer!==undefined)clearTimeout(timer);};
  },[props.buildProjectId,hostedDeploymentId,domainLinkRefresh]);
  const siteUrl=deployment?.publicUrl?(hostedDeploymentId&&customLink?.deploymentId===hostedDeploymentId?customLink.url:deployment.publicUrl):null;


  async function fetchHistory(signal?:AbortSignal):Promise<HistoryView|null> {
    if (!canReadPrivate()) return null;
    const response=await fetch(managementUrl,{credentials:"same-origin",cache:"no-store",signal});
    if ([400,401,403,404,405,410].includes(response.status)) {
      const error=await response.json().catch(()=>null);
      throw new PublishingHistoryUnavailable(error?.code==="BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH"?privatePublishMessage(error.code):"Publishing management is unavailable.");
    }
    if (!response.ok) {
      const error=await response.json().catch(()=>null);
      if(error?.code==="BUILD_HOSTING_UNAVAILABLE")throw new PublishingHistoryUnavailable("Production hosting is unavailable.");
      return null;
    }
    const payload=await response.json();
    return payload?.ok && Array.isArray(payload.history?.releases) ? payload.history as HistoryView : null;
  }

  function applyHistory(state:HistoryView) {
    setPrivateManagementAvailable(true);
    setHistory(state);
    setDeployment(state.active);
  }

  // Committed history is the sole hosted hydration source.
  useEffect(()=>{
    if (!canReadPrivate()) {
      setChecking(false);setHistory(null);setPrivateManagementAvailable(false);setManagementMessage(null);
      return;
    }
    setChecking(true);
    const attempt=publishAttempt.current;
    const controller=new AbortController();
    let retry:ReturnType<typeof setTimeout>|undefined;
    const current=()=>!controller.signal.aborted && attempt===publishAttempt.current;
    setHistory(null);
    setPrivateManagementAvailable(false);
    setManagementMessage(null);
    async function hydrate(retries:number) {
      if (!current()) return;
      let state:HistoryView|null;
      try{state=await fetchHistory(controller.signal);}
      catch(error){
        if(!current())return;
        if(error instanceof PublishingHistoryUnavailable){setChecking(false);setManagementMessage(error.message);setMessage(error.message);return;}
        state=null;
      }
      if (!current()) return;
      if (state) {
        setChecking(false);
        applyHistory(state);
        setMessage(historyMessage(state));
        return;
      }
      if(retries>0) retry=setTimeout(()=>void hydrate(retries-1),1000);
      else {setChecking(false);setMessage("Committed deployment status unavailable. Refresh deployments.");}
    }
    void hydrate(2);
    return ()=>{controller.abort();if(retry!==undefined) clearTimeout(retry);};
  },[props.buildProjectId,props.privateHydrationAllowed]);

  // Poll only the durable read model; closing the editor never stops a job.
  useEffect(()=>{
    if(!canReadPrivate() || publishing || managing || (!history?.pending && !publicationCommandInProgress(history?.command?.status)&&!managementBusy(history)))return;
    const controller=new AbortController();
    const attempt=publishAttempt.current;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      if(controller.signal.aborted||attempt!==publishAttempt.current)return;
      if(!operation.current){
        let state:HistoryView|null;
        try{state=await fetchHistory(controller.signal);}
        catch(error){
          if(controller.signal.aborted||attempt!==publishAttempt.current)return;
          if(error instanceof PublishingHistoryUnavailable){setHistory(null);setPrivateManagementAvailable(false);setManagementMessage(error.message);setMessage(error.message);return;}
          state=null;
        }
        if(controller.signal.aborted||attempt!==publishAttempt.current)return;
        if(state){applyHistory(state);setMessage(historyMessage(state));if(state.managementCommand?.status==="failed")setManagementMessage("Release operation not confirmed. Refresh deployments or recover the pending operation.");else if(state.managementCommand?.status==="succeeded")setManagementMessage(state.managementCommand.action==="unpublish"?"Site unpublished. Retained releases were kept.":"Deployment operation completed.");if(!state.pending&&!publicationCommandInProgress(state.command?.status)&&!managementBusy(state))return;}
      }
      timer=setTimeout(()=>void poll(),history?.command?.status==="failed"?10000:2000);
    };
    timer=setTimeout(()=>void poll(),history?.command?.status==="failed"?10000:2000);
    return ()=>{controller.abort();if(timer!==undefined)clearTimeout(timer);};
  },[props.buildProjectId,props.privateHydrationAllowed,history?.command?.status,history?.managementCommand?.status,history?.pending?.operationId,publishing,managing]);

  async function refreshHistory() {
    if (!canReadPrivate() || operation.current) return;
    operation.current=true;
    setPublishError(null);
    publishAttempt.current++;
    setChecking(false);
    setHistory(null);
    setManagementMessage(null);setManaging(true);
    try {
      const state=await fetchHistory();
      if(!state) throw new Error("Could not refresh retained deployments.");
      applyHistory(state);
      setMessage( historyMessage(state) );
    } catch {setManagementMessage("Could not refresh retained deployments. Retry to load the current releases.");setMessage("Deployment status not confirmed. Refresh deployments.");}
    finally {operation.current=false;setManaging(false);}
  }

  async function manage(action:"restore"|"unpublish"|"recover"|"retry",target:string|null) {
    if (!canReadPrivate() || !history || operation.current || managementBusy(history)) return;
    if (history.pending && action!=="recover" && action!=="retry") return;
    if ((action==="recover"||action==="retry") && (!history.fenced||!history.pending)) return;
    if (action==="restore" && !history.releases.some(release=>release.deploymentId===target && release.restoreAvailable===true && history.active?.deploymentId!==target)) return;
    if (action==="unpublish" && (!history.active||history.unpublishAvailable!==true)) return;
    if (action!=="recover" && !window.confirm(action==="retry" ? "Retry the exact pending operation? No new build or operation will be created." : action==="unpublish" ? "Unpublish this site? Retained releases will remain available." : "Activate this retained deployment instead of the current website?")) return;
    operation.current=true;
    setPublishError(null);
    publishAttempt.current++;
    setChecking(false);
    setManaging(true);setManagementMessage(null);
    const headers:Record<string,string>={"x-zoebuild-release-action":action,"x-zoebuild-release-active":history.active?.deploymentId??"none"};
    if (history.active) headers["x-zoebuild-release-activated-at"]=history.active.deployedAt;
    if (target) headers["x-zoebuild-release-target"]=target;
    if(history.fenced && history.generation!==undefined) headers["x-zoebuild-fenced-generation"]=history.generation;
    if((action==="recover"||action==="retry") && history.pending) headers["x-zoebuild-fenced-operation"]=history.pending.operationId;
    try {
      const response=await fetch(managementUrl,{method:"POST",credentials:"same-origin",headers});
      const payload=await response.json().catch(()=>null);
      if(payload?.code==="BUILD_HOSTED_ROLLBACK_UNVERIFIED")throw new Error(action==="retry"?"The pending rollback could not be reverified. The original operation was retained.":"The retained runtime or its database compatibility could not be verified. No rollback was started.");
      if(action==="recover"&&response.status===409&&payload?.code==="BUILD_FENCED_OPERATION_PENDING"&&payload.history){
        applyHistory(payload.history);setMessage(historyMessage(payload.history));
        setManagementMessage("The original publication is still pending. No duplicate release was started.");return;
      }
      if (!response.ok || !payload?.ok || !payload.history) throw new Error("Release operation not confirmed. Refresh the deployment list before retrying.");
      applyHistory(payload.history);
      setMessage(historyMessage(payload.history));
      setManagementMessage(managementBusy(payload.history)?"Deployment operation queued.":payload.history.managementCommand?.status==="succeeded"?(action==="unpublish"?"Site unpublished. Retained releases were kept.":"Deployment operation completed."):"Release operation not confirmed. Refresh deployments.");
    } catch(error) {
      setManagementMessage(error instanceof Error?error.message:"Release operation not confirmed.");
      const state=await fetchHistory().catch(()=>null);
      if(state){applyHistory(state);setMessage( historyMessage(state) );}
      else {setHistory(null);setMessage("Deployment status not confirmed. Refresh deployments.");}
    } finally {operation.current=false;setManaging(false);}
  }

  const publishBlockReason=fencedProject ? (checking ? "Checking deployment status…" : !history ? (managementMessage??"Refresh deployments to verify publishing readiness.") : managementBusy(history) ? "Deployment management is running on the backend." : history.pending && !history.supersessionAvailable ? "Recover the pending publication before starting another." : publicationCommandInProgress(history.command?.status) ? "Publication is running on the backend." : history.publishDenialCode ? privatePublishMessage(history.publishDenialCode) : null) : null;
  const publishBlocked=publishBlockReason!==null;
  async function publish() {
    if (operation.current || publishBlocked) {
      return;
    }

    operation.current=true;
    setPublishError(null);
    publishAttempt.current++;
    setChecking(false);
    setHistory(null);
    setManagementMessage(null);
    setPublishing(true);
    setMessage(null);

    try {
      const response =
        await fetch(
          `/api/build/projects/${encodeURIComponent(
            props.buildProjectId,
          )}/publish`,
          {
            method:
              "POST",

            credentials:
              "same-origin",
          },
        );

      const payload =
        await response
          .json()
          .catch(
            () => null,
          ) as
          | PublishPayload
          | null;

      if (
        !response.ok ||
        !payload ||
        !payload.ok
      ) {
        const code=payload&&!payload.ok&&typeof payload.code==="string"&&/^[A-Z][A-Z0-9_]{0,95}$/.test(payload.code)?payload.code:undefined;
        const rawRequestId=response.headers.get("x-request-id");
        const requestId=rawRequestId&&/^[a-f0-9-]{36}$/i.test(rawRequestId)?rawRequestId:undefined;
        const failure=code?privatePublishMessage(code):response.status===404?"Publishing endpoint or project was not found. Reload the editor before retrying.":payload&&!payload.ok&&payload.message?payload.message:privatePublishMessage();
        throw new Error(`${failure} (HTTP ${response.status}${code?` · ${code}`:""}${requestId?` · request ${requestId}`:""})`);
      }

      if ("state" in payload) {
        setMessage(payload.state==="committed"||payload.state==="succeeded"?"Deployment committed. Public HTTPS is not confirmed.":"Publication command recorded. Refresh Deployments for status.");
        return;
      }
      setDeployment(
        payload.deployment,
      );

      setMessage(publishedDeploymentLabel(payload.deployment));
    } catch (error) {
      const failure = error instanceof Error
        ? error.message
        : "Project could not be published.";
      setMessage(failure);
      setPublishError(failure);
    } finally {
      const state=await fetchHistory().catch(()=>null);
      if(state) {applyHistory(state);if(state.fenced)setMessage(historyMessage(state));}
      else if(fencedProject){setDeployment(null);setMessage("Deployment status not confirmed. Refresh deployments.");}
      operation.current=false;
      setPublishing(false);
    }
  }

  return { publishing, deployment, message, publishError, history, managing, managementMessage, checking,
    privateManagementAvailable: props.privateHydrationAllowed===true && (fencedProject || privateManagementAvailable || history !== null),
    publishBlocked, publishBlockReason,
    refreshHistory, manage, publish, siteUrl, refreshCustomDomainLink };
}

const PublishingContext = createContext<ReturnType<typeof usePublishingController> | null>(null);

/** One controller per project, kept mounted while the editor switches workspaces. */
export function ProjectPublishingProvider(props: {
  buildProjectId: string;
  initialDeployment?: PublishedDeploymentView | null;
  privateHydrationAllowed?: boolean;
  children: ReactNode;
}) {
  const controller = usePublishingController(props);
  return <PublishingContext.Provider value={controller}>{props.children}</PublishingContext.Provider>;
}

export function useProjectPublishing() {
  const controller = useContext(PublishingContext);
  if (!controller) throw new Error("Project publishing provider is missing");
  return controller;
}

export function PrivateDeploymentHistory() {
  const {history, publishing, managing, checking, managementMessage, refreshHistory, manage} = useProjectPublishing();
  const refreshingBlocked = publishing || managing || checking || managementBusy(history);
  const busy = refreshingBlocked || publicationCommandInProgress(history?.command?.status);
  return <div className={styles.releaseHistory}>
    {!history?.active && history?.publicHostname ? <p className={styles.releaseMeta}>Reserved address: {history.publicHostname}</p> : null}
    {history?.fenced&&!history.publicHosting ? <p role="status">Public HTTPS is not configured.</p> : null}
    {history?.command && (history.command.status!=="succeeded" || history.active?.sourceVersion!==history.command.sourceVersion) ? <p role="status" className={styles.releaseMeta}>Latest attempt: {history.command.retry?historyMessage(history):history.command.status} · R{history.command.sourceVersion}</p>:null}
    {history?.pending ? <div role="status" className={styles.releaseMeta}>{history.supersessionAvailable?"A newer saved revision is eligible to replace the failed publication.":"Publication pending. Serving authorization may be unavailable."}<div className={styles.releaseActions}><button type="button" className="zb-project-published-link" disabled={busy} onClick={()=>void manage("recover",null)}>Recover operation</button><button type="button" className="zb-project-published-link" disabled={busy||history.pending.action!=="rollback"} title="Retry the exact retained deployment operation" onClick={()=>void manage("retry",null)}>Retry exact operation</button></div></div>:null}
    <div className={styles.releaseActions}>
      <button type="button" className="zb-project-published-link" disabled={refreshingBlocked} onClick={()=>void refreshHistory()}>{history?"Refresh deployments":"Load deployments"}</button>
      {history?.active ? <button type="button" className="zb-project-published-link" disabled={busy||history.unpublishAvailable!==true} onClick={()=>void manage("unpublish",null)}>Unpublish</button>:null}
    </div>
    {history ? <details className={styles.retainedReleases}>
      <summary><span>Retained deployments</span><span className={styles.releaseCount}>{history.releases.length}</span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg></summary>
      {history.releases.length===0 ? <p>No retained deployments yet.</p> : null}
      {history.releases.map(release=>{
        const active=history.active?.deploymentId===release.deploymentId;
        return <div key={release.deploymentId} className={styles.releaseEntry}>
          <div><strong>{release.publishedVersion?`Version ${release.publishedVersion}`:`Source revision ${release.sourceVersion}`}</strong><div className={styles.releaseMeta}>{release.publishedVersion?`Source revision ${release.sourceVersion} · `:""}{new Date(release.createdAt).toLocaleString()}</div></div>
          {active?<span className={styles.releaseState}>{history.pending?"Last committed":"Active"}</span>:<button type="button" className="zb-project-published-link" disabled={busy||release.restoreAvailable!==true} title={release.restoreAvailable?undefined:"Retained runtime is not eligible for rollback"} onClick={()=>void manage("restore",release.deploymentId)}>{history.active?"Rollback":"Republish"}</button>}
        </div>;
      })}
    </details> : null}
    {managementBusy(history)?<p role="status">{history?.managementCommand?.action==="unpublish"?"Unpublishing site…":"Updating deployment…"}</p>:null}
    {managing?<p role="status">{history?"Updating deployment…":"Loading deployments…"}</p>:null}
    {managementMessage?<p role="status" className={styles.releaseMeta}>{managementMessage}</p>:null}
  </div>;
}

export function PublishProjectButton({initialRevisionPending=false,unsavedSource=false,locale="en",onDomains,leadingControl}:Readonly<{initialRevisionPending?:boolean;unsavedSource?:boolean;locale?:string;onDomains?:()=>void;leadingControl?:ReactNode}>={}) {
  const {publishError,deployment,publishing,managing,checking,message,managementMessage,publishBlocked,publishBlockReason,publish,history,manage,refreshHistory,privateManagementAvailable,siteUrl}=useProjectPublishing();
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const managingInWorker=managementBusy(history);
  const recovering=!managingInWorker&&!!history?.pending&&!history.supersessionAvailable&&!publicationCommandInProgress(history?.command?.status);
  const inProgress=managingInWorker||publicationCommandInProgress(history?.command?.status);
  const busy=publishing||managing||inProgress;
  const command=history?.command;
  const attemptMessage=history?publicationAttemptMessage({status:command?.status,pending:!!history.pending,supersessionAvailable:!!history.supersessionAvailable,hasActive:!!history.active}):null;
  const phase=command?.status==="running"&&command.phase&&PUBLICATION_PHASES.includes(command.phase)?command.phase:null;
  const retry=command?.retry;
  const publishingInWorker=publishing||publicationCommandInProgress(command?.status);
  const observedAttempt=useRef(false);
  const [publishedFlash,setPublishedFlash]=useState(false);
  useEffect(()=>{
    if(publishingInWorker){
      observedAttempt.current=true;
      setPublishedFlash(false);
      return;
    }
    if(!observedAttempt.current)return;
    // A committed revision alone is insufficient: only a confirmed public
    // deployment for the succeeded command completes this animation.
    observedAttempt.current=false;
    if(publishError||command?.status!=="succeeded"||!history?.publicHosting||
       history.pending||history.active?.sourceVersion!==command.sourceVersion||
       !history.active?.publicUrl)return;
    setPublishedFlash(true);
  },[publishingInWorker,publishError,command?.status,command?.sourceVersion,
    history?.publicHosting,history?.pending,history?.active?.sourceVersion,history?.active?.publicUrl]);
  useEffect(()=>{
    if(!publishedFlash)return;
    const timer=window.setTimeout(()=>setPublishedFlash(false),1900);
    return ()=>window.clearTimeout(timer);
  },[publishedFlash]);
  const buttonState=publishingInWorker?"working":publishedFlash&&!busy?"published":"idle";
  const buttonProgress=buttonState==="published"?100:buttonState==="working"?publicationStageProgress(phase):0;
  const buttonStyle={"--zb-publish-progress":`${buttonProgress}%`} as CSSProperties;
  const buttonLabel=managingInWorker||managing?"Updating…":publishingInWorker?"Publishing…":buttonState==="published"?"Published":null;
  const label=recovering?"Recover publication":history?.supersessionAvailable?"Publish latest":history?.nextPublishedVersion?`Publish v${history.nextPublishedVersion}`:"Publish";
  const blocked=initialRevisionPending||(unsavedSource&&!recovering)||publishing||managing||checking||inProgress||(publishBlocked&&!recovering)||publishedFlash;
  const reason=unsavedSource&&!recovering?"Save or discard unsaved code changes before publishing.":initialRevisionPending?"Save the first verified revision before publishing.":publishBlockReason;
  function close(){dialog.current?.close();}
  return <div className="zb-project-modebar-actions">
    {leadingControl}
    {siteUrl?<a className="zb-project-published-link" href={siteUrl} target="_blank" rel="noopener noreferrer" aria-label="View site" title="View site" style={{display:"inline-flex",alignItems:"center",justifyContent:"center",width:27,height:27,flex:"0 0 27px",borderRadius:7}}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.5" ry="9.5"/><path d="M2.5 12h19"/></svg></a>:null}
    <button ref={trigger} type="button" className="zb-project-publish-button" data-publication-state={buttonState} style={buttonStyle} aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}>{buttonState==="published"?<span aria-hidden="true">✓</span>:<ProjectPublishIcon className="zb-project-publish-icon" />}<span aria-live="polite">{buttonLabel??"Publish"}</span></button>
    <dialog ref={dialog} className={styles.dialog} aria-label="Publish project" onClose={()=>trigger.current?.focus()}>
      <header className={styles.header}><div><h2>Publish project</h2></div><button type="button" className="ui-btn-ide-ghost" aria-label="Close publishing" onClick={close}>×</button></header>
      <div className={styles.body}>
        <section className={styles.section}>
          <div className={styles.row}><strong>Website</strong><span>{deployment?(history?.pending?"Last committed":"Committed"):checking?"Checking…":"No confirmed release"}</span></div>
          {deployment?<p>{publishedDeploymentLabel(deployment)} · Source revision {deployment.sourceVersion}</p>:null}
          {siteUrl?<a className={styles.address} href={siteUrl} target="_blank" rel="noopener noreferrer">{siteUrl}</a>:history?.publicHostname?<p className={styles.address}>{history.publicHostname} · Reserved address</p>:<p>A website address will be assigned during publication.</p>}
          {onDomains?<button type="button" className="ui-btn-ide-border" onClick={()=>{close();onDomains();}}>Custom domains &amp; deployments</button>:null}
        </section>
        <section className={styles.section} aria-label="Publication progress" aria-live="polite">
          <strong>{busy?"Publication progress":"Latest publication"}</strong>
          {publishing?<p role="status">Submitting publication request…</p>:managing?<p role="status">Checking or recovering deployment…</p>:checking?<p role="status">Checking deployment status…</p>:managingInWorker?<p role="status">{historyMessage(history!)}</p>:retry?.state==="reconciling"?<><p role="status">Temporary infrastructure issue · automatic retry {retry.attempt} of {retry.maxAttempts}</p><ol className={styles.steps}><li data-state="complete"><span aria-hidden="true">✓</span>Previous attempt stopped</li><li data-state="current" aria-current="step"><span aria-hidden="true">●</span>Checking prior attempt and waiting for safe cleanup</li><li data-state="pending"><span aria-hidden="true">○</span>Restart verified publication</li></ol><p>You can close this window. Publication will continue automatically when safe.</p></>:command?.status==="queued"?<p role="status">{retry?`Automatic retry ${retry.attempt} of ${retry.maxAttempts} · queued`:"Queued · waiting for the generation worker"}</p>:command?.status==="running"?<><p role="status">{retry?`Automatic retry ${retry.attempt} of ${retry.maxAttempts} · `:""}{phase?`Step ${PUBLICATION_PHASES.indexOf(phase)+1} of ${PUBLICATION_PHASES.length} · ${PUBLICATION_PHASE_LABELS[phase]}`:"Worker is running · detailed stage not reported"}</p>{phase?<ol className={styles.steps}>{PUBLICATION_PHASES.map((item,index)=>{const current=PUBLICATION_PHASES.indexOf(phase);return <li key={item} data-state={index<current?"complete":index===current?"current":"pending"} aria-current={index===current?"step":undefined}><span aria-hidden="true">{index<current?"✓":index===current?"●":"○"}</span>{PUBLICATION_PHASE_LABELS[item]}</li>;})}</ol>:null}</>:retry?.state==="exhausted"?<p role="alert">All {retry.maxAttempts} automatic retries were used. Publication was not confirmed. Check the technical details before trying again.</p>:attemptMessage?<p role={command?.status==="failed"?"alert":"status"}>{attemptMessage}</p>:message?<p role="status">{message}</p>:<p>No publication attempt reported.</p>}
          {managementMessage?<p>{managementMessage}</p>:null}
          {publishError?<p role="alert">{publishError}</p>:null}
          {reason&&!inProgress&&!checking&&!history?.pending?<p role="status">{reason}</p>:null}
          {(history?.publishDenialCode==="BUILDER_V1_FEATURE_NOT_INCLUDED"||publishError?.includes("BUILDER_V1_FEATURE_NOT_INCLUDED"))?<a className="underline" href={zoeBillingUrl(locale,"billing")}>View plans</a>:null}
          {command?<p className={styles.attemptRevision}>Source revision {command.sourceVersion}</p>:null}
          {command?.status==="failed"&&command.errorCode&&/^[A-Z][A-Z0-9_]{0,95}$/.test(command.errorCode)?<details className={styles.diagnostics}><summary>Technical details</summary><code>{command.errorCode}</code></details>:null}
        </section>
      </div>
      <footer className={styles.footer}><button type="button" className="ui-btn-ide-ghost" disabled={!privateManagementAvailable||publishing||managing||checking||inProgress} onClick={()=>void refreshHistory()}>Refresh status</button><button type="button" className="zb-project-publish-button" data-publication-state={buttonState} style={buttonStyle} disabled={blocked} onClick={()=>{if(blocked)return;if(recovering)void manage("recover",null);else void publish();}}>{buttonState==="published"?"✓ ":null}<span aria-live="polite">{buttonLabel??label}</span></button></footer>
    </dialog>
  </div>;
}
