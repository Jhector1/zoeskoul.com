import {validateCustomerHostname} from "../../../../lib/build/customerHostnamePolicy";
import {HOSTED_CUSTOM_DOMAIN_LIMIT,HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT,isCustomDomainPair} from "../../../../lib/build/hostedCustomDomainPair";
import type {CustomHostnameValidationMethod} from "@/lib/build/cloudflareCustomHostnameProvider";

export type CustomDomainDnsRecord = {type:"TXT"|"CNAME";name:string;value:string};
export type CustomDomainView = {
  hostname:string;state:"pending"|"ready"|"error";providerStatus:string;sslStatus:string;
  errorCode:string|null;updatedAt:string;removalPending:boolean;
  validationMethod?:CustomHostnameValidationMethod|null;
  dns:{cname:CustomDomainDnsRecord;ownership:CustomDomainDnsRecord|null;certificateValidation:CustomDomainDnsRecord[]};
};
export type DomainRedirectView={source:string;destination:string;kind:"project"|"external"};
export type CustomDomainSettingsView = {domains:CustomDomainView[];domainLimit?:number;primaryHostname:string|null;preferredHostname:string|null;redirectEnabled:boolean;redirects?:DomainRedirectView[]};
export type DomainAction = "connect"|"remove"|"reconcile"|"configure"|"redirect";

export function domainStatus(domain:CustomDomainView):{label:string;tone:"success"|"pending"|"error";canVisit:boolean} {
  if(domain.removalPending)return {label:"Removal pending",tone:"pending",canVisit:false};
  if(domain.state==="error")return {label:"Needs attention",tone:"error",canVisit:false};
  if(domain.state==="ready"&&domain.providerStatus==="active"&&domain.sslStatus==="active")return {label:"SSL active",tone:"success",canVisit:true};
  return {label:domain.providerStatus!=="active"?"DNS pending":"SSL pending",tone:"pending",canVisit:false};
}

export function displayDomainStatus(value:string) {
  return value.replace(/_/g," ").replace(/^./,character=>character.toUpperCase());
}

export function getDomainRecords(domain:CustomDomainView):CustomDomainDnsRecord[] {
  // Multiple ACME TXT values may legitimately share the same record name.
  // Never merge different values, including delegated DCV records needed for renewal.
  const seen=new Set<string>();
  return [domain.dns.cname,domain.dns.ownership,...domain.dns.certificateValidation].filter((record):record is CustomDomainDnsRecord=>{
    if(record===null)return false;
    const key=JSON.stringify([record.type,record.name,record.value]);
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}

export function getDomainDnsInstructions(domain:CustomDomainView){
  const records=getDomainRecords(domain);
  const required:CustomDomainDnsRecord[]=[domain.dns.cname],additional:CustomDomainDnsRecord[]=[];
  const automatic=domain.validationMethod==="http";
  for(const record of records.slice(1)){
    const ownership=record===domain.dns.ownership;
    const completed=ownership?domain.providerStatus==="active":domain.sslStatus==="active";
    // HTTP DCV normally needs only the routing record. Keep all returned provider
    // tokens accessible for pre-validation/fallback, rather than claiming they are invalid.
    (completed||automatic?additional:required).push(record);
  }
  return {required,additional,automatic};
}

export function getCounterpart(domains:readonly CustomDomainView[]) {
  if(domains.length!==1)return "";
  const hostname=domains[0]!.hostname;
  const counterpart=hostname.startsWith("www.")?hostname.slice(4):"www."+hostname;
  return isCustomDomainPair(hostname,counterpart)?counterpart:"";
}

/** Accept a pasted HTTP(S) homepage, but never silently discard a path, port, credentials or query. */
export function customerDomainInput(input:string):{hostname:string|null;error:string|null}{
 const raw=input.trim();
 if(!raw)return {hostname:null,error:null};
 const value=raw.replace(/^https?:\/\//i,"").replace(/\/$/,"");
 const result=validateCustomerHostname(value);
 if(value!==value.trim())return {hostname:null,error:"Enter a domain without spaces."};
 if(!result.ok)return {hostname:null,error:result.code==="CUSTOM_DOMAIN_RESERVED"?"This domain is reserved and cannot be connected.":"Enter a valid domain, such as example.com or www.example.com. Do not include a path, port or query."};
 return {hostname:result.hostname,error:null};
}
export function customDomainInputError(input:string,domains:readonly CustomDomainView[],domainLimit=HOSTED_CUSTOM_DOMAIN_LIMIT as number):string|null {
 const parsed=customerDomainInput(input);
 if(parsed.error||!parsed.hostname)return parsed.error;
 if(domains.some(d=>d.hostname===parsed.hostname))return "This domain is already connected.";
 const counterpart=getCounterpart(domains);
 if(domainLimit!==HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT&&domains.length===1&&parsed.hostname!==counterpart)return counterpart?`This project currently supports only the matching address ${counterpart}.`:"This project currently supports only a matching www/non-www pair.";
 return null;
}
export function canConnectDomain(hostname:string,domains:readonly CustomDomainView[],available:boolean,allowed:boolean,busy:boolean,domainLimit=HOSTED_CUSTOM_DOMAIN_LIMIT as number) {
 return !busy&&available&&allowed&&domains.length<(domainLimit===HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT?domainLimit:HOSTED_CUSTOM_DOMAIN_LIMIT)&&customerDomainInput(hostname).hostname!==null&&!customDomainInputError(hostname,domains,domainLimit);
}

export function domainCommandBody(action:DomainAction,values:{hostname:string;target?:string;selected:string;redirect:boolean;destination?:string|null}) {
  switch(action){
    case "connect":return {action,hostname:values.target??customerDomainInput(values.hostname).hostname??values.hostname.trim().toLowerCase()};
    case "remove":return {action,hostname:values.target};
    case "configure":return {action,hostname:values.selected,redirectEnabled:values.redirect};
    case "redirect":return {action,hostname:values.target,destination:values.destination??null};
    case "reconcile":return {action};
  }
}

// The management history is the authority for a platform address. A reservation
// is not a committed deployment, and an arbitrary public URL must never turn
// into an active ZoeBuild domain row.
export function platformDomainPresentation(history:{publicHosting?:boolean;publicHostname?:string|null;active?:{publicUrl:string;fenced?:true}|null}|null|undefined){
  const hostname=history?.publicHostname;
  if(history?.publicHosting!==true||typeof hostname!=="string"||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zoebuild\.site$/.test(hostname))return null;
  const url="https://"+hostname+"/";
  const active=history.active?.fenced===true&&history.active.publicUrl===url;
  return {hostname,active,url:active?url:null};
}
