import type {PrismaClient} from "@zoeskoul/db";
import {describe,expect,it,vi} from "vitest";
import {connectHostedCustomDomain,hostedCustomDomainView,normalizeCustomerHostname,HostedCustomDomainError,readHostedCustomDomains,configureHostedCustomDomains,configureHostedDomainRedirect,removeHostedCustomDomain} from "./hostedCustomDomain";

const activeProviderRecord={id:"a".repeat(32),hostname:"www.customer.com",status:"active",sslStatus:"active",ownership:null,certificateValidation:[]};
const baseRow={hostname:"www.customer.com",ownerId:"owner-one",buildProjectId:"project-one",providerHostnameId:"a".repeat(32),cnameTarget:"connect.zoebuild.site",providerStatus:"active",sslStatus:"pending_validation",validation:{ownership:{type:"TXT",name:"_cf-custom-hostname.www.customer.com",value:"proof"},certificateValidation:[]},operationId:"operation-one",operationKind:"create",operationStatus:"succeeded",errorCode:null,removedAt:null,createdAt:new Date(0),updatedAt:new Date(0)};

describe("hosted custom domain policy",()=>{
 it("normalizes only explicit safe ASCII customer hostnames",()=>{
  expect(normalizeCustomerHostname("WWW.Customer.COM ")).toBe("www.customer.com");
  for(const value of ["zoebuild.site","x.zoebuild.site","build.zoeskoul.com","localhost","127.0.0.1","https://customer.example","customer.local","éxample.com"])
   expect(()=>normalizeCustomerHostname(value)).toThrow(HostedCustomDomainError);
 });
 it("requires both provider and certificate activation before readiness",()=>{
  expect(hostedCustomDomainView(baseRow as never).state).toBe("pending");
  expect(hostedCustomDomainView({...baseRow,sslStatus:"active"} as never)).toMatchObject({state:"ready",dns:{cname:{value:"connect.zoebuild.site"}}});
  expect(hostedCustomDomainView({...baseRow,sslStatus:"active",operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"} as never).state).toBe("error");
 });
 it("reads the certificate method from existing validation JSON and keeps unknown legacy records",()=>{
  expect(hostedCustomDomainView(baseRow as never).validationMethod).toBeNull();
  for(const method of ["http","txt","email","unknown"]){
   const view=hostedCustomDomainView({...baseRow,validation:{...baseRow.validation,validationMethod:method}} as never);
   expect(view.validationMethod).toBe(method==="unknown"?null:method);
   expect(view.dns.ownership).toEqual(baseRow.validation.ownership);
   expect(view.state).toBe("pending");
  }
 });
 it("revokes readiness when a previously bound provider hostname disappears",async()=>{
  const missing={...baseRow,providerStatus:"missing",sslStatus:"missing",operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND"};
  const updateMany=vi.fn(async()=>({count:1}));
  const client={buildProject:{findFirst:vi.fn(async()=>({primaryCustomHostname:null,redirectCustomDomains:true}))},buildCustomDomain:{findMany:vi.fn(async()=>[baseRow]),updateMany,findUniqueOrThrow:vi.fn(async()=>missing)}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>{throw Error("CUSTOM_DOMAIN_PROVIDER_NOT_FOUND");}),find:vi.fn(async()=>null),create:vi.fn(),remove:vi.fn()};
  await expect(readHostedCustomDomains(client,{ownerId:"owner-one",projectId:"project-one"},provider as never)).resolves.toMatchObject({domains:[{state:"error",providerStatus:"missing",errorCode:"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND"}]});
  expect(updateMany).toHaveBeenCalledOnce();
 });
 it.each(["pending","failed"])("does not revive a %s removal from a provider read",async(operationStatus)=>{
  const row={...baseRow,sslStatus:"active",operationKind:"remove",operationStatus};
  const updateMany=vi.fn();
  const client={buildProject:{findFirst:vi.fn(async()=>({primaryCustomHostname:null,redirectCustomDomains:true}))},buildCustomDomain:{findMany:vi.fn(async()=>[row]),updateMany}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>activeProviderRecord),find:vi.fn(),create:vi.fn(),remove:vi.fn()};
  expect((await readHostedCustomDomains(client,{ownerId:"owner-one",projectId:"project-one"},provider as never)).domains[0]?.state).toBe(operationStatus==="pending"?"pending":"error");
  expect(provider.read).not.toHaveBeenCalled();expect(updateMany).not.toHaveBeenCalled();
 });
 it("never connects a domain while its removal is unsettled",async()=>{
  const row={...baseRow,operationKind:"remove",operationStatus:"failed"};
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:"project-one"}))},buildCustomDomain:{findMany:vi.fn(async()=>[row]),findUnique:vi.fn(async()=>row),update:vi.fn()}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx))} as unknown as PrismaClient;
  const provider={read:vi.fn(),find:vi.fn(),create:vi.fn(),remove:vi.fn()};
  await expect(connectHostedCustomDomain(client,{ownerId:"owner-one",projectId:"project-one"},row.hostname,row.cnameTarget,provider as never)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
  expect(tx.buildCustomDomain.update).not.toHaveBeenCalled();expect(provider.create).not.toHaveBeenCalled();
 });
 it("verifies the provider record before removal and clears its stored identity",async()=>{
  const tx={buildProject:{updateMany:vi.fn(async()=>({count:0}))},buildCustomDomain:{findMany:vi.fn(async()=>[baseRow]),update:vi.fn(async({data}:any)=>({...baseRow,...data}))}};
  const updateMany=vi.fn(async(_args:unknown)=>({count:1}));
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx)),buildCustomDomain:{updateMany}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>activeProviderRecord),find:vi.fn(),create:vi.fn(),remove:vi.fn(async()=>{})};
  await expect(removeHostedCustomDomain(client,{ownerId:"owner-one",projectId:"project-one"},provider as never)).resolves.toMatchObject({removed:true});
  expect(provider.read).toHaveBeenCalledWith(baseRow.providerHostnameId,baseRow.hostname);
  expect(provider.remove).toHaveBeenCalledWith(baseRow.providerHostnameId);
  expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({providerHostnameId:null,buildProjectId:null})}));
 });
 it("recovers an interrupted create by finding the existing provider record before creating",async()=>{
  const pending={...baseRow,providerHostnameId:null,providerStatus:"pending",sslStatus:"pending_validation",operationStatus:"pending"};
  const active={...baseRow,sslStatus:"active",validation:null,updatedAt:new Date(1)};
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:"project-one"}))},buildCustomDomain:{findMany:vi.fn(async()=>[pending]),findUnique:vi.fn(async()=>pending),update:vi.fn(async({data}:any)=>({...pending,...data}))}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx)),buildCustomDomain:{updateMany:vi.fn(async()=>({count:1})),findUniqueOrThrow:vi.fn(async()=>active)}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>activeProviderRecord),find:vi.fn(async()=>activeProviderRecord),create:vi.fn(async()=>activeProviderRecord),remove:vi.fn()};
  await expect(connectHostedCustomDomain(client,{ownerId:"owner-one",projectId:"project-one"},"www.customer.com","connect.zoebuild.site",provider as never)).resolves.toMatchObject({state:"ready"});
  expect(provider.find).toHaveBeenCalledOnce();expect(provider.create).not.toHaveBeenCalled();
 });
});

