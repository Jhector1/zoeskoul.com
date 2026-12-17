"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
const labels={en:{save:"Save changes",cancel:"Cancel",saving:"Saving…",failed:"Could not save your profile. Try again."},fr:{save:"Enregistrer",cancel:"Annuler",saving:"Enregistrement…",failed:"Impossible de modifier votre profil. Réessayez."},ht:{save:"Anrejistre",cancel:"Anile",saving:"Ap anrejistre…",failed:"Nou pa t kapab anrejistre pwofil ou. Eseye ankò."}};
export default function ProfileNameEditor({locale,name,nameLabel,editLabel}:{locale:string;name:string;nameLabel:string;editLabel:string}){
 const router=useRouter();const t=labels[locale as keyof typeof labels]??labels.en;const [editing,setEditing]=useState(false);const [value,setValue]=useState(name);const [pending,setPending]=useState(false);const [failed,setFailed]=useState(false);
 if(!editing)return <button type="button" className="ui-btn-secondary mt-4" onClick={()=>{setEditing(true);setFailed(false);}}>{editLabel}</button>;
 return <form className="mt-4 grid gap-3" onSubmit={async e=>{e.preventDefault();if(pending||!value.trim()||value.trim().length>60)return;setPending(true);setFailed(false);try{const r=await fetch("/api/profile",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:value})});const v=await r.json();if(!r.ok||typeof v?.user?.name!=="string")throw Error();setValue(v.user.name);setEditing(false);router.refresh();}catch{setFailed(true);}finally{setPending(false);}}}>
 <label className="grid gap-1 text-xs text-[var(--zb-muted)]">{nameLabel}<input className="rounded-md border border-[var(--zb-border)] bg-[var(--zb-bg)] p-2 text-sm text-[var(--zb-text)]" value={value} onChange={e=>setValue(e.target.value)} maxLength={60} required disabled={pending}/></label>
 {failed?<p role="alert" className="text-xs">{t.failed}</p>:null}<div className="flex gap-2"><button type="submit" className="ui-btn-secondary" disabled={pending||!value.trim()}>{pending?t.saving:t.save}</button><button type="button" className="ui-btn-ide-border" disabled={pending} onClick={()=>{setValue(name);setEditing(false);setFailed(false);}}>{t.cancel}</button></div></form>;
}
