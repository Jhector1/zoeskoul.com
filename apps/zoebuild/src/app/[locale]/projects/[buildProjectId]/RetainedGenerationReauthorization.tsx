"use client";
import {useRef,useState} from "react";
import {requestRetainedGenerationReauthorization,type RetainedGenerationTarget} from "@/lib/build/zoeRetainedGenerationCommand";
export function RetainedGenerationReauthorization({projectId,target,disabled,onRefresh,onReconnect}:{projectId:string;target:RetainedGenerationTarget;disabled:boolean;onRefresh:()=>void;onReconnect:()=>void}) {
  const inFlight=useRef(false),[pending,setPending]=useState(false),[accepted,setAccepted]=useState(false),[notice,setNotice]=useState("");
  async function authorize(){
    if(inFlight.current||disabled||accepted)return;
    inFlight.current=true;setPending(true);setNotice("");
    try{
      const state=await requestRetainedGenerationReauthorization(projectId,target);
      if(state==="accepted"){setAccepted(true);setNotice("Authorization accepted. The independent worker can recover the saved task; generation has not been confirmed yet.");}
      else if(state==="reconnect"){setNotice("Reconnect your Zoéskoul session before authorizing the retained task.");onReconnect();}
      else if(state==="changed")setNotice("The task or its authorization changed. Refresh saved generation work; no new prompt was submitted.");
      else setNotice("Authorization could not be confirmed. Check the refreshed task status before trying again.");
    }finally{inFlight.current=false;setPending(false);onRefresh();}
  }
  return <section aria-label="Retained generation authorization" style={{display:"grid",gap:6,margin:"4px 0"}}>
    <p>The saved generation needs your authorization to continue. Your original instruction, funding scope and draft are retained. Continuing may use AI credits for unfinished work.</p>
    <button type="button" disabled={disabled||pending||accepted} onClick={()=>void authorize()}>{pending?"Authorizing…":"Authorize retained generation"}</button>
    {notice?<p role="status">{notice}</p>:null}
  </section>;
}
