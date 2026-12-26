"use client";

import {useEffect,useId,useRef,useState} from "react";
import {useProjectPublishing} from "@/components/builder/PublishProjectButton";
import {HOSTED_CUSTOM_DOMAIN_LIMIT,HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT} from "@/lib/build/hostedCustomDomainPair";
import {customDomainNeedsVerification} from "@/lib/build/customDomainPublicLink";
import {zoeBillingUrl} from "@/lib/build/zoeAiBillingAction";
import {
  canConnectDomain,customerDomainInput,customDomainInputError,displayDomainStatus,domainCommandBody,domainStatus,getCounterpart,getDomainDnsInstructions,platformDomainPresentation,
  type CustomDomainDnsRecord,type CustomDomainSettingsView,type CustomDomainView,type DomainAction,type DomainRedirectView,
} from "./customDomainPresentation";
import styles from "./CustomDomainSettings.module.css";

const icons={
  globe:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2c-6 6-6 14 0 20 M12 2c6 6 6 14 0 20",
  plus:"M12 5v14M5 12h14",
  refresh:"M20 7v5h-5M4 17v-5h5 M5.1 10a7.5 7.5 0 0 1 12.8-4L20 9 M4 15l2.1 3A7.5 7.5 0 0 0 19 14",
  open:"M14 4h6v6m0-6-9 9 M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  copy:"M8 8h10a2 2 0 0 1 2 2v10H10a2 2 0 0 1-2-2z M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2",
  check:"m5 12 4 4L19 6",
  chevron:"m6 9 6 6 6-6",
  close:"m6 6 12 12M18 6 6 18",
  trash:"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  alert:"M12 8v5m0 3h.01M12 3 2 21h20L12 3z",
  info:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 11v6m0-10h.01",
} as const;

function Icon({name}:{name:keyof typeof icons}){
  return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}

function CopyButton({value,label}:{value:string;label:string}){
  const [status,setStatus]=useState<"idle"|"copied"|"error">("idle");
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const copyAttempt=useRef(0);
  useEffect(()=>()=>{copyAttempt.current++;if(timer.current)clearTimeout(timer.current);},[]);
  async function copy(){
    const attempt=++copyAttempt.current;
    if(timer.current)clearTimeout(timer.current);
    let result:"copied"|"error";
    try{
      if(!navigator.clipboard?.writeText)throw Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      result="copied";
    }catch{result="error";}
    if(attempt!==copyAttempt.current)return;
    setStatus(result);
    timer.current=setTimeout(()=>setStatus("idle"),2500);
  }
  return <span className={styles.copyWrap}>
    <button type="button" className={styles.iconButton} data-copied={status==="copied"} onClick={()=>void copy()} title={status==="copied"?"Copied!":label} aria-label={label}><Icon name={status==="copied"?"check":"copy"}/></button>
    <span role="status" className={status==="idle"?styles.srOnly:styles.copyFeedback}>{status==="copied"?"Copied":status==="error"?"Select text to copy":""}</span>
  </span>;
}

function DnsRecord({record}:{record:CustomDomainDnsRecord}){
  return <div className={styles.dnsRow}>
    <span className={styles.recordType}>{record.type}</span>
    <div className={styles.recordCell}>
      <span className={styles.mobileLabel}>Name</span>
      <code>{record.name}</code><CopyButton value={record.name} label={`Copy DNS name ${record.name}`}/>
    </div>
    <div className={styles.recordCell}>
      <span className={styles.mobileLabel}>Value</span>
      <code>{record.value}</code><CopyButton value={record.value} label={`Copy ${record.type} value for ${record.name}`}/>
    </div>
  </div>;
}

