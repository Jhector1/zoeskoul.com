"use client";

import {useEffect,useRef,useState} from "react";
import ZoeProjectPopup from "@/components/builder/ZoeProjectPopup";
import {ZoeFileGlyph} from "@/components/builder/ZoeFileAction";
import {privateMediaPath,readPrivateProjectMediaPage,uploadPrivateProjectImage,isOriginalOnlyImage,ZOE_IMAGE_ATTACHMENT_TYPES,type PrivateProjectMedia} from "@/components/builder/projectMediaClient";
import {MAX_APPLICATION_IMAGE_BYTES} from "@/components/builder/projectMediaApplicationImport";
import {ZOE_MEDIA_UPDATED} from "@/components/builder/useZoeProjectMediaExplorer";
import {ZOE_MEDIA_REPLACEMENT_SAVED} from "@/components/builder/projectImageReplacementClient";
import {projectAssetDefaultName} from "@/lib/build/projectFileOrganizationContract";
import styles from "./SiteSettingsWorkspacePanel.module.css";
import mediaStyles from "@/components/builder/ProjectMediaLibrary.module.css";
import {seoSavePayload,mergeSeoSaveResult,type SeoSaveMode} from "@/lib/build/projectSeoSaveClient";
import type {ProjectSeoSettings} from "@/lib/build/projectSeoSettings";
const eligible=(asset:PrivateProjectMedia)=>asset.kind==="image"&&!asset.trashedAt&&!isOriginalOnlyImage(asset)&&asset.byteLength<=MAX_APPLICATION_IMAGE_BYTES&&asset.mimeType!=="image/avif";
const assetFromPath=(path:string|null|undefined)=>/^\/images\/(asset_[a-f0-9]{32})\.(?:png|jpg|webp)$/.exec(path??"")?.[1]??null;

function SocialImagePicker({projectId,onSelect,onDismiss}:{projectId:string;onSelect:(asset:PrivateProjectMedia)=>void;onDismiss:()=>void}){
 const [view,setView]=useState<"choose"|"library">("choose"),[items,setItems]=useState<PrivateProjectMedia[]>([]),[cursor,setCursor]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const controller=useRef<AbortController|null>(null),fileRef=useRef<HTMLInputElement>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 async function list(after:string|null){
  if(controller.current)return;
  const c=new AbortController();controller.current=c;setBusy(true);setError("");
  try{
   const r=await fetch(privateMediaPath(projectId)+(after?`?cursor=${encodeURIComponent(after)}`:""),{credentials:"same-origin",cache:"no-store",signal:c.signal});
   if(!r.ok)throw Error("Project images could not be loaded.");
   const result=readPrivateProjectMediaPage(await r.json(),projectId);
   if(!c.signal.aborted){setItems(old=>after?[...old,...result.items.filter(a=>!old.some(o=>o.id===a.id))]:[...result.items]);setCursor(result.nextCursor);}
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Images unavailable.");}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 async function upload(file:File|undefined){
  if(!file||controller.current)return;
  if(file.size>MAX_APPLICATION_IMAGE_BYTES){setError("Choose a social sharing image up to 5 MB.");return;}
  const c=new AbortController();controller.current=c;setBusy(true);setError("");
  try{
   const asset=await uploadPrivateProjectImage(projectId,file,c.signal);
   if(c.signal.aborted)return;
   if(!eligible(asset))throw Error("This image is not suitable for social sharing.");
   window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
   onSelect(asset);
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Upload could not be confirmed.");}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 return <ZoeProjectPopup open title="Social sharing image" onDismiss={onDismiss} busy={busy} wide={view==="library"}>
  <div className={mediaStyles.popupBody}>
   <input ref={fileRef} hidden type="file" accept={ZOE_IMAGE_ATTACHMENT_TYPES.join(",")} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file);}}/>
   {view==="choose"?<>
    <button type="button" className={mediaStyles.button} disabled={busy} onClick={()=>fileRef.current?.click()}><ZoeFileGlyph name="upload"/> Upload from computer</button>
    <button type="button" className={mediaStyles.button} disabled={busy} onClick={()=>{setView("library");void list(null);}}><ZoeFileGlyph name="folder"/> Choose from project files</button>
   </>:<>
    <button type="button" className={mediaStyles.button} disabled={busy} onClick={()=>setView("choose")}>Back</button>
    <div className={mediaStyles.grid}>{items.filter(eligible).map(asset=><button type="button" key={asset.id} className={mediaStyles.button} disabled={busy} onClick={()=>onSelect(asset)}><img className={mediaStyles.thumbnail} src={asset.thumbnailPath??asset.previewPath} alt="" loading="lazy"/><span className={mediaStyles.cardLabel}>{asset.organization?.displayName??projectAssetDefaultName(asset)}</span></button>)}</div>
    {!busy&&!items.some(eligible)&&<p>No compatible images on this page.</p>}
    {cursor&&<button type="button" className={mediaStyles.button} disabled={busy} onClick={()=>void list(cursor)}>Load more</button>}
    {error&&!cursor&&<button type="button" className={mediaStyles.button} disabled={busy} onClick={()=>void list(null)}>Retry</button>}
   </>}
   {busy&&<p role="status">{view==="library"?"Loading images…":"Uploading image…"}</p>}
   {error&&<p role="alert">{error}</p>}
   <p className={mediaStyles.note}>PNG, JPEG or WebP, up to 5 MB. The selected image will be public when the site is published.</p>
  </div>
 </ZoeProjectPopup>;
}

