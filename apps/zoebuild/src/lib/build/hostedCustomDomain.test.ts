import type {PrismaClient} from "@zoeskoul/db";
import {describe,expect,it,vi} from "vitest";
import {connectHostedCustomDomain,hostedCustomDomainView,normalizeCustomerHostname,HostedCustomDomainError,readHostedCustomDomain} from "./hostedCustomDomain";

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
 it("revokes readiness when a previously bound provider hostname disappears",async()=>{
  const missing={...baseRow,providerStatus:"missing",sslStatus:"missing",operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND"};
  const updateMany=vi.fn(async()=>({count:1}));
  const client={buildCustomDomain:{findFirst:vi.fn(async()=>baseRow),updateMany,findUniqueOrThrow:vi.fn(async()=>missing)}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>{throw Error("CUSTOM_DOMAIN_PROVIDER_NOT_FOUND");}),find:vi.fn(async()=>null),create:vi.fn(),remove:vi.fn()};
  await expect(readHostedCustomDomain(client,{ownerId:"owner-one",projectId:"project-one"},provider as never)).resolves.toMatchObject({state:"error",providerStatus:"missing",errorCode:"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND"});
  expect(updateMany).toHaveBeenCalledOnce();
 });
 it("recovers an interrupted create by finding the existing provider record before creating",async()=>{
  const pending={...baseRow,providerHostnameId:null,providerStatus:"pending",sslStatus:"pending_validation",operationStatus:"pending"};
  const active={...baseRow,sslStatus:"active",validation:null,updatedAt:new Date(1)};
  const tx={buildProject:{findFirst:vi.fn(async()=>({id:"project-one"}))},buildCustomDomain:{findUnique:vi.fn(async({where}:any)=>"buildProjectId" in where?pending:pending),update:vi.fn(async({data}:any)=>({...pending,...data}))}};
  const client={$transaction:vi.fn(async(callback:any)=>callback(tx)),buildCustomDomain:{updateMany:vi.fn(async()=>({count:1})),findUniqueOrThrow:vi.fn(async()=>active)}} as unknown as PrismaClient;
  const provider={read:vi.fn(async()=>activeProviderRecord),find:vi.fn(async()=>activeProviderRecord),create:vi.fn(async()=>activeProviderRecord),remove:vi.fn()};
  await expect(connectHostedCustomDomain(client,{ownerId:"owner-one",projectId:"project-one"},"www.customer.com","connect.zoebuild.site",provider as never)).resolves.toMatchObject({state:"ready"});
  expect(provider.find).toHaveBeenCalledOnce();expect(provider.create).not.toHaveBeenCalled();
 });
});
