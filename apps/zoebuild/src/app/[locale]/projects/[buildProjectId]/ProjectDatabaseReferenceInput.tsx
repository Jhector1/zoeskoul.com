"use client";
import {useEffect,useState} from "react";
import {DATABASE_PAGE_SIZE,type DatabaseReferenceChoices} from "@/lib/build/projectDatabaseBrowserContract";
import styles from "./SiteSettingsWorkspacePanel.module.css";
export function ProjectDatabaseReferenceInput({projectId,production,table,column,value,disabled,onChange,label}:{projectId:string;production:boolean;table:string;column:string;value:string;disabled:boolean;onChange:(value:string)=>void;label:string}){
 const [initialValue]=useState(value),[chosen,setChosen]=useState<{value:string;label:string}|null>(null);
 const [term,setTerm]=useState(""),[search,setSearch]=useState(""),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
 const key=JSON.stringify([projectId,production,table,column,search,offset,refresh,initialValue]);
 const [state,setState]=useState<{key:string;choices?:DatabaseReferenceChoices;error?:true}|null>(null);
 const active=state?.key===key?state:null,choices=active?.choices;
 const [manual,setManual]=useState(false);
 useEffect(()=>{const abort=new AbortController();const request={action:"rows",table,offset,referenceColumn:column,...(search?{referenceSearch:search}:{}),...(initialValue?{referenceValue:initialValue}:{})};
  void fetch(`/api/build/projects/${encodeURIComponent(projectId)}/database-browser`,{method:"POST",cache:"no-store",credentials:"same-origin",headers:{"content-type":"application/json"},signal:abort.signal,body:JSON.stringify(production?{environment:"production",editMode:true,request}:request)}).then(async r=>{const data=await r.json();if(!r.ok||data?.ok!==true||data.result?.kind!=="rows"||data.result.table!==table||data.result.offset!==offset)throw Error("REFERENCE_UNAVAILABLE");if(!abort.signal.aborted)setState({key,choices:data.result.referenceChoices});}).catch(()=>{if(!abort.signal.aborted)setState({key,error:true});});return ()=>abort.abort();
 },[key,projectId,production,table,column,search,offset,initialValue]);
 if(!active)return <span role="status" className={styles.note}>Loading existing records…</span>;
 if(active.error)return <div><span className={styles.note}>Could not load existing records.</span> <button type="button" className={styles.control} disabled={disabled} onClick={()=>setRefresh(v=>v+1)}>Retry</button></div>;
 if(!choices)return <div><p className={styles.note}>This relationship does not support a record selector. Enter a valid existing key.</p><input className={styles.dbEditValue} aria-label={label} value={value} disabled={disabled} onChange={e=>onChange(e.target.value)}/></div>;
 const selected=choices.options.find(v=>v.value===value)??(choices.selected?.value===value?choices.selected:undefined)??(chosen?.value===value?chosen:undefined);
 return <div>
  <label>Search {choices.table} records<input className={styles.dbEditValue} value={term} maxLength={128} disabled={disabled} onChange={e=>setTerm(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();setSearch(term.trim());setOffset(0);}}}/></label>
  <button type="button" className={styles.control} disabled={disabled} onClick={()=>{setSearch(term.trim());setOffset(0);}}>Search</button>
  <select aria-label={label} className={styles.dbEditValue} value={value} disabled={disabled} onChange={e=>{const next=e.target.value;setChosen(choices.options.find(v=>v.value===next)??(selected?.value===next?selected:null));onChange(next);}}>
   <option value="">Select {choices.table} record</option>
   {value&&!choices.options.some(v=>v.value===value)?<option value={value}>{selected?.label??`Selected key: ${value}`}</option>:null}
   {choices.options.map(v=><option key={v.value} value={v.value}>{v.label===v.value?v.value:choices.options.filter(o=>o.label===v.label).length>1?`${v.label} — ${v.value}`:v.label}</option>)}
  </select>
  {!choices.options.length?<p className={styles.note}>No matching records.</p>:null}
  {offset>0||choices.more?<div className={styles.publishActions}><button type="button" className={styles.control} disabled={disabled||offset===0} onClick={()=>setOffset(v=>Math.max(0,v-DATABASE_PAGE_SIZE))}>Previous</button><button type="button" className={styles.control} disabled={disabled||!choices.more} onClick={()=>setOffset(v=>v+DATABASE_PAGE_SIZE)}>Next</button></div>:null}
  <p className={styles.note}>Stores {choices.table}.{choices.keyColumn}.{value&&selected?.label!==value?` Selected key: ${value}`:""}</p>
  <button type="button" className={styles.control} disabled={disabled} onClick={()=>setManual(v=>!v)}>{manual?"Hide key input":"Enter key manually"}</button>{manual?<input className={styles.dbEditValue} aria-label={`${label} (key)`} value={value} disabled={disabled} onChange={e=>onChange(e.target.value)}/>:null}
 </div>;
}
