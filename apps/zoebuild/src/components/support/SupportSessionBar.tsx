"use client";
import {useEffect,useState} from "react";

function formatRemaining(ms:number){
  if(ms<=0)return "expired";
  const totalSeconds=Math.max(0,Math.floor(ms/1000));
  const minutes=Math.floor(totalSeconds/60);
  const seconds=totalSeconds%60;
  if(minutes>=60){const hours=Math.floor(minutes/60);const m=minutes%60;return `${hours}h ${m}m remaining`;}
  return `${minutes}m ${seconds.toString().padStart(2,"0")}s remaining`;
}

export function SupportSessionBar({email,expiresAt,customerFundedMedia=false}:{email:string;expiresAt:string;customerFundedMedia?:boolean}){
  const deadline=Date.parse(expiresAt);
  const [now,setNow]=useState<number|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  const remainingMs=now===null?null:deadline-now;
  const expired=remainingMs!==null&&remainingMs<=0;
  async function extend(){
    setBusy(true);setFailed(false);
    try{
      const res=await fetch("/api/auth/support/extend",{method:"POST"});
      if(res.ok)window.location.reload();
      else if(res.status===401||res.status===403)window.location.reload();
      else setFailed(true);
    }catch{setFailed(true);}
    finally{setBusy(false);}
  }
  return (
    <div role="status" style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,padding:"8px 16px",background:"#fef3c7",color:"#78350f"}}>
      <span>Admin support · {email} · {remainingMs===null?"Checking session…":formatRemaining(remainingMs)}{customerFundedMedia?" · AI media uses customer credits":""}</span>
      <div style={{display:"flex",gap:8,alignItems:"center"}}>
        {failed&&<span role="alert">Extension failed. Retry or exit.</span>}
        <button type="button" onClick={extend} disabled={busy||expired} style={{padding:"4px 10px",border:"1px solid #b45309",borderRadius:6,background:"#fff",color:"#78350f",cursor:expired||busy?"default":"pointer"}}>{busy?"Extending…":"Extend session"}</button>
        <form action="/api/auth/support/exit" method="POST"><button type="submit" style={{padding:"4px 10px",border:"1px solid #b45309",borderRadius:6,background:"#fff",color:"#78350f",cursor:"pointer"}}>End session</button></form>
      </div>
    </div>
  );
}