export default function NativeSeoSettings({projectId,hosted,blocked=false}:{projectId:string;hosted:boolean;blocked?:boolean}) {
 const [settings,setSettings]=useState<ProjectSeoSettings|null>(null),[saved,setSaved]=useState<ProjectSeoSettings|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [sourceVersion,setSourceVersion]=useState(0),[picker,setPicker]=useState(false),[selected,setSelected]=useState<PrivateProjectMedia|null>(null);
 const saveLock=useRef(false);
 const endpoint=`/api/build/projects/${encodeURIComponent(projectId)}/seo`;
 const activeEndpoint=useRef(endpoint);activeEndpoint.current=endpoint;
 useEffect(()=>{const c=new AbortController();setLoading(true);setSelected(null);setError("");void fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal:c.signal}).then(async r=>{const data=await r.json();if(!r.ok||data?.ok!==true||!Number.isSafeInteger(data.sourceVersion))throw Error("SEO settings could not be loaded.");if(!c.signal.aborted){setSettings(data.settings);setSaved(data.settings);setSourceVersion(data.sourceVersion);}}).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:"SEO settings unavailable.");}).finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();},[endpoint]);
 if(loading)return <section className={styles.page}><h2>SEO &amp; analytics</h2><p>Loading SEO settings…</p></section>;
 if(!settings||!saved)return <section className={styles.page}><h2>SEO &amp; analytics</h2><p role="alert">{error||"SEO settings unavailable."}</p></section>;
 const update=(patch:Partial<ProjectSeoSettings>)=>setSettings(current=>current?{...current,...patch}:current);
 const savedAssetId=assetFromPath(settings.socialImagePath);
 const preview=selected?.previewPath??(savedAssetId?privateMediaPath(projectId,savedAssetId):null);
 async function save(image=selected,mode:SeoSaveMode="all"){
  if(blocked||saveLock.current||!saved||!settings)return;
  if(image&&sourceVersion<1){setError("Generate and save your website before saving a social image.");return;}
  saveLock.current=true;setBusy(true);setError("");setMessage("");
  try{
   const response=await fetch(endpoint,{method:"PATCH",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(seoSavePayload(saved,settings,image?.id??null,sourceVersion,mode))});
   const data=await response.json().catch(()=>null);
   if(activeEndpoint.current!==endpoint)return;
   if(!response.ok||data?.ok!==true||!Number.isSafeInteger(data.sourceVersion))throw Error(data?.code==="SEO_CONFLICT"||data?.code==="SEO_IMAGE_SOURCE_CONFLICT"?"Settings or source changed. Reload and try again.":data?.code==="SEO_IMAGE_SOURCE_REQUIRED"?"Generate and save the website first, or reload the latest source.":data?.code==="SEO_IMAGE_UNAVAILABLE"?"This image is no longer available. Choose another image.":"SEO settings could not be saved. Refresh before retrying.");
   if(!data.settings||typeof data.settings!=="object"||(image&&assetFromPath(data.settings.socialImagePath)!==image.id)||(mode==="remove"&&data.settings.socialImagePath!==null))throw Error("SEO image save could not be confirmed. Refresh before retrying.");
   setSaved(data.settings);setSettings(current=>current?mergeSeoSaveResult(current,data.settings,mode):current);setSelected(null);setSourceVersion(data.sourceVersion);
   if(data.sourceVersion!==sourceVersion)window.dispatchEvent(new CustomEvent(ZOE_MEDIA_REPLACEMENT_SAVED,{detail:{buildProjectId:projectId,sourceVersion:data.sourceVersion}}));
   setMessage(mode==="image"?"Social sharing image saved. Publish to update your website.":mode==="remove"?"Social sharing image removed. Publish to apply the change.":hosted?"SEO settings saved. Publish the latest version to update the social image.":"SEO settings saved.");
  }catch(e){if(activeEndpoint.current===endpoint)setError(e instanceof Error?e.message:"SEO settings could not be saved.");}finally{saveLock.current=false;setBusy(false);}
 }
 return <section className={styles.page}>
  <h2>SEO &amp; analytics</h2>
  <label className={styles.fieldLabel}>Page title<input className={styles.textInput} value={settings.title} maxLength={120} onChange={e=>update({title:e.target.value})} disabled={busy}/></label>
  <label className={styles.fieldLabel}>Description<textarea className={styles.textInput} value={settings.description??""} maxLength={320} rows={4} onChange={e=>update({description:e.target.value||null})} disabled={busy}/></label>
  {hosted&&<div className={styles.fieldLabel}>Social sharing image
   {preview&&<img src={preview} alt="Selected social sharing image" style={{maxWidth:"100%",width:320,aspectRatio:"1.91",objectFit:"contain",borderRadius:8}}/>}
   {!preview&&settings.socialImagePath&&<p>Existing published image selected.</p>}
   <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
    <button type="button" className={styles.control} disabled={busy||blocked||sourceVersion<1} onClick={()=>setPicker(true)}><ZoeFileGlyph name="upload"/> {selected||settings.socialImagePath?"Change image":"Upload image"}</button>
    {(selected||settings.socialImagePath)&&<button type="button" className={styles.control} disabled={busy||blocked} onClick={()=>void save(null,"remove")}>Remove</button>}
   </div>
   {selected&&<p role="status">{busy?"Saving social sharing image…":"Image not saved yet. Use Save SEO settings to retry."}</p>}
   <p>Recommended: 1200 × 630 pixels. Publish to apply your changes.</p>
   {sourceVersion<1&&<p>Generate and save your website before saving a social image.</p>}
  </div>}
  <label className={styles.fieldLabel}>Search visibility<select className={styles.textInput} value={settings.robots} onChange={e=>update({robots:e.target.value as ProjectSeoSettings["robots"]})} disabled={busy}><option value="index,follow">Index this site</option><option value="noindex,nofollow">Hide from search engines</option></select></label>
  <label className={styles.checkboxLabel}><input type="checkbox" checked={settings.sitemapEnabled} onChange={e=>update({sitemapEnabled:e.target.checked})} disabled={busy}/> Include the site in native sitemap management</label>
  <button type="button" className={styles.control} disabled={busy||blocked||Boolean(selected&&sourceVersion<1)} onClick={()=>void save()}>{busy?"Saving…":"Save SEO settings"}</button>
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  {picker&&<SocialImagePicker projectId={projectId} onSelect={asset=>{setSelected(asset);setPicker(false);void save(asset,"image");}} onDismiss={()=>setPicker(false)}/>}
 </section>;
}