const scope={ownerId:"owner-one",projectId:"project-one"};
const readyRow={...baseRow,sslStatus:"active"};
const rootRow={...readyRow,hostname:"customer.com",providerHostnameId:"b".repeat(32)};
describe("paired custom domains",()=>{
 it("defaults to www only when ready and supports explicit preference and opt-out",async()=>{
  const project={primaryCustomHostname:null as string|null,redirectCustomDomains:true};
  const client={buildProject:{findFirst:vi.fn(async()=>project)},buildCustomDomain:{findMany:vi.fn(async()=>[rootRow,readyRow])}} as unknown as PrismaClient;
  expect(await readHostedCustomDomains(client,scope)).toMatchObject({primaryHostname:"www.customer.com",redirectEnabled:true});
  project.primaryCustomHostname="customer.com";project.redirectCustomDomains=false;
  expect(await readHostedCustomDomains(client,scope)).toMatchObject({primaryHostname:"customer.com",redirectEnabled:false});
 });
 it("rejects unrelated aliases before provider dispatch",async()=>{
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:"project-one"}))},buildCustomDomain:{findMany:vi.fn(async()=>[readyRow]),findUnique:vi.fn(async()=>null),create:vi.fn()}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx))} as unknown as PrismaClient;
  const provider={read:vi.fn(),find:vi.fn(),create:vi.fn(),remove:vi.fn()};
  await expect(connectHostedCustomDomain(client,scope,"other.customer.com",baseRow.cnameTarget,provider as never)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
  expect(provider.create).not.toHaveBeenCalled();expect(tx.buildCustomDomain.create).not.toHaveBeenCalled();
 });
 it("selects only a ready owner-scoped primary and persists both choices atomically",async()=>{
  const update=vi.fn(async()=>({id:"project-one"}));
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:"project-one"})),update},buildCustomDomain:{findMany:vi.fn(async()=>[readyRow,{...rootRow,sslStatus:"pending_validation"}])}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx))} as unknown as PrismaClient;
  await expect(configureHostedCustomDomains(client,scope,"customer.com",true)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
  await configureHostedCustomDomains(client,scope,"www.customer.com",false);
  expect(update).toHaveBeenCalledWith({where:{id:"project-one"},data:{primaryCustomHostname:"www.customer.com",redirectCustomDomains:false}});
 });
 it("rejects ambiguous legacy removal without a hostname",async()=>{
  const tx={buildCustomDomain:{findMany:vi.fn(async()=>[rootRow,readyRow]),update:vi.fn()}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx))} as unknown as PrismaClient;
  const provider={read:vi.fn(),find:vi.fn(),create:vi.fn(),remove:vi.fn()};
  await expect(removeHostedCustomDomain(client,scope,provider as never)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
  expect(provider.remove).not.toHaveBeenCalled();
 });
});

