import {describe,expect,it} from "vitest";
import {customDomainNeedsVerification,preferredCustomDomainUrl,verifiedCustomDomainUrl} from "./customDomainPublicLink";

const ready={hostname:"example.com",state:"ready",providerStatus:"active",sslStatus:"active",removalPending:false};
const www={...ready,hostname:"www.example.com"};
describe("custom-domain public link",()=>{
  it("prefers the selected verified primary",()=>{
    expect(preferredCustomDomainUrl([ready,www],www.hostname,true)).toBe("https://www.example.com/");
    expect(preferredCustomDomainUrl([ready,www],ready.hostname,true)).toBe("https://example.com/");
  });
  it("falls back to another verified domain if primary is not ready",()=>{
    expect(preferredCustomDomainUrl([{...ready,state:"pending"},www],ready.hostname,true)).toBe("https://www.example.com/");
  });
  it("does not choose pending, failed, removed or inactive domains",()=>{
    for(const domain of [{...ready,state:"pending"},{...ready,state:"error"},{...ready,removalPending:true},{...ready,sslStatus:"pending_validation"},{...ready,providerStatus:"pending"}]){
      expect(preferredCustomDomainUrl([domain],domain.hostname,true)).toBeNull();
    }
    expect(preferredCustomDomainUrl([],null,true)).toBeNull();
    expect(preferredCustomDomainUrl([ready],ready.hostname,false)).toBeNull();
  });
  it("only polls non-removing pending domains",()=>{
    expect(customDomainNeedsVerification({...ready,state:"pending"})).toBe(true);
    expect(customDomainNeedsVerification({...ready,state:"pending",removalPending:true})).toBe(false);
    expect(customDomainNeedsVerification(ready)).toBe(false);
    expect(customDomainNeedsVerification({...ready,state:"error"})).toBe(false);
  });
  it("rejects malformed and non-HTTPS authority input",()=>{
    for(const value of ["https://example.com","example.com:443","example.com/path","example.com@evil.com","//evil.com","127.0.0.1","example.com?x=1",null]){
      expect(verifiedCustomDomainUrl(value)).toBeNull();
    }
    expect(verifiedCustomDomainUrl("www.example.com")).toBe("https://www.example.com/");
  });
});
