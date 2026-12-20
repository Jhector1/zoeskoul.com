import {describe,expect,it} from "vitest";
import {canConnectDomain,displayDomainStatus,domainCommandBody,domainStatus,getCounterpart,getDomainRecords,platformDomainPresentation,type CustomDomainView} from "./customDomainPresentation";

const hostname="example.com";
function domain(overrides:Partial<CustomDomainView>={}):CustomDomainView {
  return {hostname,state:"ready",providerStatus:"active",sslStatus:"active",errorCode:null,updatedAt:"2026-12-19",removalPending:false,
    dns:{cname:{type:"CNAME",name:hostname,value:"connect.zoebuild.site"},ownership:{type:"TXT",name:"_cf-custom-hostname."+hostname,value:"ownership"},certificateValidation:[
      {type:"TXT",name:"_acme-challenge."+hostname,value:"first"},
      {type:"TXT",name:"_acme-challenge."+hostname,value:"second"},
    ]},...overrides};
}
describe("custom domain presentation",()=>{
  it("distinguishes active SSL from public routing proof",()=>{
    expect(domainStatus(domain())).toEqual({label:"SSL active",tone:"success",canVisit:true});
    expect(domainStatus(domain({state:"pending",providerStatus:"pending",sslStatus:"pending_validation"}))).toEqual({label:"DNS pending",tone:"pending",canVisit:false});
    expect(domainStatus(domain({state:"pending",sslStatus:"pending_validation"})).label).toBe("SSL pending");
    expect(domainStatus(domain({state:"ready",sslStatus:"pending_validation"})).canVisit).toBe(false);
    expect(domainStatus(domain({state:"error"})).label).toBe("Needs attention");
    expect(domainStatus(domain({removalPending:true}))).toEqual({label:"Removal pending",tone:"pending",canVisit:false});
    expect(displayDomainStatus("pending_validation")).toBe("Pending validation");
  });
  it("retains duplicate challenge names and exact copyable values",()=>{
    const d=domain(),records=getDomainRecords(d);
    expect(records.map(r=>r.value)).toEqual(["connect.zoebuild.site","ownership","first","second"]);
    expect(records[2]?.name).toBe(records[3]?.name);
    expect(getDomainRecords(domain({dns:{...d.dns,ownership:null,certificateValidation:[]}}))).toEqual([d.dns.cname]);
  });
  it("allows only the paired address after connecting a domain",()=>{
    expect(getCounterpart([])).toBe("");
    expect(getCounterpart([domain()])).toBe("www.example.com");
    expect(getCounterpart([domain({hostname:"www.example.com"})])).toBe("example.com");
    expect(canConnectDomain(" WWW.Example.COM ",[domain()],true,true,false)).toBe(true);
    expect(canConnectDomain("other.example.com",[domain()],true,true,false)).toBe(false);
    expect(canConnectDomain("example.com",[],true,true,false)).toBe(true);
    expect(canConnectDomain(" ",[],true,true,false)).toBe(false);
    expect(canConnectDomain("example.com",[],false,true,false)).toBe(false);
    expect(canConnectDomain("example.com",[],true,false,false)).toBe(false);
    expect(canConnectDomain("example.com",[],true,true,true)).toBe(false);
    expect(canConnectDomain("example.com",[domain(),domain({hostname:"www.example.com"})],true,true,false)).toBe(false);
  });
  it("preserves the existing mutation contracts",()=>{
    const values={hostname:" EXAMPLE.COM ",selected:"www.example.com",redirect:false};
    expect(domainCommandBody("connect",values)).toEqual({action:"connect",hostname:"example.com"});
    expect(domainCommandBody("connect",{...values,target:"www.example.com"})).toEqual({action:"connect",hostname:"www.example.com"});
    expect(domainCommandBody("remove",{...values,target:hostname})).toEqual({action:"remove",hostname});
    expect(domainCommandBody("reconcile",values)).toEqual({action:"reconcile"});
    expect(domainCommandBody("configure",values)).toEqual({action:"configure",hostname:"www.example.com",redirectEnabled:false});
  });
});


describe("ZoeBuild platform address",()=>{
  const hostname="new-project.zoebuild.site",url="https://"+hostname+"/";
  it("shows a committed platform hostname independently of custom domains",()=>{
    expect(platformDomainPresentation({publicHosting:true,publicHostname:hostname,active:{publicUrl:url,fenced:true}})).toEqual({hostname,active:true,url});
  });
  it("keeps unpublished reservations non-clickable",()=>{
    expect(platformDomainPresentation({publicHosting:true,publicHostname:hostname,active:null})).toEqual({hostname,active:false,url:null});
  });
  it("does not treat private, foreign, mismatched or uncommitted addresses as active",()=>{
    expect(platformDomainPresentation({publicHosting:false,publicHostname:hostname})).toBeNull();
    expect(platformDomainPresentation({publicHosting:true,publicHostname:"app.sites.zoebuild.test"})).toBeNull();
    expect(platformDomainPresentation({publicHosting:true,publicHostname:"example.com"})).toBeNull();
    expect(platformDomainPresentation({publicHosting:true,publicHostname:hostname,active:{publicUrl:"https://example.com/",fenced:true}})?.active).toBe(false);
    expect(platformDomainPresentation({publicHosting:true,publicHostname:hostname,active:{publicUrl:url}})?.active).toBe(false);
  });
});