describe("owner-scoped independent redirect mutation",()=>{
 it("writes only an active owner domain in a serializable transaction, without a provider call",async()=>{
  const flags={NODE_ENV:"production",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://zoebuild.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.zoeskoul.com",ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:"1",ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"1"};
  for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v);
  try{
   const project={id:scope.projectId,domainRedirects:null,primaryCustomHostname:null,redirectCustomDomains:false,hostedHostname:{hostname:"app.sites.zoebuild.test"}};
   const update=vi.fn(async()=>project),findFirst=vi.fn(async()=>project);
   const tx={buildProject:{findFirst,update},buildCustomDomain:{findMany:vi.fn(async()=>[readyRow])}};
   const transaction=vi.fn(async(callback:any)=>callback(tx));
   const client={$transaction:transaction} as unknown as PrismaClient;
   await configureHostedDomainRedirect(client,scope,"app.zoebuild.site","https://www.customer.com/");
   expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:scope.projectId,codeProject:{ownerId:scope.ownerId,archivedAt:null}})}));
   expect(update).toHaveBeenCalledWith({where:{id:scope.projectId},data:{domainRedirects:[["app.sites.zoebuild.test","www.customer.com","project"]],redirectCustomDomains:false}});
   expect(transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
   update.mockClear();
   await expect(configureHostedDomainRedirect(client,scope,"foreign.com","https://external.com")).rejects.toMatchObject({code:"CUSTOM_DOMAIN_INVALID"});
   expect(update).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();}
 });
});

 it("admits an unrelated hostname only under expanded admission and preserves the old pair redirect",async()=>{
 const flags={NODE_ENV:"production",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://zoebuild.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.zoeskoul.com",ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:"1",ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"1",ZOEBUILD_HOSTED_MULTI_DOMAINS_ENABLED:"1"};
 for(const [k,v] of Object.entries(flags))vi.stubEnv(k,v);
 try{
  const hostname="independent.net",next={...readyRow,hostname,providerHostnameId:null};
  const update=vi.fn(async()=>({id:scope.projectId}));
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:scope.projectId,hostedHostname:{hostname:"app.sites.zoebuild.test"},domainRedirects:null,primaryCustomHostname:null,redirectCustomDomains:true})),update},buildCustomDomain:{findMany:vi.fn(async()=>[rootRow,readyRow]),findUnique:vi.fn(async()=>null),create:vi.fn(async()=>next)}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx)),buildCustomDomain:{updateMany:vi.fn(async()=>({count:1})),findUniqueOrThrow:vi.fn(async()=>next)}} as unknown as PrismaClient;
  const provider={read:vi.fn(),find:vi.fn(async()=>null),create:vi.fn(async()=>({...activeProviderRecord,hostname})),remove:vi.fn()};
  await expect(connectHostedCustomDomain(client,scope,hostname,baseRow.cnameTarget,provider as never)).resolves.toMatchObject({hostname});
  expect(update).toHaveBeenCalledWith({where:{id:scope.projectId},data:{domainRedirects:[["customer.com","www.customer.com","project"]],redirectCustomDomains:false}});
  expect(provider.create).toHaveBeenCalledWith(hostname);
 }finally{vi.unstubAllEnvs();}
 });
