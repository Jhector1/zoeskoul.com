export type CustomDomainDnsRecord = {type:"TXT"|"CNAME";name:string;value:string};
export type CustomDomainView = {
  hostname:string;state:"pending"|"ready"|"error";providerStatus:string;sslStatus:string;
  errorCode:string|null;updatedAt:string;removalPending:boolean;
  dns:{cname:CustomDomainDnsRecord;ownership:CustomDomainDnsRecord|null;certificateValidation:CustomDomainDnsRecord[]};
};
export type DomainRedirectView={source:string;destination:string;kind:"project"|"external"};
export type CustomDomainSettingsView = {domains:CustomDomainView[];primaryHostname:string|null;preferredHostname:string|null;redirectEnabled:boolean;redirects?:DomainRedirectView[]};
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
  return [domain.dns.cname,domain.dns.ownership,...domain.dns.certificateValidation].filter((record):record is CustomDomainDnsRecord=>record!==null);
}

export function getCounterpart(domains:readonly CustomDomainView[]) {
  if(domains.length!==1)return "";
  const hostname=domains[0]!.hostname;
  return hostname.startsWith("www.")?hostname.slice(4):"www."+hostname;
}

export function canConnectDomain(hostname:string,domains:readonly CustomDomainView[],available:boolean,allowed:boolean,busy:boolean) {
  const normalized=hostname.trim().toLowerCase(),counterpart=getCounterpart(domains);
  return !busy&&available&&allowed&&domains.length<2&&!!normalized&&(!counterpart||normalized===counterpart);
}

export function domainCommandBody(action:DomainAction,values:{hostname:string;target?:string;selected:string;redirect:boolean;destination?:string|null}) {
  switch(action){
    case "connect":return {action,hostname:values.target??values.hostname.trim().toLowerCase()};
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