function DomainRouting({hostname,rule,disabled,onSave}:{hostname:string;rule?:DomainRedirectView;disabled:boolean;onSave:(destination:string|null)=>void}){
 const [editing,setEditing]=useState(false),[value,setValue]=useState(rule?.destination??"");
 const [mode,setMode]=useState<"serve"|"redirect">(rule?"redirect":"serve");
 function open(){setValue(rule?.destination??"");setMode(rule?"redirect":"serve");setEditing(true);}
 return <div className={styles.domainRouting}>
  <div className={styles.routingSummary}><span>{rule?"307 redirect":"Serve website"}{rule?<span className={styles.redirectDestination}> → {rule.destination}</span>:null}</span><button type="button" className={styles.button} disabled={disabled} onClick={()=>editing?setEditing(false):open()} aria-expanded={editing} aria-label={`Configure routing for ${hostname}`}>{editing?"Cancel":"Routing"}</button></div>
  {editing?<form className={styles.redirectForm} onSubmit={event=>{event.preventDefault();onSave(mode==="redirect"?value:null);setEditing(false);}}>
   <label>Action<select value={mode} onChange={e=>setMode(e.target.value==="redirect"?"redirect":"serve")} disabled={disabled}><option value="serve">Serve published website</option><option value="redirect">307 temporary redirect</option></select></label>
   {mode==="redirect"?<><label>Destination domain<input value={value} onChange={e=>setValue(e.target.value)} placeholder="https://example.com" autoCapitalize="none" spellCheck={false} required disabled={disabled}/></label><p>Project addresses keep the path and query. External addresses receive only a redirect to their HTTPS homepage.</p></>:null}
   <div className={styles.formActions}><button type="submit" className={styles.button} disabled={disabled||mode==="redirect"&&!value.trim()}>Save routing</button></div>
  </form>:null}
 </div>;
}

function DomainCard({domain,primaryHostname,redirectEnabled,canRemove,canRetry,onRemove,onRetry,autoVerifying,routing}:{domain:CustomDomainView;primaryHostname:string|null;redirectEnabled:boolean;canRemove:boolean;canRetry:boolean;onRemove:()=>void;onRetry:()=>void;autoVerifying:boolean;routing?:{rule?:DomainRedirectView;disabled:boolean;onSave:(destination:string|null)=>void}}){
  const status=domainStatus(domain);
  const [dnsOpen,setDnsOpen]=useState(domain.state!=="ready");
  const dnsId=useId();
  const {required:records,additional,automatic}=getDomainDnsInstructions(domain);
  const primary=domain.hostname===primaryHostname;
  return <article className={styles.domainCard} aria-label={domain.hostname}>
    <div className={styles.domainHeader}>
      <span className={styles.domainIcon}><Icon name="globe"/></span>
      <div className={styles.domainIdentity}>
        <div className={styles.hostnameRow}><strong>{domain.hostname}</strong><CopyButton value={domain.hostname} label={`Copy domain ${domain.hostname}`}/></div>
        <div className={styles.badgeRow}>
          <span className={styles.statusBadge} data-tone={status.tone}><span aria-hidden="true" className={autoVerifying?styles.verificationSpinner:styles.statusDot}/>{status.label}</span>
          {primary?<span className={styles.primaryBadge}>Primary</span>:redirectEnabled&&primaryHostname&&status.canVisit?<span className={styles.muted}>307 redirect to {primaryHostname}</span>:null}
        </div>
      </div>
      <div className={styles.domainActions}>
        {status.canVisit?<a className={styles.iconButton} href={`https://${domain.hostname}/`} target="_blank" rel="noopener noreferrer" title="Open site (verify public access)" aria-label={`Open ${domain.hostname} in a new tab`}><Icon name="open"/></a>:null}
        <button type="button" className={`${styles.iconButton} ${styles.removeButton}`} disabled={!canRemove} onClick={onRemove} title={domain.removalPending?"Retry removal":"Remove domain"} aria-label={`${domain.removalPending?"Retry removal of":"Remove"} ${domain.hostname}`}><Icon name="trash"/></button>
      </div>
    </div>
    {routing&&status.canVisit?<DomainRouting hostname={domain.hostname} {...routing}/>:null}
    {domain.errorCode||domain.state==="error"?<div className={styles.errorLine}><span role="alert"><Icon name="alert"/>{domain.errorCode||"Provider reconciliation required."}</span>{domain.state==="error"&&!domain.removalPending?<button type="button" className={styles.button} disabled={!canRetry} onClick={onRetry}>Retry</button>:null}</div>:null}
    <button type="button" className={styles.dnsToggle} aria-expanded={dnsOpen} aria-controls={dnsId} onClick={()=>setDnsOpen(value=>!value)}>
      <span>DNS records <span className={styles.count}>{records.length}</span></span>
      <span className={styles.disclosureIcon} data-open={dnsOpen}><Icon name="chevron"/></span>
    </button>
    <div id={dnsId} className={styles.dnsPanel} hidden={!dnsOpen}>
      <div className={styles.validationRow}>
        <span>Hostname <strong>{displayDomainStatus(domain.providerStatus)}</strong></span>
        <span>SSL <strong>{displayDomainStatus(domain.sslStatus)}</strong></span>
      </div>
      <div className={styles.dnsTable}>
        <div className={styles.dnsHeading}><span>Type</span><span>Name</span><span>Value</span></div>
        {records.map((record,index)=><DnsRecord key={`${record.type}:${record.name}:${index}`} record={record}/>)}
      </div>
      <p className={styles.dnsHelp}>{automatic?"Point your domain to ZoeBuild using the CNAME above. Cloudflare automatically checks domain ownership and issues SSL when DNS is eligible.":"Add or retain the required records at your DNS provider."} For a root domain, use CNAME flattening or ALIAS/ANAME if supported; otherwise use a subdomain or your provider’s HTTPS redirect.</p>
      {additional.length>0?<details className={styles.advancedDns}>
        <summary>Additional verification records ({additional.length})</summary>
        <p className={styles.dnsHelp}>{status.canVisit?"Existing verification records are listed for reference. Keep any records required for certificate renewal.":automatic?"Normally no extra records are needed. Use these provider-supplied records if manual verification is required or to pre-validate ownership. Do not remove existing verification records without checking renewal requirements.":"Previously verified records are listed for reference. Keep any records required for certificate renewal."}</p>
        <div className={styles.dnsTable}>
          <div className={styles.dnsHeading}><span>Type</span><span>Name</span><span>Value</span></div>
          {additional.map((record,index)=><DnsRecord key={`${record.type}:${record.name}:${index}`} record={record}/>)}
        </div>
      </details>:null}
      {status.canVisit?<p className={styles.dnsHelp}>DNS and SSL are active. Open the site to verify public routing.</p>:null}
    </div>
  </article>;
}

