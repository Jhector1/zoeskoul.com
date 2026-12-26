import {describe,expect,it} from "vitest";
import {canConnectDomain,customerDomainInput,customDomainInputError,displayDomainStatus,domainCommandBody,domainStatus,getCounterpart,getDomainDnsInstructions,getDomainRecords,platformDomainPresentation,type CustomDomainView} from "./customDomainPresentation";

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
  it("deduplicates identical TXT values but preserves distinct challenges",()=>{
    const d=domain();
    const repeated=domain({dns:{...d.dns,certificateValidation:[...d.dns.certificateValidation,{...d.dns.certificateValidation[0]!}]}});
    expect(getDomainRecords(repeated)).toEqual(getDomainRecords(d));
  });
  it("prioritizes one routing record for HTTP DCV and retains advanced records",()=>{
    const d=domain({state:"pending",providerStatus:"pending",sslStatus:"pending_validation",validationMethod:"http"});
    expect(getDomainDnsInstructions(d)).toEqual({required:[d.dns.cname],additional:getDomainRecords(d).slice(1),automatic:true});
  });
  it("keeps outstanding legacy TXT challenges required and completed records accessible",()=>{
    const d=domain({state:"pending",providerStatus:"pending",sslStatus:"pending_validation",validationMethod:"txt"});
    expect(getDomainDnsInstructions(d).required).toEqual(getDomainRecords(d));
    expect(getDomainDnsInstructions({...d,validationMethod:null}).required).toEqual(getDomainRecords(d));
    const sslPending=getDomainDnsInstructions({...d,providerStatus:"active"});
    expect(sslPending.required).toEqual([d.dns.cname,...d.dns.certificateValidation]);
    expect(sslPending.additional).toEqual([d.dns.ownership]);
    const ready=getDomainDnsInstructions(domain());
    expect(ready.required).toEqual([d.dns.cname]);
    expect(ready.additional).toEqual(getDomainRecords(d).slice(1));
    const delegation={type:"CNAME" as const,name:"_acme-challenge."+hostname,value:"delegate.example.net"};
    expect(getDomainDnsInstructions(domain({dns:{...d.dns,certificateValidation:[delegation]}})).additional).toContainEqual(delegation);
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
  it("accepts independent hostnames only within the server-advertised expanded capacity",()=>{
    const pair=[domain(),domain({hostname:"www.example.com"})];
    expect(canConnectDomain("another.com",pair,true,true,false,10)).toBe(true);
    expect(canConnectDomain("another.com",pair,true,true,false,2)).toBe(false);
    expect(canConnectDomain("another.com",pair,true,true,false,100)).toBe(false);
    expect(canConnectDomain("example.com",pair,true,true,false,10)).toBe(false);
    expect(canConnectDomain("another.com",Array.from({length:10},(_,i)=>domain({hostname:`alias${i}.com`})),true,true,false,10)).toBe(false);
  });
  it("normalizes pasted HTTP(S) homepages and rejects unsafe or malformed input before connecting",()=>{
    for(const raw of [" HTTPS://WWW.Example.COM/ ","http://www.example.com","www.example.com"]){
      expect(customerDomainInput(raw)).toEqual({hostname:"www.example.com",error:null});
      expect(canConnectDomain(raw,[domain()],true,true,false)).toBe(true);
      expect(domainCommandBody("connect",{hostname:raw,selected:"",redirect:false})).toEqual({action:"connect",hostname:"www.example.com"});
    }
    for(const raw of ["https://example.com/path","https://example.com?x=1","https://example.com#x","https://a@example.com","example.com:443","*.example.com","example..com","localhost","127.0.0.1","0x7f.1","éxample.com","xn--x.com","https://build.zoeskoul.com","example.test","example.com//"]){
      expect(customerDomainInput(raw).hostname).toBeNull();
      expect(customerDomainInput(raw).error).not.toBeNull();
      expect(canConnectDomain(raw,[],true,true,false)).toBe(false);
    }
    expect(customDomainInputError("example.com",[domain()])).toContain("already connected");
    expect(customDomainInputError("other.com",[domain()])).toContain("www.example.com");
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
