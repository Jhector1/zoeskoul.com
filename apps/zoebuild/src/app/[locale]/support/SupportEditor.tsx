"use client";
import Link from "next/link";
import {useState} from "react";
type Project={id:string;title:string;version:number};
type File={id:string;path:string;content:string};
type Opened={title:string;version:number;files:File[]};
export default function SupportEditor({locale}:{locale:string}){
  const [email,setEmail]=useState(""),[reason,setReason]=useState(""),[projects,setProjects]=useState<Project[]>([]);
  const [projectId,setProjectId]=useState(""),[opened,setOpened]=useState<Opened|null>(null),[fileId,setFileId]=useState(""),[content,setContent]=useState("");
  const [busy,setBusy]=useState(false),[status,setStatus]=useState("");
  const selected=opened?.files.find(f=>f.id===fileId),dirty=!!selected&&selected.content!==content;
  async function request(body:object,apply:(data:any)=>void){
    setBusy(true);setStatus("");
    try{const response=await fetch("/api/build/support",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,reason})});const data=await response.json();if(!response.ok)throw Error(data.message||"Request failed.");apply(data);}
    catch(e){setStatus(e instanceof Error?e.message:"Request failed.");}finally{setBusy(false);}
  }
  const discard=()=>!dirty||window.confirm("Discard unsaved edits?");
  return <main style={{maxWidth:1000,margin:"24px auto",padding:16,display:"grid",gap:12}}>
    <Link href={`/${locale}/projects`}>← Your projects</Link>
    <h1 style={{fontSize:24,fontWeight:600}}>Customer support</h1>
    <p>Admin access · edits create a draft source revision under your admin identity. Nothing publishes automatically.</p>
    <label>Support ticket / reason<input style={{display:"block",width:"100%"}} value={reason} onChange={e=>setReason(e.target.value)} maxLength={160}/></label>
    <form onSubmit={e=>{e.preventDefault();if(discard())void request({action:"lookup",email},data=>{setProjects(data.projects);setOpened(null);setProjectId("");setStatus(data.projects.length?"Select a project.":"No projects found.");});}} style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      <input type="email" required placeholder="Customer email" aria-label="Customer email" value={email} onChange={e=>setEmail(e.target.value)}/>
      <button disabled={busy||reason.trim().length<8} type="submit">Find projects</button>
    </form>
    {projects.length>0&&<label>Project<select style={{display:"block",width:"100%"}} value={projectId} disabled={busy} onChange={e=>{if(!discard())return;const id=e.target.value;setProjectId(id);setOpened(null);setFileId("");if(id)void request({action:"open",projectId:id},data=>{setOpened(data);setFileId("");setContent("");});}}>
      <option value="">Select a project</option>{projects.map(p=><option key={p.id} value={p.id}>{p.title} · v{p.version}</option>)}</select></label>}
    {opened&&<><h2>{opened.title} · v{opened.version}</h2><label>Source file<select style={{display:"block",width:"100%"}} value={fileId} disabled={busy} onChange={e=>{if(!discard())return;const file=opened.files.find(f=>f.id===e.target.value);setFileId(file?.id??"");setContent(file?.content??"");}}><option value="">Select a presentation file</option>{opened.files.map(f=><option key={f.id} value={f.id}>{f.path}</option>)}</select></label>
    {selected&&<><textarea aria-label="Source code" value={content} onChange={e=>setContent(e.target.value)} spellCheck={false} disabled={busy} style={{width:"100%",minHeight:420,fontFamily:"monospace",padding:12,border:"1px solid var(--zb-border)",borderRadius:6}}/>
    <button disabled={!dirty||busy||reason.trim().length<8} onClick={()=>{if(window.confirm("Save this edit to the customer's project draft?"))void request({action:"save",projectId,baseVersion:opened.version,fileId,content},data=>{setOpened({...opened,version:data.version,files:opened.files.map(f=>f.id===fileId?{...f,content}:f)});setStatus("Saved. The live site is unchanged.");});}}>Save source revision</button></>}</>}
    {busy&&<p role="status">Working…</p>}{status&&<p role="status">{status}</p>}
  </main>;
}
