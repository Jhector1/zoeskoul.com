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