function EmptyState(){
  return <div className={styles.emptyState}>
    <span className={styles.domainIcon}><Icon name="globe"/></span>
    <div><strong>No custom domains</strong><p>Connect a domain you already own.</p></div>
  </div>;
}

export default function CustomDomainSettings({projectId,locale}:{projectId:string;locale:string}){
  const {refreshCustomDomainLink,history,refreshHistory}=useProjectPublishing();
  const platformDomain=platformDomainPresentation(history);
  const [settings,setSettings]=useState<CustomDomainSettingsView>({domains:[],primaryHostname:null,preferredHostname:null,redirectEnabled:true});
  const [hostname,setHostname]=useState("");
  const [backgroundChecking,setBackgroundChecking]=useState(false);
  const [loading,setLoading]=useState(true),[pending,setPending]=useState<DomainAction|null>(null);
  const [message,setMessage]=useState(""),[error,setError]=useState("");
  const [providerAvailable,setProviderAvailable]=useState(false),[connectAllowed,setConnectAllowed]=useState(false),[denialCode,setDenialCode]=useState<string|null>(null);
  const [selected,setSelected]=useState(""),[redirect,setRedirect]=useState(true);
  const [adding,setAdding]=useState(false);
  const addId=useId();
  const inputErrorId=useId();
  const domainLimit=settings.domainLimit===HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT?HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT:HOSTED_CUSTOM_DOMAIN_LIMIT;
  const hostnameError=customDomainInputError(hostname,settings.domains,domainLimit);
  const input=useRef<HTMLInputElement>(null),inFlight=useRef(false);
  const endpoint=`/api/build/projects/${encodeURIComponent(projectId)}/custom-domain`;

  function accept(data:CustomDomainSettingsView){
    if(!Array.isArray(data.domains)||typeof data.redirectEnabled!=="boolean")throw Error("Domain settings response was incomplete. Reload the editor.");
    setSettings(data);
    setSelected(data.primaryHostname??data.domains.find(d=>domainStatus(d).canVisit)?.hostname??"");
    setRedirect(data.redirects?false:data.redirectEnabled);
  }
  async function load(background=false){
    if(inFlight.current)return;
    inFlight.current=true;if(background)setBackgroundChecking(true);else{setLoading(true);setError("");setMessage("");}
    try{
      const response=await fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(30000)}),data=await response.json().catch(()=>null);
      if(!response.ok||data?.ok!==true)throw Error("Custom domain status could not be loaded.");
      accept(data);
      refreshCustomDomainLink();
      setProviderAvailable(data.providerAvailable===true);setConnectAllowed(data.connectAllowed===true);
      setDenialCode(typeof data.denialCode==="string"?data.denialCode:null);
    }catch(e){setError(e instanceof Error?e.message:"Custom domain status could not be loaded.");}
    finally{inFlight.current=false;if(background)setBackgroundChecking(false);else setLoading(false);}
  }
  useEffect(()=>{void load();},[projectId]);
  const autoVerifying=providerAvailable&&connectAllowed&&!error&&settings.domains.some(customDomainNeedsVerification);
  useEffect(()=>{
    if(!autoVerifying)return;
    const timer=setInterval(()=>{if(document.visibilityState!=="hidden")void load(true);},20000);
    return ()=>clearInterval(timer);
  },[projectId,autoVerifying]);
  useEffect(()=>{if(adding)input.current?.focus();},[adding]);
  async function command(action:DomainAction,target?:string,destination?:string|null){
    if(inFlight.current)return;
    if(action==="remove"&&(!target||!window.confirm(`Remove ${target}? Its DNS records will not be changed.`)))return;
    if(action==="connect"&&(!providerAvailable||!connectAllowed))return;
    if(action==="connect"&&!target&&!canConnectDomain(hostname,settings.domains,providerAvailable,connectAllowed,false,domainLimit))return;
    if(action==="configure"&&(!providerAvailable||!connectAllowed||!settings.domains.some(d=>d.hostname===selected&&domainStatus(d).canVisit)))return;
    if(action==="redirect"&&(!connectAllowed||!settings.redirects||!target))return;
    inFlight.current=true;setPending(action);setError("");setMessage("");
    try{
      const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(domainCommandBody(action,{hostname,target,selected,redirect,destination}))});
      const data=await response.json().catch(()=>null);
      if(!response.ok||data?.ok!==true)throw Error(typeof data?.code==="string"?data.code:"Custom domain operation was not confirmed.");
      accept(data);
      if(action==="connect"){setHostname("");setAdding(false);}
      setMessage(action==="connect"?"Domain saved. Review the DNS records; verification status updates automatically.":action==="remove"?(data.domains.some((d:CustomDomainView)=>d.hostname===target)?"Removal is not yet confirmed. Refresh or retry removal.":"Domain removed. You can now remove its DNS records."):(action==="configure"||action==="redirect")?"Settings saved. Routing changes take effect as authorization renews.":"DNS and SSL status refreshed.");
    }catch(e){setError(e instanceof Error?e.message:"Custom domain operation was not confirmed.");}
    finally{inFlight.current=false;setPending(null);refreshCustomDomainLink();}
  }
  const {domains,primaryHostname,redirectEnabled}=settings;
  const ready=domains.filter(d=>domainStatus(d).canVisit);
  const counterpart=domainLimit===HOSTED_CUSTOM_DOMAIN_LIMIT?getCounterpart(domains):"",busy=loading||backgroundChecking||pending!==null;
  const addAllowed=!busy&&providerAvailable&&connectAllowed&&domains.length<domainLimit;
  const configureAllowed=!busy&&providerAvailable&&connectAllowed&&ready.length>0;
  const independentRedirects=Array.isArray(settings.redirects);
  const routing=(source:string)=>independentRedirects?{rule:settings.redirects?.find(r=>r.source===source),disabled:busy||!connectAllowed,onSave:(destination:string|null)=>void command("redirect",source,destination)}:undefined;
  const settingsChanged=selected!==(settings.primaryHostname??ready[0]?.hostname??"")||(!settings.redirects&&redirect!==redirectEnabled);
  function openAdd(){if(!addAllowed)return;setHostname(counterpart);setAdding(true);}
  function cancelAdd(){setHostname("");setAdding(false);}
  return <div className={styles.root} aria-busy={busy}>
    <div className={styles.toolbar}>
      <h3>Domains</h3>
      <div className={styles.toolbarActions}>
        <button type="button" className={styles.button} disabled={busy} onClick={()=>{void refreshHistory();void (providerAvailable&&domains.length?command("reconcile"):load());}} aria-label="Refresh domains" title="Refresh domains" data-refreshing={loading||pending==="reconcile"}><Icon name="refresh"/><span>{loading||pending==="reconcile"?"Refreshing…":"Refresh"}</span></button>
        <button type="button" className={`${styles.button} ${styles.addButton}`} disabled={!addAllowed||adding} title={domains.length>=domainLimit?"Custom-domain limit reached":undefined} aria-expanded={adding} aria-controls={adding?addId:undefined} onClick={openAdd}><Icon name="plus"/> Add domain</button>
      </div>
    </div>
    {!loading?<p className={styles.notice}>{domains.length} of {domainLimit} custom domains connected. Your ZoeBuild address does not count toward this limit.{domains.length>=domainLimit?" Remove a custom domain to connect another.":""}</p>:null}
    <p className={styles.notice}><Icon name="info"/> DNS changes can take up to 48 hours to propagate. SSL activation follows successful verification.</p>
    {loading&&domains.length===0&&!error?<p role="status" className={styles.notice}><span aria-hidden="true" className={styles.verificationSpinner}/> Checking custom domain status…</p>:null}
    {!loading&&!error&&!providerAvailable?<p role="status" className={styles.notice}><Icon name="info"/> Custom-domain provider is unavailable. Refresh to check again.</p>:null}
    {autoVerifying?<p role="status" className={styles.notice}>Checking DNS and SSL automatically while this panel is open.</p>:null}
    {providerAvailable&&denialCode==="BUILDER_V1_FEATURE_NOT_INCLUDED"?<p className={styles.notice}><a href={zoeBillingUrl(locale,"billing")} target="_blank" rel="noopener noreferrer">Manage plan</a> to enable custom domains.</p>:null}
    {providerAvailable&&denialCode==="BUILDER_V1_ACCESS_UNAVAILABLE"?<p role="status" className={styles.notice}>Domain eligibility could not be confirmed. Refresh and try again.</p>:null}
    {error?<div className={styles.errorNotice} role="alert"><Icon name="alert"/><span>{error}</span></div>:null}
    {adding&&domains.length<domainLimit?<form id={addId} className={styles.addForm} onSubmit={event=>{event.preventDefault();void command("connect");}}>
      <div className={styles.formHeading}><strong>{counterpart?"Add alternative domain":"Connect your domain"}</strong><button className={styles.iconButton} type="button" disabled={pending==="connect"} onClick={cancelAdd} aria-label="Cancel adding domain" title="Cancel"><Icon name="close"/></button></div>
      <label>Domain name
        <input ref={input} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={counterpart||"www.example.com"} value={hostname} disabled={busy||!providerAvailable||!connectAllowed} onChange={event=>setHostname(event.target.value)} onBlur={()=>{const parsed=customerDomainInput(hostname);if(parsed.hostname)setHostname(parsed.hostname);}} aria-invalid={Boolean(hostnameError)} aria-describedby={hostnameError?inputErrorId:undefined}/>
      </label>
      {hostnameError?<p id={inputErrorId} className={styles.inputError} role="status">{hostnameError}</p>:null}
      <p>{counterpart?`Use ${counterpart} as the alternative address.`:"Use a domain you already own. Registration and transfer stay with your domain provider."}</p>
      <div className={styles.formActions}><button className={styles.button} type="button" disabled={pending==="connect"} onClick={cancelAdd}>Cancel</button><button className={`${styles.button} ${styles.addButton}`} type="submit" disabled={!canConnectDomain(hostname,domains,providerAvailable,connectAllowed,busy,domainLimit)}>{pending==="connect"?"Connecting…":"Connect domain"}</button></div>
    </form>:null}
    <div className={styles.domainList}>
      {platformDomain?<article className={styles.domainCard} aria-label={platformDomain.hostname}>
        <div className={styles.domainHeader}>
          <span className={styles.domainIcon}><Icon name="globe"/></span>
          <div className={styles.domainIdentity}>
            <div className={styles.hostnameRow}><strong>{platformDomain.hostname}</strong><CopyButton value={platformDomain.hostname} label={`Copy domain ${platformDomain.hostname}`}/></div>
            <div className={styles.badgeRow}><span className={styles.primaryBadge}>ZoeBuild</span><span className={styles.statusBadge} data-tone={platformDomain.active?"success":"pending"}><span className={styles.statusDot} aria-hidden="true"/>{platformDomain.active?"Published":"Reserved"}</span>{platformDomain.active&&!primaryHostname?<span className={styles.primaryBadge}>Primary</span>:null}</div>
          </div>
          <div className={styles.domainActions}>{platformDomain.url?<a className={styles.iconButton} href={platformDomain.url} target="_blank" rel="noopener noreferrer" title="Open site (verify public access)" aria-label={`Open ${platformDomain.hostname} in a new tab`}><Icon name="open"/></a>:null}</div>
        </div>
        {platformDomain.active&&independentRedirects?<p>{routing(platformDomain.hostname)?.rule?.destination ? `307 redirect → ${routing(platformDomain.hostname)?.rule?.destination}` : "Serve published website"}</p>:null}
      </article>:null}
      {domains.map(domain=><DomainCard key={domain.hostname} domain={domain} autoVerifying={autoVerifying&&customDomainNeedsVerification(domain)} primaryHostname={primaryHostname} redirectEnabled={!independentRedirects&&connectAllowed&&ready.length===2&&redirectEnabled} routing={routing(domain.hostname)} canRemove={!busy&&providerAvailable} canRetry={!busy&&providerAvailable&&connectAllowed} onRemove={()=>void command("remove",domain.hostname)} onRetry={()=>void command("connect",domain.hostname)}/>)}
    </div>
    {!loading&&!error&&domains.length===0&&!adding&&!platformDomain?<EmptyState/>:null}
    {(independentRedirects?ready.length>0:domains.length===2)?<section className={styles.routingCard} aria-label="Domain routing">
      <h4>Primary &amp; redirects</h4>
      <label>Primary domain<select value={selected} onChange={event=>setSelected(event.target.value)} disabled={!configureAllowed}><option value="" disabled>Choose a verified domain</option>{ready.map(d=><option key={d.hostname} value={d.hostname}>{d.hostname}</option>)}</select></label>
      {independentRedirects?<p>The ZoeBuild address follows the verified primary domain. Choosing a primary removes conflicting redirects.</p>:<><label className={styles.checkbox}><input type="checkbox" checked={redirect} onChange={event=>setRedirect(event.target.checked)} disabled={!configureAllowed}/><span>Redirect alternative custom address to primary (307)</span></label>
      <p>{ready.length!==2?"Both domains need active SSL before redirects can be enabled.":redirect?"HTTPS page requests keep their path and query. API writes and WebSocket connections must use the primary address.":"Both verified addresses can serve the same application."}</p></>}
      <div className={styles.formActions}><button type="button" className={styles.button} disabled={!configureAllowed||!settingsChanged||!selected} onClick={()=>void command("configure")}>{pending==="configure"?"Saving…":"Save settings"}</button></div>
    </section>:null}
    {message?<div className={styles.successNotice} role="status"><Icon name="check"/><span>{message}</span><button type="button" className={styles.iconButton} onClick={()=>setMessage("")} aria-label="Dismiss message"><Icon name="close"/></button></div>:null}
  </div>;
}
