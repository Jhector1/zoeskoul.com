"use client";
import {useEffect,useRef,useState} from "react";
import styles from "./ZoeAssistantActions.module.css";

type State="loading"|"available"|"subscribed"|"verify-email"|"unavailable";
function stateFrom(value:unknown):State{
  if(!value||typeof value!=="object"||!("state" in value))return "unavailable";
  const state=value.state;return state==="available"||state==="subscribed"||state==="verify-email"?state:"unavailable";
}
/** The server owns consent. Changing automatic recovery epochs reloads the
 * same persisted root, and browser closure never cancels registered mail. */
export default function ZoeGenerationEmailNotice({projectId,executionId}:{projectId:string;executionId:string}){
  const [state,setState]=useState<State>("loading"),[sending,setSending]=useState(false),[error,setError]=useState(false);
  const pending=useRef(false), mounted=useRef(false);
  const url=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/generation-email`;
  useEffect(()=>{
    mounted.current=true;const c=new AbortController();
    void fetch(`${url}?executionId=${encodeURIComponent(executionId)}`,{credentials:"same-origin",cache:"no-store",signal:c.signal}).then(async r=>r.ok?stateFrom(await r.json()):"unavailable" as const).then(next=>{if(!c.signal.aborted)setState(next);}).catch(()=>{if(!c.signal.aborted)setState("unavailable");});
    return ()=>{mounted.current=false;c.abort();};
  },[url,executionId]);
  async function subscribe(){
    if(pending.current||state!=="available")return;
    pending.current=true;setSending(true);setError(false);
    try{
      const r=await fetch(url,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmed:true,executionId})});
      const next=r.ok?stateFrom(await r.json()):"unavailable";
      if(!mounted.current)return;
      if(next==="subscribed"||next==="verify-email")setState(next);else setError(true);
    }catch{if(mounted.current)setError(true);}finally{pending.current=false;if(mounted.current)setSending(false);}
  }
  if(state==="loading"||state==="unavailable")return null;
  return <div className={styles.statusNotice}><div className={styles.statusNoticeClip}>
    <section className={styles.undoEdit} aria-label="Generation completion email">
      <div className={styles.statusNoticeTop}>
        <span className={styles.savedCheck}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg></span>
        <div className={styles.statusNoticeText} role="status"><strong>{state==="subscribed"?"Email notification requested":state==="verify-email"?"Verify your email to receive updates":"Notify me when finished"}</strong><span>{state==="subscribed"?"You can close this page. We’ll email the result to your verified account address.":state==="verify-email"?"Use your account settings to verify your address.":"Receive the result by email, even if you leave this page."}</span></div>
        {state==="available"?<button type="button" className={`${styles.undoButton} ${styles.emailNoticeAction}`} disabled={sending} onClick={()=>void subscribe()}>{sending?"Saving…":"Notify me"}</button>:null}
      </div>
      {error?<span role="status">Notification not confirmed. You can try again.</span>:null}
    </section>
  </div></div>;
}
