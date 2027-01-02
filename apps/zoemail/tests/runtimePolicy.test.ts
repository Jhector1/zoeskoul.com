import {describe,it,expect} from "vitest";
import {mailApplication,accountsStagingOrigins} from "@zoeskoul/app-config/accounts";
import {mailApplicationGateway,mailApplicationRequestAllowed,mailStagingFormsEnabled,stagingInquiryAllowed} from "@zoeskoul/app-config/mail";
import {mailActionEnabled,mailProviderEnabled,mailWorkerEnabled} from "../src/runtimePolicy";
const stage:Record<string,string>={NODE_ENV:"production",ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"true",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"false",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:accountsStagingOrigins.website,ZOESKOUL_ACCOUNTS_ORIGIN:accountsStagingOrigins.accounts,KEYCLOAK_ISSUER:accountsStagingOrigins.issuer,ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID:"1234567890123456789",ZOEMAIL_RUNTIME_LOGIN:"zoe_mail_tenant_fixture",ZOEMAIL_BUSINESS:"fixture",ZOEMAIL_STAGING_ENABLED:"1",ZOESKOUL_MAIL_ORIGIN:mailApplication.stagingOrigin,ZOESKOUL_TRUSTED_BROWSER_ORIGINS:mailApplication.stagingOrigin,AUTH_URL:mailApplication.stagingOrigin,AUTH_SECRET:"x".repeat(40),DATABASE_URL:"postgresql://zoe_mail_tenant_fixture:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@zoebuild-handoff-redis:6379/0"};
const enabled={...stage,ZOEMAIL_STAGING_MAILBOX_ENABLED:"1"};
describe("native staging mailbox admission",()=>{
 it("keeps the shell only by default",()=>{expect(mailActionEnabled("list",stage)).toBe(true);expect(mailActionEnabled("connect",stage)).toBe(false);expect(mailActionEnabled("project.enroll",stage)).toBe(false);expect(mailProviderEnabled("fixture",stage)).toBe(false);expect(mailWorkerEnabled(stage)).toBe(false);});
 it.each(["project.enroll","profile","connect","sync","disconnect","history","read","seen","flag","move","download","submission.archive","draft","discard","signature"])("admits reviewed action %s",action=>expect(mailActionEnabled(action,enabled)).toBe(true));
 it.each(["send","mirror","images","design.ai","assistant.plan","form.save","campaign.schedule","sender.add","unknown","administration"])("keeps action %s closed",action=>expect(mailActionEnabled(action,enabled)).toBe(false));
 it("requires a separate sending opt-in",()=>expect(mailActionEnabled("send",{...enabled,ZOEMAIL_STAGING_SEND_ENABLED:"1"})).toBe(true));
 it("binds provider to tenant",()=>{expect(mailProviderEnabled("fixture",enabled)).toBe(true);expect(mailProviderEnabled("other",enabled)).toBe(false);});
 it("requires an explicit sync worker lane",()=>{const worker={...enabled,ZOEMAIL_STAGING_SYNC_ENABLED:"1"};expect(mailWorkerEnabled(worker)).toBe(false);expect(mailWorkerEnabled({...worker,ZOEMAIL_LANE:"sync"})).toBe(true);expect(mailWorkerEnabled({...worker,ZOEMAIL_LANE:"transactional"})).toBe(false);expect(mailWorkerEnabled({...worker,ZOEMAIL_LANE:"marketing"})).toBe(false);});
 it.each([{ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false"},{ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"},{ZOEMAIL_LOCAL:"1"},{ZOEMAIL_RUNTIME_LOGIN:"zoeskoul_app"},{AUTH_URL:mailApplication.productionOrigin},{ZOESKOUL_MAIL_ORIGIN:mailApplication.productionOrigin}])("rejects invalid staging configuration %j",overrides=>{const env={...enabled,...overrides};expect(mailActionEnabled("list",env)).toBe(false);expect(mailProviderEnabled("fixture",env)).toBe(false);expect(mailWorkerEnabled({...env,ZOEMAIL_STAGING_SYNC_ENABLED:"1",ZOEMAIL_LANE:"sync"})).toBe(false);});
 it("preserves local test behavior",()=>{const env={NODE_ENV:"test",ZOEMAIL_LOCAL:"1"};expect(mailActionEnabled("campaign.schedule",env)).toBe(true);expect(mailProviderEnabled("fixture",env)).toBe(true);expect(mailWorkerEnabled(env)).toBe(true);});
});

