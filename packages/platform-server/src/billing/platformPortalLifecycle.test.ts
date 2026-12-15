import {describe,it,expect,vi} from "vitest";
import {createPlatformBillingPortalSession,createRestrictedPlatformPortalSession,requireRestrictedLivePortalConfiguration} from "./platformPortalLifecycle";
function setup(url="https://zoebuild.example.com/billing") {
 let customer="cus_old";
 const customerDeps = {
  findUser:vi.fn().mockImplementation(async()=>({email:"u@example.com",stripeCustomerId:customer})),
  compareAndSetCustomerId:vi.fn().mockImplementation(async(_user:string,expected:string|null,id:string)=>{if(customer!==expected)return false;customer=id;return true;}),
  retrieveCustomer:vi.fn().mockResolvedValue({deleted:false}),
  createCustomer:vi.fn().mockResolvedValue({id:"cus_new"}),
 };
 return {userId:"self",returnUrl:url,customerDeps,
  createSession:vi.fn().mockResolvedValue({url:"https://billing.stripe.com/session/test"})};
}
describe("platform billing portal",()=>{
 it("uses verified platform customer and trusted app return URL",async()=>{
  const args=setup();expect(await createPlatformBillingPortalSession(args)).toMatchObject({url:"https://billing.stripe.com/session/test"});
  expect(args.createSession).toHaveBeenCalledWith("cus_old",args.returnUrl);
 });
 it("rejects script, embedded credentials and fragments",async()=>{
  for(const url of ["javascript:alert(1)","https://alice:pw@example.com/billing","https://example.com/billing#fragment"]){
   const args=setup(url);await expect(createPlatformBillingPortalSession(args)).rejects.toThrow();
   expect(args.createSession).not.toHaveBeenCalled();
  }
 });
 it("keeps customer recovery in one shared engine",async()=>{
  const args=setup();args.createSession.mockRejectedValueOnce({code:"resource_missing",param:"customer"})
    .mockResolvedValueOnce({url:"https://billing.stripe.com/session/ok"});
  expect((await createPlatformBillingPortalSession(args)).url).toContain("session/ok");
  expect(args.createSession.mock.calls.map(x=>x[0])).toEqual(["cus_old","cus_new"]);
 });
 it("refuses non-HTTPS provider URL",async()=>{
  const args=setup();args.createSession.mockResolvedValue({url:"http://billing.stripe.com/session"});
  await expect(createPlatformBillingPortalSession(args)).rejects.toThrow();
 });
});

const configId="bpc_fixture";
function livePortal(){
 const config={id:configId,object:"billing_portal.configuration",active:true,livemode:true,login_page:{enabled:false},features:{subscription_update:{enabled:false},subscription_cancel:{enabled:true,mode:"at_period_end",proration_behavior:"none"},payment_method_update:{enabled:true},invoice_history:{enabled:true}}};
 return {config,input:{customerId:"cus_fixture",returnUrl:"https://example.com/billing",secretKey:"sk_live_fixture",configurationId:configId,retrieveConfiguration:vi.fn(async()=>config),createSession:vi.fn(async()=>({url:"https://billing.stripe.com/session/fixture",livemode:true,configuration:configId,customer:"cus_fixture"}))}};
}
it("pins the same verified restricted live configuration to a session",async()=>{
 const {input}=livePortal();expect(await createRestrictedPlatformPortalSession(input)).toEqual({url:"https://billing.stripe.com/session/fixture"});
 expect(input.createSession).toHaveBeenCalledExactlyOnceWith({customer:input.customerId,return_url:input.returnUrl,configuration:configId});
});
it.each(["update","cancel","mode","proration","payment","history","login","live","active","id"] as const)("denies unsafe portal %s before session creation",async field=>{
 const {config,input}=livePortal();
 switch(field){case "update":config.features.subscription_update.enabled=true;break;case "cancel":config.features.subscription_cancel.enabled=false;break;case "mode":config.features.subscription_cancel.mode="immediately";break;case "proration":config.features.subscription_cancel.proration_behavior="create_prorations";break;case "payment":config.features.payment_method_update.enabled=false;break;case "history":config.features.invoice_history.enabled=false;break;case "login":config.login_page.enabled=true;break;case "live":config.livemode=false;break;case "active":config.active=false;break;case "id":config.id="bpc_other";break;}
 await expect(createRestrictedPlatformPortalSession(input)).rejects.toThrow("PLATFORM_LIVE_PORTAL_CONFIGURATION_UNVERIFIED");expect(input.createSession).not.toHaveBeenCalled();
});
it("refuses a missing configuration before provider access, and no default fallback",async()=>{
 const {input}=livePortal();await expect(requireRestrictedLivePortalConfiguration({...input,configurationId:undefined})).rejects.toThrow();expect(input.retrieveConfiguration).not.toHaveBeenCalled();
});
it("refuses an incorrect returned customer or configuration",async()=>{
 const {input}=livePortal();input.createSession.mockResolvedValueOnce({url:"https://billing.stripe.com/session/fixture",livemode:true,configuration:"bpc_other",customer:input.customerId});await expect(createRestrictedPlatformPortalSession(input)).rejects.toThrow("PLATFORM_PORTAL_SESSION_UNVERIFIED");
 input.createSession.mockResolvedValueOnce({url:"https://billing.stripe.com/session/fixture",livemode:true,configuration:configId,customer:"cus_other"});await expect(createRestrictedPlatformPortalSession(input)).rejects.toThrow("PLATFORM_PORTAL_SESSION_UNVERIFIED");
});
it("retains test portal without a production configuration",async()=>{
 const {input}=livePortal();input.createSession.mockResolvedValueOnce({url:"https://billing.stripe.com/session/fixture",livemode:false,configuration:"bpc_test",customer:input.customerId});
 await expect(createRestrictedPlatformPortalSession({...input,secretKey:"sk_test_fixture",configurationId:undefined})).resolves.toHaveProperty("url");expect(input.retrieveConfiguration).not.toHaveBeenCalled();expect(input.createSession).toHaveBeenCalledExactlyOnceWith({customer:input.customerId,return_url:input.returnUrl});
});
