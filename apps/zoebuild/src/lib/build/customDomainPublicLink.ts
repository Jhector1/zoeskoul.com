/** Presentation only: readiness is not a live public HTTP probe. */
type LinkDomain = {hostname:string;state:string;providerStatus:string;sslStatus:string;removalPending:boolean};

export function customDomainNeedsVerification(domain:Pick<LinkDomain,"state"|"removalPending">):boolean {
  return domain.state==="pending"&&!domain.removalPending;
}

export function preferredCustomDomainUrl(domains:readonly LinkDomain[],primaryHostname:string|null,allowed:boolean):string|null {
  if(!allowed)return null;
  const ready=domains.filter(d=>d.state==="ready"&&d.providerStatus==="active"&&d.sslStatus==="active"&&!d.removalPending);
  const domain=ready.find(d=>d.hostname===primaryHostname)??ready[0];
  if(!domain)return null;
  return verifiedCustomDomainUrl(domain.hostname);
}

export function verifiedCustomDomainUrl(hostname:unknown):string|null {
  if(typeof hostname!=="string"||hostname.length>253||/^[0-9.]+$/.test(hostname)||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname))return null;
  try{
    const url=new URL("https://"+hostname+"/");
    return url.hostname===hostname?url.href:null;
  }catch{return null;}
}
