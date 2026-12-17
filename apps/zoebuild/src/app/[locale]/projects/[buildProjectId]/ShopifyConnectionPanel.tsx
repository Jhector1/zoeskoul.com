"use client";

import { useState } from "react";
import {SHOPIFY_PREVIEW_CAPABILITIES,shopifyPreviewRouted,type CommerceRouteObservation} from "@/lib/commerce/shopifyPreviewRouting";
import styles from "./ShopifyConnectionPanel.module.css";

type Connection = Readonly<{
  provider: string;
  environment: "test" | "live";
  status: string;
  storefrontConfigured?: boolean;
}>;

const SHOP = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;

type Props = Readonly<{
  buildProjectId: string;
  available: boolean;
  connections: readonly Connection[];
  routes?: readonly CommerceRouteObservation[];
  onChanged: () => void;
}>;
export default function ShopifyConnectionPanel(props:Props){return <ShopifyConnectionPanelBody key={props.buildProjectId} {...props}/>;}
function ShopifyConnectionPanelBody(props:Props) {
  const [contentAccess,setContentAccess]=useState(false);
  const [metaobjectWriteAccess,setMetaobjectWriteAccess]=useState(false);
  const [productMetadataAccess,setProductMetadataAccess]=useState(false);
  const [filePublishAccess,setFilePublishAccess]=useState(false);
  const [writeMethod,setWriteMethod]=useState("definitions.create");
  const [writeInput,setWriteInput]=useState("");
  const [confirmShop,setConfirmShop]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const [receiptId,setReceiptId]=useState("");
  const [metadataId,setMetadataId]=useState("");const [metadataNamespace,setMetadataNamespace]=useState("custom");const [metadataKey,setMetadataKey]=useState("");
  const [content,setContent]=useState<{nodes:unknown[];pageInfo:{hasNextPage:boolean;endCursor:string|null}}|null>(null);
  const [contentMethod,setContentMethod]=useState<"files.list"|"definitions.list"|"entries.list"|"productMetafields.inspect">("files.list");
  const [contentType,setContentType]=useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const test = props.connections.find((connection) =>
    connection.provider === "shopify" && connection.environment === "test",
  );
  const connected = test?.status === "active";
  const ready = connected && test.storefrontConfigured === true;
  const routed=shopifyPreviewRouted(props.routes??[]);

  async function disconnect() {
    if (!connected || pending) return;
    setPending(true);
    setMessage(null);
    setContent(null);
    try {
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers/shopify/connection`,
        {
          method: "DELETE", credentials: "same-origin", cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ environment: "test" }),
        },
      );
      const payload = await response.json().catch(() => null) as { ok?: boolean } | null;
      if (!response.ok || !payload?.ok) throw new Error("Shopify could not be disconnected.");
      props.onChanged();
      setMessage("Shopify disconnected from this project.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to disconnect Shopify.");
    } finally {
      setPending(false);
    }
  }

  async function activatePreview() {
    if(!ready||routed||pending||!props.routes)return;
    setPending(true);setMessage(null);
    try{
      const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers`,{
        method:"PATCH",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({provider:"shopify",environment:"test",capabilities:SHOPIFY_PREVIEW_CAPABILITIES}),
      });
      const payload=await response.json().catch(()=>null);
      if(!response.ok||payload?.ok!==true||!Array.isArray(payload.store?.routes)||!shopifyPreviewRouted(payload.store.routes))throw new Error("Shopify preview routing could not be confirmed.");
      props.onChanged();setMessage("Shopify selected for preview. Live routing unchanged.");
    }catch{setMessage("Shopify preview routing could not be confirmed. Refresh status before retrying.");}
    finally{setPending(false);}
  }

  async function browseContent(after?:string){
    if(!connected||pending)return;setPending(true);setMessage(null);setContent(null);
    try{const query=new URLSearchParams({method:contentMethod});if(contentMethod==="productMetafields.inspect"){query.set("id",metadataId);query.set("namespace",metadataNamespace);query.set("key",metadataKey);}else query.set("first","10");if(contentMethod==="entries.list")query.set("type",contentType);if(after)query.set("after",after);
      const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers/shopify/connection?${query}`,{credentials:"same-origin",cache:"no-store"});
      const payload=await response.json();if(!response.ok||payload?.ok!==true||!Array.isArray(payload.result?.nodes))throw new Error(payload?.code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?"Reconnect with content read access enabled.":"Shopify content could not be read.");setContent(payload.result);
    }catch(e){setMessage(e instanceof Error?e.message:"Shopify content could not be read.");}finally{setPending(false);}
  }
  async function inspectReceipt(){
    if(pending||!connected||! /^[a-f0-9]{64}$/.test(receiptId))return;
    setPending(true);setMessage(null);
    try{const query=new URLSearchParams({method:"operation.status",operationId:receiptId});const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers/shopify/connection?${query}`,{credentials:"same-origin",cache:"no-store"});const payload=await response.json();if(!response.ok||payload?.ok!==true)throw Error("Receipt unavailable for the current store and permissions.");const r=payload.result;setMessage(r.state==="confirmed"?`Previously confirmed: ${JSON.stringify(r.result)}. This is a historical receipt, not current Shopify state.`:"Dispatch in progress or outcome unresolved. Inspect Shopify before making any further changes; this request will not be replayed.");}catch{setMessage("Receipt unavailable for the current store and permissions.");}finally{setPending(false);}
  }
  async function writeContent(){
    if(!connected||pending||!confirmed||!SHOP.test(confirmShop))return;
    let input:unknown;try{input=JSON.parse(writeInput);}catch{setMessage("Enter valid content JSON.");return;}
    setPending(true);setConfirmed(false);setMessage(null);setContent(null);
    try{const response=await fetch(`/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers/shopify/connection`,{method:"PATCH",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({method:writeMethod,shop:confirmShop,confirmed:true,input})});const payload=await response.json();if(typeof payload?.operationId==="string"&&/^[a-f0-9]{64}$/.test(payload.operationId))setReceiptId(payload.operationId);if(!response.ok||payload?.ok!==true){setMessage(payload?.code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?"Reconnect with the required write permission.":payload?.code==="SHOPIFY_CONTENT_CONFLICT"?"Content changed. Read it again before editing.":`Change not confirmed. Inspect Shopify before attempting again.${typeof payload?.operationId==="string"?` Receipt: ${payload.operationId}`:""}`);return;}setMessage(`Shopify ${payload.replayed===true?"previously confirmed":"confirmed"} the change: ${JSON.stringify(payload.result)}. Receipt: ${payload.operationId}`);setWriteInput("");}
    catch{setMessage("Outcome unknown. Inspect Shopify before attempting again.");}finally{setPending(false);}
  }
  async function connect() {
    if(pending||!props.available)return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(props.buildProjectId)}/commerce/providers/shopify/oauth/test/start`,
        {
          method: "POST", credentials: "same-origin", cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contentAccess, metaobjectWriteAccess, productMetadataAccess, filePublishAccess }),
        },
      );
      const payload = await response.json().catch(() => null) as
        | { ok?: boolean; authorization?: {kind?:string;url?:string}; code?: string }
        | null;
      if (!response.ok || !payload?.ok || payload.authorization?.kind!=="redirect"||typeof payload.authorization.url!=="string") {
        throw new Error(payload?.code==="SHOPIFY_INSTALL_NOT_CONFIGURED"?"Shopify installation is not configured or your session has expired.":payload?.code==="SHOPIFY_OAUTH_NOT_CONFIGURED"?"The ZoeBuild Shopify app ID and secret are not configured on this server.":payload?.code==="BUILD_AUTH_REQUIRED"?"Reconnect your ZoeBuild session before authorizing Shopify.":payload?.code==="BUILD_FORBIDDEN"?"Shopify authorization requires the configured ZoeBuild HTTPS editor origin.":payload?.code==="SHOPIFY_OAUTH_RATE_LIMITED"?"Too many authorization requests. Try again later.":"Shopify authorization could not begin. Verify your ZoeBuild HTTPS origin and app configuration.");
      }
      const authorization = new URL(payload.authorization.url);
      if(authorization.protocol!=="https:"||authorization.username||authorization.password||authorization.port||!["apps.shopify.com","admin.shopify.com"].includes(authorization.hostname))throw Error("Invalid Shopify installation URL.");
      window.location.assign(authorization.href);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to connect Shopify.");
      setPending(false);
    }
  }

  return (
    <section className={styles.card} aria-label="Shopify connection">
      <div className={styles.topline}>
        <div>
          <h3 className={styles.providerHeading}><span className={styles.providerMark} aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="https://cdn.simpleicons.org/shopify" alt="" width="17" height="17" referrerPolicy="no-referrer"/></span>Shopify</h3>
          <p>Connect your store securely. No API keys to copy.</p>
        </div>
        {ready ? (
          <span className={styles.ready} title="Shopify is authorized and Storefront access is configured">
            <span aria-hidden="true">✓</span> Connected
          </span>
        ) : (
          <span className={styles.inactive}>{connected ? "Setup incomplete" : "Not connected"}</span>
        )}
      </div>
      <div className={styles.content}>
        <button type="button" onClick={()=>void connect()} disabled={pending||!props.available} className={styles.connectButton}>{pending?"Opening Shopify…":ready?"Reconnect Shopify":"Connect Shopify"}</button>
        <details className={styles.permissions}><summary>Optional permissions</summary>
        <label className={styles.help}><input type="checkbox" checked={filePublishAccess} disabled={pending} onChange={e=>setFilePublishAccess(e.target.checked)}/> Allow explicit project media publishing to Shopify Files</label>
        <label className={styles.help}><input type="checkbox" checked={contentAccess} disabled={pending} onChange={e=>setContentAccess(e.target.checked)}/> Request Shopify content read access (Files, Metaobjects and storefront content; Zoe AI may inspect ready media references and schema metadata for your requested website work)</label>
        <label className={styles.help}><input type="checkbox" checked={metaobjectWriteAccess} disabled={pending} onChange={e=>setMetaobjectWriteAccess(e.target.checked)}/> Request Metaobject schema and entry write access</label>
        <label className={styles.help}><input type="checkbox" checked={productMetadataAccess} disabled={pending} onChange={e=>setProductMetadataAccess(e.target.checked)}/> Request product read/write scope for Metafields (Shopify grants broader product permission)</label>
        </details>
        {connected?<div>
          <label>Shopify content <select value={contentMethod} disabled={pending} onChange={e=>{setContentMethod(e.target.value as typeof contentMethod);setContent(null);}}><option value="files.list">Files</option><option value="definitions.list">Metaobject definitions</option><option value="entries.list">Metaobject entries</option><option value="productMetafields.inspect">Product Metafield and write digest</option></select></label>
          {contentMethod==="entries.list"?<input aria-label="Metaobject type" value={contentType} onChange={e=>{setContentType(e.target.value);setContent(null);}} disabled={pending}/>:null}
          {contentMethod==="productMetafields.inspect"?<div><input aria-label="Product GID" value={metadataId} onChange={e=>{setMetadataId(e.target.value);setContent(null);}}/><input aria-label="Metafield namespace" value={metadataNamespace} onChange={e=>{setMetadataNamespace(e.target.value);setContent(null);}}/><input aria-label="Metafield key" value={metadataKey} onChange={e=>{setMetadataKey(e.target.value);setContent(null);}}/></div>:null}
          <button type="button" disabled={pending} onClick={()=>void browseContent()}>Browse content</button>
          {content?<><pre style={{maxHeight:240,overflow:"auto",whiteSpace:"pre-wrap"}}>{JSON.stringify(content.nodes,null,2)}</pre>{content.pageInfo.hasNextPage&&content.pageInfo.endCursor?<button type="button" disabled={pending} onClick={()=>void browseContent(content.pageInfo.endCursor!)}>Next page</button>:null}</>:null}
        </div>:null}
        {connected?<details><summary>Manage Shopify content (advanced)</summary>
          <p>These changes affect the connected Shopify store, even in ZoeBuild test mode. New entries are requested as drafts. Entry updates patch existing fields; concurrent edits can still race.</p>
          <label>Operation <select disabled={pending} value={writeMethod} onChange={e=>{setWriteMethod(e.target.value);setConfirmed(false);setWriteInput("");}}><option value="definitions.create">Create definition</option><option value="entries.create">Create draft entry</option><option value="entries.update">Update entry fields</option><option value="productMetafields.set">Set product Metafield</option></select></label>
          <button type="button" disabled={pending} onClick={()=>{const samples:Record<string,unknown>={"definitions.create":{type:"homepage_banner",name:"Homepage banner",publicRead:false,fieldDefinitions:[{key:"heading",name:"Heading",type:"single_line_text_field",required:true}]},"entries.create":{type:"homepage_banner",handle:"home",fields:[{key:"heading",value:"Welcome"}]},"entries.update":{id:"",fields:[{key:"heading",value:"New heading"}],expectedFields:[{key:"heading",value:"Existing heading"}]},"productMetafields.set":{ownerId:"",namespace:"custom",key:"size",type:"single_line_text_field",value:"Large",compareDigest:null}};setWriteInput(JSON.stringify(samples[writeMethod],null,2));setConfirmed(false);}}>Load example (review and edit)</button>
          <p>Use null compareDigest only when creating a missing Metafield. For an existing value, copy its current digest from the content browser.</p>
          <textarea aria-label="Content change JSON" rows={8} value={writeInput} disabled={pending} onChange={e=>{setWriteInput(e.target.value);setConfirmed(false);}}/>
          <label>Confirm exact Shopify store <input value={confirmShop} placeholder="your-store.myshopify.com" disabled={pending} onChange={e=>{setConfirmShop(e.target.value);setConfirmed(false);}}/></label>
          <label><input type="checkbox" checked={confirmed} disabled={pending} onChange={e=>setConfirmed(e.target.checked)}/> I approve this exact content change on this store.</label>
          <button type="button" disabled={pending||!confirmed||!SHOP.test(confirmShop)||!writeInput.trim()} onClick={()=>void writeContent()}>Apply content change</button>
          <label>Operation receipt <input value={receiptId} disabled={pending} onChange={e=>setReceiptId(e.target.value.trim())}/></label><button type="button" disabled={pending||! /^[a-f0-9]{64}$/.test(receiptId)} onClick={()=>void inspectReceipt()}>Check receipt (read only)</button>
        </details>:null}
        {connected ? (
          <button className={styles.disconnect} type="button" disabled={pending} onClick={() => void disconnect()}>
            Disconnect Shopify from this project
          </button>
        ) : null}
        {ready&&props.routes?<div>
          {routed?<p role="status">Shopify is selected for preview commerce.</p>:<button type="button" disabled={pending} onClick={()=>void activatePreview()}>Use Shopify for preview</button>}
          {!routed?<p className={styles.help}>This selects Shopify for products, inventory, cart, orders, checkout and payments in the test environment only. It does not migrate existing commerce records or change live routing.</p>:null}
        </div>:null}
        <p className={styles.help}>
          The Shopify app is authorized per merchant and project. Test and live credentials never cross environments.
          Connecting does not activate Shopify checkout or change the current store routes.
        </p>
        {!props.available ? (
          <p className={styles.warning} role="status">Shopify connection is not available on this server yet.</p>
        ) : null}
        {connected && !ready ? (
          <p className={styles.warning} role="status">Authorization exists, but Storefront setup is incomplete. Reconnect to retry secure setup.</p>
        ) : null}
        {message ? <p className={styles.warning} role="alert">{message}</p> : null}
      </div>
    </section>
  );
}