const forms={...enabled,ZOEMAIL_STAGING_FORMS_ENABLED:"1",ZOEMAIL_GATEWAY_SECRET:"a".repeat(64)};
describe("native project forms and manual studio admission",()=>{
 it.each(["form.save","form.list","form.disable","inquiry.file"])("explicit form gate %s",action=>{
  expect(mailActionEnabled(action,enabled)).toBe(false);expect(mailActionEnabled(action,forms)).toBe(true);
 });
 it.each(["design.media","design.list","design.get","design.preview","design.save"])("explicit manual studio gate %s",action=>{
  expect(mailActionEnabled(action,forms)).toBe(false);expect(mailActionEnabled(action,{...forms,ZOEMAIL_STAGING_STUDIO_ENABLED:"1"})).toBe(true);
 });
 it.each(["design.ai","assistant.plan","design.test","campaign.schedule","sender.add"])("keeps external operations closed %s",action=>expect(mailActionEnabled(action,{...forms,ZOEMAIL_STAGING_STUDIO_ENABLED:"1"})).toBe(false));
 it("pins the private service URL and separate secret",()=>{
   expect(mailApplicationGateway(forms)?.origin).toBe("http://zoemail:3006");
   expect(mailApplicationGateway({...forms,ZOEMAIL_AI_SECRET:forms.ZOEMAIL_GATEWAY_SECRET})).toBe(null);
   expect(mailApplicationGateway({...forms,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:forms.ZOEMAIL_GATEWAY_SECRET})).toBe(null);
   expect(mailApplicationGateway({...forms,ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"})).toBe(null);
   expect(mailStagingFormsEnabled({...forms,ZOEMAIL_STAGING_MAILBOX_ENABLED:"0"})).toBe(false);
 });
 const gateway=mailApplicationGateway(forms)!;
 const req=(change:Record<string,string>={},method="POST")=>new Request(gateway.origin+"/api/application",{method,headers:{host:"zoemail:3006","content-type":"application/json",...change}});
 it("keeps the local gateway and prevents a cross-secret or production fallback",()=>{
   const local={NODE_ENV:"test",ZOEMAIL_GATEWAY_SECRET:"z".repeat(50)};
   expect(mailApplicationGateway(local)?.origin).toBe("http://127.0.0.1:3006");
   expect(mailApplicationGateway({...local,NODE_ENV:"production"})).toBe(null);
   expect(mailApplicationGateway({...forms,DATABASE_URL:"postgresql://zoeskoul_app:x@other:5432/zoeskoul"})).toBe(null);
   expect(mailApplicationGateway({...forms,AUTH_SECRET:forms.ZOEMAIL_GATEWAY_SECRET})).toBe(null);
 });
 it("accepts direct internal transport",()=>{expect(mailApplicationRequestAllowed(req(),gateway)).toBe(true);expect(mailApplicationRequestAllowed(req({"x-forwarded-host":"zoemail:3006","x-forwarded-proto":"http","x-forwarded-port":"3006"}),gateway)).toBe(true);});
 const badHeaders:Record<string,string>[]=[{host:"mail.zoeskoul.test"},{origin:"https://mail.zoeskoul.test"},{cookie:"x=y"},{authorization:"Bearer x"},{forwarded:"for=127.0.0.1"},{"x-forwarded-host":"mail.zoeskoul.test"},{"x-forwarded-proto":"https"},{"x-forwarded-port":"443"},{"content-type":"text/plain"}];
 it.each(badHeaders)("denies external or ambiguous ingress %j",change=>expect(mailApplicationRequestAllowed(req(change),gateway)).toBe(false));
 it("rejects GET and non-inquiry delivery capabilities",()=>{expect(mailApplicationRequestAllowed(req({},"GET"),gateway)).toBe(false);expect(mailApplicationRequestAllowed(new Request(gateway.origin+"/api/application?other=1",{method:"POST",headers:{host:"zoemail:3006","content-type":"application/json"}}),gateway)).toBe(false);expect(stagingInquiryAllowed("inquiry",false)).toBe(true);expect(stagingInquiryAllowed("inquiry",true)).toBe(false);expect(stagingInquiryAllowed("booking",false)).toBe(false);expect(stagingInquiryAllowed("inquiry",false,true)).toBe(false);});
});

describe("production Mail capability boundaries",()=>{
 const login="zoe_mail_tenant_"+"a".repeat(32), origin=mailApplication.productionOrigin;
 const live={...stage,ZOEMAIL_STAGING_ENABLED:"0",ZOEMAIL_PRODUCTION_ENABLED:"1",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",
  ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",
  ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com",ZOESKOUL_TRUSTED_BROWSER_ORIGINS:origin,ZOESKOUL_MAIL_ORIGIN:origin,
  ZOEMAIL_RUNTIME_LOGIN:login,ZOEMAIL_DB_SYSTEM_ID:"1234567890123456789",AUTH_URL:origin,AUTH_SECRET:"b".repeat(64),
  DATABASE_URL:"postgresql://"+login+":fixture@zoeskoul-postgres17:5432/zoeskoul"};
 it("requires the isolated Postal endpoint and one channel credential",async()=>{
   const url="http://postal-marketing:5000",key="d".repeat(40);
   const profile=(endpoint=url,tenant="fixture")=>JSON.stringify({[tenant]:{marketing:{url:endpoint,key}}});
   const worker={...live,ZOEMAIL_WORKER_ENABLED:"1",ZOEMAIL_LANE:"marketing",ZOEMAIL_RECEIPTS_ENABLED:"1",ZOEMAIL_DELIVERY_ENABLED:"1",
     ZOEMAIL_DELIVERY_ARCHIVE:"1",ZOEMAIL_R2_ARCHIVE:"1",ZOEMAIL_UNSUBSCRIBE_SECRET:"c".repeat(64),
     ZOEMAIL_POSTAL_PUBLIC_KEY:"invalid",ZOEMAIL_POSTAL:profile()};
   expect(mailWorkerEnabled(worker)).toBe(true);
   const {postalProfiles}=await import("../src/runtimePolicy");
   const automatic={...worker,ZOEMAIL_POSTAL:undefined,ZOEMAIL_POSTAL_CHANNEL_KEY:key};
   expect(mailWorkerEnabled(automatic)).toBe(true);
   expect(postalProfiles(automatic)).toEqual({fixture:{marketing:{url,key}}});
   expect(mailWorkerEnabled({...automatic,ZOEMAIL_POSTAL:profile()})).toBe(false);
   expect(mailWorkerEnabled({...automatic,ZOEMAIL_LANE:"transactional"})).toBe(false);
   const receipt={...automatic,ZOEMAIL_LANE:"transactional",ZOEMAIL_POSTAL_SENDER:"orders@example.invalid"};
   expect(mailWorkerEnabled(receipt)).toBe(true);
   expect(postalProfiles(receipt).fixture.transactional.url).toBe("http://postal-transactional:5000");
   const {attestMailWorker}=await import("../src/runtime");
   const {vi}=await import("vitest");
   try {
     for(const [k,v] of Object.entries(worker))vi.stubEnv(k,v);
     await expect(attestMailWorker("fixture")).rejects.toThrow("MAIL_DISABLED");
   } finally {vi.unstubAllEnvs();}
   for(const change of [{ZOEMAIL_POSTAL:profile(url+"/")},{ZOEMAIL_POSTAL:profile(url,"other")},
    {ZOEMAIL_POSTAL:profile("http://127.0.0.1:5000")},{ZOEMAIL_LANE:"transactional"},
    {ZOEMAIL_HOOK_SECRET:key},{ZOEMAIL_DELIVERY_ARCHIVE:"0"},{ZOEMAIL_R2_ARCHIVE:"0"}])
     expect(mailWorkerEnabled({...worker,...change})).toBe(false);
 });
 it("admits project enrollment without provider credentials only for an enabled workspace",()=>{
   const workspace={...live,ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_WORKSPACE_SECRET:"d".repeat(64),ZOEMAIL_MAILBOX_ENABLED:"0"};
   expect(mailActionEnabled("project.enroll",workspace)).toBe(true);
   for(const action of ["profile","connect","sync","send","design.ai","form.save"])
     expect(mailActionEnabled(action,workspace)).toBe(false);
   expect(mailProviderEnabled("fixture",workspace)).toBe(false);
   expect(mailActionEnabled("project.enroll",{...workspace,ZOEMAIL_WORKSPACE_ENABLED:"0"})).toBe(false);
   expect(mailActionEnabled("project.enroll",{...workspace,ZOEMAIL_RETENTION_ONLY:"1"})).toBe(false);
   expect(mailActionEnabled("project.enroll",{...workspace,ZOEMAIL_WORKSPACE_SECRET:workspace.AUTH_SECRET})).toBe(false);
 });
 it("keeps sending and projection closed by default",()=>{
   expect(mailActionEnabled("list",live)).toBe(true);
   for(const action of ["send","design.save","design.publishImage","campaign.schedule","design.ai"])expect(mailActionEnabled(action,live)).toBe(false);
   expect(mailWorkerEnabled({...live,ZOEMAIL_LANE:"projection"})).toBe(false);
   expect(mailWorkerEnabled({...live,ZOEMAIL_LANE:"projection",ZOEMAIL_WORKER_ENABLED:"1",ZOEMAIL_PROJECTION_ENABLED:"1"})).toBe(true);
   for(const lane of ["marketing","transactional","unknown","sync","dns"])
     expect(mailWorkerEnabled({...live,ZOEMAIL_LANE:lane,ZOEMAIL_WORKER_ENABLED:"1"})).toBe(false);
 });
 it.each([{ZOEMAIL_LOCAL:"1"},{ZOEMAIL_PRODUCTION_ENABLED:"0"},{ZOEMAIL_RUNTIME_LOGIN:"zoeskoul_app"},
    {AUTH_URL:mailApplication.stagingOrigin},{ZOEMAIL_DB_SYSTEM_ID:""},{ZOEMAIL_BUSINESS:"../other"}])("rejects mixed tuple %j",change=>{
      expect(mailActionEnabled("list",{...live,...change})).toBe(false);
 });
 it("isolates private routing by approved project and channel",async()=>{
   const {mailWorkspaceGateway,mailAiGateway}=await import("@zoeskoul/app-config/mail");
   const first={route:"a".repeat(32),projects:["one"],secret:"d".repeat(64)};
   const second={route:"e".repeat(32),projects:["two"],secret:"f".repeat(64)};
   const server={...live,ZOEMAIL_RUNTIME_LOGIN:undefined,ZOEMAIL_BUSINESS:undefined,
    ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_WORKSPACE_ROUTES:JSON.stringify([first,second])};
   expect(mailWorkspaceGateway(server,"two")?.origin).toBe("http://zoemail-"+second.route+":3006");
   expect(mailWorkspaceGateway(server,"one")?.secret).toBe(first.secret);
   expect(mailWorkspaceGateway(server,"unknown")).toBeNull();
   expect(mailAiGateway(server,"one")).toBeNull();
   for(const change of [{projects:first.projects},{route:first.route},{secret:first.secret},{origin:"http://external.invalid"}])
     expect(mailWorkspaceGateway({...server,ZOEMAIL_WORKSPACE_ROUTES:JSON.stringify([first,{...second,...change}])},"one")).toBeNull();
   expect(mailWorkspaceGateway({...server,ZOEMAIL_BUSINESS:"fixture"},"one")).toBeNull();
 });
 it("reports first-tenant capability boundaries without inventing permissions",async()=>{
   const {workspaceCapabilities}=await import("../src/workspaceCapabilities");
   const env={...live,ZOEMAIL_MARKETING_ENABLED:"1",ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_PRODUCTION_STUDIO:"0"};
   const ctx={businessId:"fixture",userId:"owner",rights:[["workspace","fixture","mail.open"],["workspace","fixture","mail.contacts"],["workspace","fixture","mail.marketing"],["workspace","other","mail.studio"]] as [string,string,string][],limits:{mailboxes:5n,storageBytes:5000n}};
   expect(workspaceCapabilities(ctx,env)).toMatchObject({campaigns:true,subscribers:true,administration:true,studio:false,forms:false,domains:false,connect:false,campaignDraft:false,campaignDispatch:false,ai:false});
   expect(workspaceCapabilities(ctx,{...env,ZOEMAIL_PRODUCTION_STUDIO:"1"}).studio).toBe(false);
   expect(workspaceCapabilities({...ctx,rights:[...ctx.rights,["workspace","fixture","mail.studio"]]},{...env,ZOEMAIL_PRODUCTION_STUDIO:"1"}).studio).toBe(true);
   expect(workspaceCapabilities(ctx,{...env,ZOEMAIL_RETENTION_ONLY:"1"}).campaigns).toBe(false);
 });
 it("keeps campaign reading and safety stops independent of delivery",()=>{
   const marketing={...live,ZOEMAIL_MARKETING_ENABLED:"1"};
   for(const action of ["campaign.list","campaign.analytics","campaign.pause","campaign.cancel"]){
     expect(mailActionEnabled(action,marketing)).toBe(true);
     expect(mailActionEnabled(action,{...marketing,ZOEMAIL_RETENTION_ONLY:"1"})).toBe(false);
   }
   const preparation={...marketing,ZOEMAIL_PRODUCTION_STUDIO:"1",ZOEMAIL_CAMPAIGNS_ENABLED:"1"};
   for(const action of ["campaign.create","campaign.validate"])expect(mailActionEnabled(action,preparation)).toBe(true);
   for(const action of ["campaign.approve","campaign.schedule","campaign.resume","send","design.test","design.ai"])
     expect(mailActionEnabled(action,preparation)).toBe(false);
 });
 it("requires independent admission and preserves receipt verification during suspension",async()=>{
   const {productionReceiptsConfigured,registeredSite}=await import("../src/runtimePolicy");
   const active={...live,ZOEMAIL_MAILBOX_ENABLED:"1",ZOEMAIL_CLAMD_SOCKET:"/run/zoemail/clamd.sock",
    ZOEMAIL_FORMS_ENABLED:"1",ZOEMAIL_GATEWAY_SECRET:"1".repeat(64),ZOEMAIL_AI_ENABLED:"1",ZOEMAIL_AI_SECRET:"2".repeat(64),
    ZOEMAIL_RECEIPTS_ENABLED:"1",ZOEMAIL_UNSUBSCRIBE_SECRET:"3".repeat(64),ZOEMAIL_POSTAL_PUBLIC_KEY:"fixture",
    ZOEMAIL_MARKETING_ENABLED:"1",ZOEMAIL_PRODUCTION_STUDIO:"1",ZOEMAIL_CAMPAIGNS_ENABLED:"1",ZOEMAIL_DELIVERY_ENABLED:"1",
    ZOEMAIL_DELIVERY_ARCHIVE:"1",ZOEMAIL_R2_ARCHIVE:"1",ZOEMAIL_SEND_ENABLED:"1",ZOEMAIL_SENT_ARCHIVE:"1"};
   const suspended={...active,ZOEMAIL_RETENTION_ONLY:"1"};
   for(const action of ["list","design.ai","form.save","subscribers.import","connect","campaign.schedule","send"]){
    expect(mailActionEnabled(action,active)).toBe(true);
    expect(mailActionEnabled(action,suspended)).toBe(false);
   }
   expect(mailActionEnabled("campaign.schedule",{...active,ZOEMAIL_RECEIPTS_ENABLED:"0"})).toBe(false);
   expect(mailActionEnabled("design.ai",{...active,ZOEMAIL_AI_SECRET:active.ZOEMAIL_GATEWAY_SECRET})).toBe(false);
   const site={host:"site.example",projectId:"p1",owner:"u1"};
   const request=(origin="https://site.example")=>new Request("https://site.example/api/application",{method:"POST",headers:{
     origin,host:site.host,"sec-fetch-site":"same-origin","content-type":"application/json","x-forwarded-host":site.host,"x-forwarded-proto":"https"}});
   const sites={...active,ZOEMAIL_SITE_BINDINGS:JSON.stringify([site])};
   expect(registeredSite(request(),sites)).toEqual(site);
   expect(registeredSite(request("https://other.example"),sites)).toBeNull();
   expect(registeredSite(request(),{...sites,ZOEMAIL_RETENTION_ONLY:"1"})).toBeNull();
   expect(mailProviderEnabled("other",active)).toBe(false);
   expect(productionReceiptsConfigured(suspended)).toBe(true);
   expect(mailWorkerEnabled({...suspended,ZOEMAIL_WORKER_ENABLED:"1",ZOEMAIL_LANE:"archive"})).toBe(false);
 });
 it("admits only scoped contact operations and preserves signed withdrawals after suspension",async()=>{
   const {vi}=await import("vitest");
   const {projectContact,suppressReceipt}=await import("@zoeskoul/platform-server/mail/operations");
   const tx={$executeRaw:vi.fn(async()=>{throw Error("reached tenant lock");})} as unknown as Parameters<typeof projectContact>[0];
   const scope={tenantId:"fixture",projectId:"owned"};
   const form={operation:"mail.contacts.capture",version:1,requestKey:"inquiry",purpose:"inquiry",email:"user@example.invalid"};
   const change=(tenantId="fixture")=>projectContact(tx,{...scope,tenantId},"owner","contact_form",form,"mail.forms","form");
   try{
     for(const [k,v] of Object.entries({...live,ZOEMAIL_FORMS_ENABLED:"1",ZOEMAIL_GATEWAY_SECRET:"1".repeat(64),
       ZOEMAIL_MARKETING_ENABLED:"1",ZOEMAIL_RECEIPTS_ENABLED:"1"}))vi.stubEnv(k,v);
     await expect(change()).rejects.toThrow("reached tenant lock");
     await expect(change("another")).rejects.toThrow("MAIL_DISABLED");
     await expect(projectContact(tx,scope,"owner","manual",{operation:"mail.audiences.create",version:1,requestKey:"list",
       purpose:"newsletter",name:"Updates"},"mail.marketing","accounts")).rejects.toThrow("reached tenant lock");
     await expect(projectContact(tx,scope,"owner","csv",{...form,audienceId:"11111111-1111-4111-8111-111111111111"},"mail.marketing","accounts","cell"))
       .rejects.toThrow("MAIL_DISABLED");
     vi.stubEnv("ZOEMAIL_RETENTION_ONLY","1");
     await expect(change()).rejects.toThrow("MAIL_DISABLED");
     await expect(suppressReceipt(tx,"fixture","delivery","withdraw")).rejects.toThrow("reached tenant lock");
     await expect(suppressReceipt(tx,"other","delivery","withdraw")).rejects.toThrow("MAIL_DISABLED");
   }finally{vi.unstubAllEnvs();}
 });
});

it("does not advertise dispatch, provider sessions or SMTP without a positive allowance",async()=>{
 const {workspaceCapabilities}=await import("../src/workspaceCapabilities");
 const env={NODE_ENV:"test",ZOEMAIL_LOCAL:"1"};
 const rights=["mail.open","mail.marketing","mail.studio","mail.contacts","mail.approve","mail.connect"].map(p=>["workspace","business",p] as [string,string,string]);
 const ctx={businessId:"business",userId:"alice",rights,limits:{mailboxes:1n,storageBytes:100n}};
 expect(workspaceCapabilities(ctx,env)).toMatchObject({connect:false,send:false,campaignDispatch:false,campaignDraft:false});
 expect(workspaceCapabilities({...ctx,limits:{...ctx.limits,marketingSends:1n,campaignConcurrency:1n,providerConnections:1n,businessSends:1n}},env))
   .toMatchObject({connect:true,send:true,campaignDispatch:true,campaignDraft:true});
});
