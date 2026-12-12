"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import {privateMediaPath,readPrivateProjectMediaPage,type PrivateProjectMedia} from "./projectMediaClient";
import ShopifyMediaLibrary from "./ShopifyMediaLibrary";
import {SHOPIFY_PUBLISH_SHOP} from "@/lib/commerce/shopifyFilePublishContract";
import styles from "./ProjectMediaLibrary.module.css";
import {ZOE_MEDIA_IMPORT,ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";

const MAX_UPLOAD_BYTES=20*1024*1024;
const SMALL_PREVIEW_BYTES=256*1024;

/** Project-owned images, shared by Code and ZoeAI chat. Never injects an R2/public URL. */
type Props={buildProjectId:string;context:"code"|"chat"};
export default function ProjectMediaLibrary(props:Props){return <ProjectMediaLibraryBody key={props.buildProjectId} {...props}/>;}
function ProjectMediaLibraryBody({buildProjectId,context}:Props) {
  const [open,setOpen]=useState(false);
  const [items,setItems]=useState<readonly PrivateProjectMedia[]>([]);
  const [tab,setTab]=useState<"project"|"shopify">("project");
  const [publishAsset,setPublishAsset]=useState<string|null>(null);
  const [publishShop,setPublishShop]=useState("");
  const [publishConfirmed,setPublishConfirmed]=useState(false);
  const [publishing,setPublishing]=useState(false);
  const [nextCursor,setNextCursor]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [status,setStatus]=useState<string|null>(null);
  const fileRef=useRef<HTMLInputElement>(null);
  const triggerRef=useRef<HTMLButtonElement>(null);
  const dialogRef=useRef<HTMLDialogElement>(null);
  const requestEpoch=useRef(0);

  const load=useCallback(async (cursor:string|null,replace:boolean)=>{
    const epoch=++requestEpoch.current;
    setBusy(true);setError(null);
    try {
      const endpoint=privateMediaPath(buildProjectId)+(cursor?`?cursor=${encodeURIComponent(cursor)}`:"");
      const response=await fetch(endpoint,{method:"GET",credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw new Error(response.status===401?"Sign in again to view project images.":"Project images are temporarily unavailable.");
      const page=readPrivateProjectMediaPage(await response.json(),buildProjectId);
      if(requestEpoch.current!==epoch)return;
      setItems(previous=>replace?page.items:[...previous,...page.items.filter(i=>!previous.some(old=>old.id===i.id))]);
      setNextCursor(page.nextCursor);
    } catch(e) {
      if(requestEpoch.current===epoch)setError(e instanceof Error?e.message:"Unable to list project images.");
    } finally {if(requestEpoch.current===epoch)setBusy(false);}
  },[buildProjectId]);

  useEffect(()=>{
    if(!open){requestEpoch.current++;return;}
    setItems([]);setNextCursor(null);setStatus(null);
    void load(null,true);
    return ()=>{requestEpoch.current++;};
  },[open,buildProjectId,load]);

  useEffect(()=>{
    const dlg=dialogRef.current;
    if(!dlg)return;
    if(open && !dlg.open)dlg.showModal();
    if(!open && dlg.open)dlg.close();
    return ()=>{if(dlg.open)dlg.close();};
  },[open]);

  const upload=async (file:File|undefined)=>{
    if(!file)return;
    setStatus(null);setError(null);
    if(file.type!=="image/png"){
      setError("PNG files are supported for upload in this version.");return;
    }
    if(file.size===0 || file.size>MAX_UPLOAD_BYTES){
      setError("Choose a PNG image between 1 byte and 20 MB.");return;
    }
    setUploading(true);
    try {
      const response=await fetch(privateMediaPath(buildProjectId),{
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"image/png"},body:file,
      });
      const payload:unknown=await response.json().catch(()=>null);
      if(!response.ok || !payload || typeof payload!=="object" || (payload as {ok?:boolean}).ok!==true)
        throw new Error(response.status===429?"Upload limit reached. Try again later.":"Image upload failed. Please retry.");
      setStatus("Image saved privately to this project.");
      window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
      if(open)await load(null,true);
    } catch(e){setError(e instanceof Error?e.message:"Image upload failed.");}
    finally {setUploading(false);if(fileRef.current)fileRef.current.value="";}
  };

  const publish=async()=>{
    if(!publishAsset||publishing||!publishConfirmed||!SHOPIFY_PUBLISH_SHOP.test(publishShop))return;
    setPublishing(true);setPublishConfirmed(false);setError(null);setStatus(null);
    try{const response=await fetch(`/api/build/projects/${encodeURIComponent(buildProjectId)}/commerce/providers/shopify/connection`,{method:"PATCH",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({method:"files.publish",shop:publishShop,confirmed:true,input:{assetId:publishAsset}})});const payload=await response.json();if(!response.ok||payload?.ok!==true){setError(payload?.code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?"Reconnect Shopify with Files publishing access.":`Upload not confirmed. Inspect Shopify Files before trying again; an earlier request may have completed.${typeof payload?.filename==="string"?` Search: ${payload.filename}`:""}${typeof payload?.operationId==="string"?` Receipt: ${payload.operationId}`:""}`);return;}setStatus(`Shopify file: ${payload.result.id} (${payload.result.status}). Search: ${payload.result.filename}. ${payload.replayed===true?"Previous receipt; check current status in Files.":"Check Files for readiness."} Receipt: ${payload.operationId}. Original retained privately.`);setPublishAsset(null);}
    catch{setError("Upload outcome unknown. Inspect Shopify Files before trying again.");}finally{setPublishing(false);}
  };
  return <div className={styles.root} data-zoebuild-project-media={context}>
    <button type="button" ref={triggerRef} className={styles.trigger} aria-haspopup="dialog"
      aria-label={context==="code"?"Open project image assets":"Open project images from ZoeAI chat"}
      onClick={()=>setOpen(true)}>
      <span aria-hidden="true">▧</span> {context==="code"?"Assets":"Images"}
    </button>
    <dialog ref={dialogRef} className={styles.dialog} aria-label="Private project media library"
      onCancel={e=>{if(publishing)e.preventDefault();}} onClose={()=>{setOpen(false);setPublishAsset(null);setPublishConfirmed(false);triggerRef.current?.focus();}}>
      <div className={styles.dialogTop}>
        <strong>Project images</strong>
        <div className={styles.toolbar}>
          <button type="button" className={styles.button} disabled={publishing} onClick={()=>{dialogRef.current?.close();}} aria-label="Close project images">Close</button>
        </div>
      </div>
      <div className={styles.toolbar} aria-label="Media source"><button type="button" className={styles.button} aria-pressed={tab==="project"} disabled={publishing} onClick={()=>setTab("project")}>Project media</button><button type="button" className={styles.button} aria-pressed={tab==="shopify"} disabled={publishing} onClick={()=>setTab("shopify")}>Shopify Files</button></div>
      {tab==="shopify"?<ShopifyMediaLibrary key={buildProjectId} buildProjectId={buildProjectId}/>:<section className={styles.panel} aria-label="Images saved to this project">
        <p className={styles.note}>View private images, or explicitly copy a PNG into the application. Use in app requires Save before preview updates; originals remain private in R2.</p>
        <div className={styles.toolbar}>
          <input type="file" accept="image/png" ref={fileRef} className={styles.input}
            aria-label="Choose PNG image" onChange={event=>{void upload(event.target.files?.[0]);}} />
          <button type="button" className={styles.button} disabled={uploading}
            onClick={()=>fileRef.current?.click()}>{uploading?"Uploading…":"Upload PNG"}</button>
          <button type="button" className={styles.button} disabled={busy||uploading}
            onClick={()=>void load(null,true)}>Refresh</button>
        </div>
        {status?<p className={styles.status} role="status">{status}</p>:null}
        {error?<p className={styles.error} role="alert">{error}</p>:null}
        {busy&&items.length===0?<p className={styles.status} role="status">Loading images…</p>:null}
        {!busy&&items.length===0&&!error?<p className={styles.note}>No images saved to this project yet.</p>:null}
        {items.length>0?<div className={styles.grid}>
          {items.map(asset=><div key={asset.id} className={styles.card}>
            <a className={styles.button} href={asset.previewPath} target="_blank" rel="noopener noreferrer"
              aria-label={`Open private ${asset.kind} ${asset.id.slice(-8)}`}>
              {asset.kind==="image"&&asset.byteLength<=SMALL_PREVIEW_BYTES
                ?<img className={styles.thumbnail} src={asset.previewPath} alt={asset.altText??"Project image"} loading="lazy" />
                :<span className={styles.placeholder} aria-hidden="true">▧</span>}
              <span className={styles.cardLabel} title={asset.id}>{asset.altText||asset.id.slice(-12)}</span>
              <span className={styles.cardMeta}>{asset.origin} · {Math.ceil(asset.byteLength/1024)} KB</span>
            </a>
            {asset.kind==="video"?<span className={styles.cardMeta}>Generated video</span>:null}
            {asset.mimeType!=="image/avif"?<button type="button" className={styles.button} disabled={publishing} onClick={()=>{setPublishAsset(asset.id);setPublishConfirmed(false);setPublishShop("");setStatus(null);setError(null);}}>Publish to Shopify</button>:null}
            {asset.kind==="image"&&asset.mimeType==="image/png" && asset.byteLength<=5*1024*1024 ? <div className={styles.toolbar}>
              <button type="button" className={styles.button} disabled={publishing} onClick={()=>{
                window.dispatchEvent(new CustomEvent(ZOE_MEDIA_IMPORT,{detail:{buildProjectId,assetId:asset.id,replaceSelected:false}}));
                dialogRef.current?.close();
              }}>Use in app</button>
              <button type="button" className={styles.button} disabled={publishing} onClick={()=>{
                window.dispatchEvent(new CustomEvent(ZOE_MEDIA_IMPORT,{detail:{buildProjectId,assetId:asset.id,replaceSelected:true}}));
                dialogRef.current?.close();
              }}>Replace selected app PNG</button>
            </div>:null}
          </div>)}
        </div>:null}
        {publishAsset?<div className={styles.card}><strong>Publish selected asset to Shopify Files</strong><code>{publishAsset}</code><label>Confirm actual store hostname <input value={publishShop} disabled={publishing} placeholder="your-store.myshopify.com" onChange={e=>{setPublishShop(e.target.value.trim().toLowerCase());setPublishConfirmed(false);}}/></label><label><input type="checkbox" checked={publishConfirmed} disabled={publishing} onChange={e=>setPublishConfirmed(e.target.checked)}/> I authorize copying this private media into this real Shopify store. It may become publicly accessible.</label><div className={styles.toolbar}><button type="button" className={styles.button} disabled={publishing||!publishConfirmed||!SHOPIFY_PUBLISH_SHOP.test(publishShop)} onClick={()=>void publish()}>{publishing?"Publishing…":"Publish selected asset"}</button><button type="button" className={styles.button} disabled={publishing} onClick={()=>{setPublishAsset(null);setPublishConfirmed(false);}}>Cancel</button></div></div>:null}
        {nextCursor?<button type="button" className={styles.button} disabled={busy}
          onClick={()=>void load(nextCursor,false)}>{busy?"Loading…":"Load more"}</button>:null}
      </section>}
    </dialog>
  </div>;

}
