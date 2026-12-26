import {describe,expect,it} from "vitest";
import {projectDomainRedirects,publicDomainRedirects,setDomainRedirect,validateDomainRedirects} from "./hostedDomainRedirectPolicy";
const canonical="app.sites.zoebuild.test",domain="zoebuild.site",platform="app.zoebuild.site",custom=["customer.com","www.customer.com"];
describe("independent domain redirects",()=>{
 it("supports platform to custom, custom to platform and independent external targets",()=>{
  const a=setDomainRedirect([],canonical,custom,domain,platform,"https://customer.com/");
  expect(a).toEqual([[canonical,"customer.com","project"]]);
  expect(setDomainRedirect([],canonical,custom,domain,"customer.com",platform)).toEqual([["customer.com",canonical,"project"]]);
  expect(publicDomainRedirects(setDomainRedirect(a,canonical,custom,domain,"www.customer.com","https://external.com"),canonical,domain)).toEqual([{source:platform,destination:"https://customer.com/",kind:"project"},{source:"www.customer.com",destination:"https://external.com/",kind:"external"}]);
 });
 it("uses only authorized active sources and denies loops, chains and invalid targets",()=>{
  const a=setDomainRedirect([],canonical,custom,domain,platform,"customer.com");
  for(const target of [platform,"https://user@evil.com","http://evil.com","https://evil.com/path","https://127.0.0.1","https://evil.com:443","other.zoebuild.site","test.internal","https://evil.com?x=1","evil.com\\x"]){
   expect(()=>setDomainRedirect([],canonical,custom,domain,platform,target)).toThrow();
  }
  expect(()=>setDomainRedirect(a,canonical,custom,domain,"customer.com",platform)).toThrow();
  expect(()=>setDomainRedirect(a,canonical,custom,domain,"customer.com","external.com")).toThrow();
  expect(()=>setDomainRedirect([],canonical,custom,domain,"foreign.com","external.com")).toThrow();
 });
 it("supports independent redirect rules across the expanded hostname set",()=>{
  const hosts=Array.from({length:10},(_,i)=>`domain${i}.com`);
  const rules=[canonical,...hosts].map(host=>[host,"destination.net","external"]);
  expect(validateDomainRedirects(rules,canonical,hosts,domain).length).toBe(11);
  expect(()=>validateDomainRedirects([...rules,["foreign.com","destination.net","external"]],canonical,hosts,domain)).toThrow();
 });
 it("drops inactive routes and removes a redirect without changing others",()=>{
  const a=setDomainRedirect([],canonical,custom,domain,platform,"customer.com");
  expect(projectDomainRedirects(a,canonical,[],domain)).toEqual([]);
  expect(setDomainRedirect(a,canonical,custom,domain,platform,null)).toEqual([]);
  expect(()=>validateDomainRedirects(a,canonical,[],domain)).toThrow();
 });
});
