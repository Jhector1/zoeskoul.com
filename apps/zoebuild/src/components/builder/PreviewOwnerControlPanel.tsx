"use client";
import {useEffect,useId,useRef,useState} from "react";
import {parseOwnerPreviewUsage,previewSessionCanStop,previewSessionLabel,requestPreviewOwnerControl,
  type OwnerPreviewSession,type OwnerPreviewUsage,type PreviewOwnerControl} from "@/lib/build/previewOwnerSessions";
import styles from "./PreviewOwnerControlPanel.module.css";

const paths={
  monitor:"M4 4h16a1 1 0 0 1 1 1v12H3V5a1 1 0 0 1 1-1ZM8 21h8m-4-4v4",
  stop:"M7 7h10v10H7z",
  play:"m9 5 12 7-12 7z",
  refresh:"M20 8v4h-4M4 16v-4h4M5.4 9a7 7 0 0 1 11.7-4L20 8M4 16l2.9 3A7 7 0 0 0 18.6 15",
  loader:"M12 3a9 9 0 1 1-9 9",
} as const;
function Icon({name,spin=false}:{name:keyof typeof paths;spin?:boolean}){
  return <svg className={spin?styles.spin:undefined} viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export default function PreviewOwnerControlPanel({control,onRetry}:{control:PreviewOwnerControl;onRetry?:()=>void}){
  const titleId=useId();
  const [usage,setUsage]=useState<OwnerPreviewUsage|null>(null);
  const manage=control.kind==="limit"||control.kind==="storage";
  const [loading,setLoading]=useState(manage);
  const [stopping,setStopping]=useState<string|null>(null);
  const [resuming,setResuming]=useState(false);
  const [error,setError]=useState("");
  const inFlight=useRef(false);
  const mounted=useRef(false);
  const retry=useRef(onRetry);retry.current=onRetry;
  async function load(signal?:AbortSignal){
    if(inFlight.current)return;
    inFlight.current=true;setLoading(true);setError("");
    try{
      const data=parseOwnerPreviewUsage(await requestPreviewOwnerControl({action:"list"},signal));
      if(mounted.current&&!signal?.aborted)setUsage(data);
    }catch{if(mounted.current&&!signal?.aborted)setError("Could not load your previews. Refresh to try again.");}
    finally{inFlight.current=false;if(mounted.current&&!signal?.aborted)setLoading(false);}
  }
  useEffect(()=>{
    mounted.current=true;
    const abort=new AbortController();
    // Schedule beyond Strict Mode's setup/cleanup probe.
    const timer=setTimeout(()=>{if(manage)void load(abort.signal);},0);
    return ()=>{mounted.current=false;clearTimeout(timer);abort.abort();};
  },[manage,control.kind,control.buildProjectId]);
  async function stop(session:OwnerPreviewSession){
    if(inFlight.current||!retry.current||!previewSessionCanStop(session.state)||session.buildProjectId===control.buildProjectId)return;
    inFlight.current=true;setError("");setStopping(session.previewId);
    try{
      // Await verified sandbox teardown, not simply a queued close request.
      await requestPreviewOwnerControl({action:"stop",buildProjectId:session.buildProjectId,previewId:session.previewId});
      if(!mounted.current)return;
      setUsage(current=>current?{...current,sessions:current.sessions.filter(row=>row.previewId!==session.previewId)}:null);
      retry.current?.();
    }catch{
      if(mounted.current)setError("Could not confirm shutdown. Refresh the list or retry stopping this preview.");
    }finally{inFlight.current=false;if(mounted.current)setStopping(null);}
  }
  async function resume(){
    if(inFlight.current||!retry.current)return;
    inFlight.current=true;setResuming(true);setError("");
    try{
      await requestPreviewOwnerControl({action:"resume",buildProjectId:control.buildProjectId});
      if(mounted.current)retry.current?.();
    }catch{if(mounted.current)setError("Could not confirm the stopped preview is ready to resume. Try again after cleanup completes.");}
    finally{inFlight.current=false;if(mounted.current)setResuming(false);}
  }
  const busy=loading||stopping!==null||resuming||control.kind==="stopping";
  const used=usage?usage.sessions.length+usage.pendingStarts+usage.otherSessions+usage.unavailableSessions:0;
  return <section className={styles.panel} aria-labelledby={titleId} aria-busy={busy}>
    <div className={styles.heading}>
      <span className={styles.headingIcon}><Icon name={control.kind==="stopping"?"loader":"monitor"} spin={control.kind==="stopping"}/></span>
      <div><h2 id={titleId}>{control.kind==="storage"?"More preview storage needed":control.kind==="limit"?"Preview limit reached":control.kind==="paused"?"Preview paused":"Stopping preview…"}</h2>
      <p>{control.kind==="storage"?"Stop unused previews or free account storage, then retry.":control.kind==="limit"?"Stop one of your previews to open this project.":control.kind==="paused"?"Resume this preview when you're ready.":"Waiting for the runner to release the preview slot."}</p></div>
      {control.kind==="limit"&&usage?<span className={styles.count}>{used}/{usage.limit}</span>:null}
    </div>
    {manage?<>
      {loading?<div className={styles.wait} role="status"><Icon name="loader" spin/> Loading your previews…</div>:null}
      {!loading&&usage?<div className={styles.list}>
        {usage.sessions.map(session=>{
          const selected=stopping===session.previewId,canStop=previewSessionCanStop(session.state)&&session.buildProjectId!==control.buildProjectId;
          return <div className={styles.session} key={session.previewId}>
            <span className={styles.projectIcon}><Icon name="monitor"/></span>
            <div className={styles.identity}><strong title={session.title}>{session.title}</strong><span className={styles.state}><i data-state={selected?"closing":session.state}/>{selected?"Stopping…":previewSessionLabel(session.state)}</span></div>
            <button type="button" className={styles.stop} disabled={busy||!canStop||!onRetry}
              onClick={()=>void stop(session)} title={canStop?"Stop this preview and open the current project":"Refresh when this preview transition completes"}
              aria-label={`Stop ${session.title} preview`}><Icon name={selected?"loader":"stop"} spin={selected}/>{selected?"Stopping…":"Stop & switch"}</button>
          </div>;
        })}
        {usage.sessions.length===0?<p className={styles.note}>No stoppable previews found.</p>:null}
        {usage.pendingStarts||usage.otherSessions||usage.unavailableSessions?<p className={styles.note}>Some slots are in use by starting or other sessions. Refresh when they finish.</p>:null}
      </div>:null}
      {stopping?<div className={styles.wait} role="status"><Icon name="loader" spin/> Waiting for shutdown confirmation…</div>:null}
      <div className={styles.footer}>
        <button type="button" className={styles.button} disabled={busy} onClick={()=>void load()}><Icon name="refresh"/>Refresh</button>
        {control.kind==="storage"||usage&&used<usage.limit?<button type="button" className={styles.primary} disabled={busy||!onRetry} onClick={()=>retry.current?.()}><Icon name="play"/>Start preview</button>:null}
      </div>
    </>:null}
    {control.kind==="paused"?<div className={styles.footer}><button className={styles.primary} type="button" disabled={busy||!onRetry} onClick={()=>void resume()}><Icon name={resuming?"loader":"play"} spin={resuming}/>{resuming?"Resuming…":"Resume preview"}</button></div>:null}
    {control.kind==="stopping"?<span className={styles.wait} role="status"><Icon name="loader" spin/> Stopping sandbox safely…</span>:null}
    {error?<p className={styles.error} role="alert">{error}</p>:null}
    <p className={styles.note}>Your saved project and published website are unchanged.</p>
  </section>;
}
