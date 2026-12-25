import {afterEach,beforeEach,describe,it,expect,vi} from "vitest";
import {createHmac} from "node:crypto";
import {createZoeBuildRequestBudget} from "../build/zoebuildRequestBudget";
import {serveNativePreviewCommerce} from "./nativePreviewCommerce";
import {executePreviewCommerce} from "./commercePreviewOperations";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {NATIVE_PREVIEW_COMMERCE_PATH} from "./nativePreviewCommerceContract";
vi.mock("server-only",()=>({}));vi.mock("./commercePreviewOperations",()=>({executePreviewCommerce:vi.fn()}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:vi.fn()}));
const origin="https://p-example.preview.test",key="test-only-signing-key-with-at-least-32-characters",ip="198.51.100.1";
function request(method="products.list",input:Record<string,unknown>={},signed=false,overrides:Record<string,string>={}){
 const headers=new Headers({origin,"sec-fetch-site":"same-origin","content-type":"application/json",...overrides});
 if(signed){const ts=String(Math.floor(Date.now()/1000));headers.set("x-zoebuild-buyer-ip",ip);headers.set("x-zoebuild-buyer-ip-timestamp",ts);headers.set("x-zoebuild-buyer-ip-signature",createHmac("sha256",key).update(`v1\nPOST\n${NATIVE_PREVIEW_COMMERCE_PATH}\n${ts}\n${ip}`).digest("hex"));}
 return new Request(origin+"/api/internal/build/application-preview/project",{method:"POST",headers,body:JSON.stringify({method,input})});
}
const verify=vi.fn(),complete=vi.fn();
const serve=(r:Request)=>serveNativePreviewCommerce({request:r,buildProjectId:"project",userId:"owner",applicationOrigin:origin,verify,complete});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_BUYER_IP_SIGNING_KEY",key);vi.mocked(rateLimit).mockResolvedValue({ok:true} as never);vi.mocked(executePreviewCommerce).mockResolvedValue([] as never);});
afterEach(()=>vi.unstubAllEnvs());
describe("native commerce execution boundary",()=>{
 it("dispatches one catalog operation only after verification and completes response fence",async()=>{const res=await serve(request());expect(res.status).toBe(200);expect(await res.json()).toEqual({ok:true,result:[]});expect(executePreviewCommerce).toHaveBeenCalledWith("project","products.list",{},null);expect(verify.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(executePreviewCommerce).mock.invocationCallOrder[0]!);expect(vi.mocked(executePreviewCommerce).mock.invocationCallOrder[0]).toBeLessThan(complete.mock.invocationCallOrder[0]!);});
 it("rejects foreign origin, non-json, arbitrary provider and missing signed buyer",async()=>{for(const r of [request("products.list",{},false,{origin:"https://foreign.test"}),request("products.list",{},false,{"content-type":"text/plain"}),request("products.list",{provider:"shopify"}),request("cart.add",{merchandiseId:"v",quantity:1})])expect((await serve(r)).status).not.toBe(200);expect(executePreviewCommerce).not.toHaveBeenCalled();});
 it("allows public CMS reads without buyer signing but never Admin discovery",async()=>{expect((await serve(request("metaobjects.list",{type:"banner"}))).status).toBe(200);expect((await serve(request("files.list",{}))).status).toBe(400);expect(executePreviewCommerce).toHaveBeenCalledTimes(1);});
 it("accepts verified original path despite Next rewrite; refuses forged IP",async()=>{const valid=request("cart.add",{merchandiseId:"v",quantity:1},true);expect((await serve(valid)).status).toBe(200);expect(executePreviewCommerce).toHaveBeenCalledWith("project","cart.add",{merchandiseId:"v",quantity:1},ip);const invalid=request("cart.add",{merchandiseId:"v",quantity:1},true);invalid.headers.set("x-zoebuild-buyer-ip","198.51.100.2");expect((await serve(invalid)).status).toBe(503);expect(executePreviewCommerce).toHaveBeenCalledTimes(1);});
 it("does not execute on stale grant or rate-limit denial",async()=>{verify.mockRejectedValueOnce(Error("stale"));expect((await serve(request())).status).toBe(503);vi.mocked(rateLimit).mockResolvedValueOnce({ok:false,resetMs:Date.now()+1000} as never);expect((await serve(request())).status).toBe(429);expect(executePreviewCommerce).not.toHaveBeenCalled();});
 it("logs only a bounded code and stage, without provider data or mutation replay",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try{
   vi.mocked(executePreviewCommerce).mockRejectedValueOnce(Object.assign(new Error("PRIVATE_CART_KEY"),{code:"SHOPIFY_STOREFRONT_DOMAIN_INVALID"}));
   const res=await serve(request("cart.add",{merchandiseId:"v",quantity:1},true));
   expect(res.status).toBe(503);expect(await res.json()).toEqual({ok:false,code:"COMMERCE_PREVIEW_UNAVAILABLE"});
   expect(warn).toHaveBeenCalledWith("[ZOE-NATIVE-COMMERCE-FAILURE]",JSON.stringify({method:"cart.add",stage:"execute",code:"SHOPIFY_STOREFRONT_DOMAIN_INVALID"}));
   expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE_CART_KEY");
   complete.mockRejectedValueOnce(Object.assign(new Error("PRIVATE_CART_KEY"),{code:"PRIVATE_CART_KEY"}));
   expect((await serve(request("cart.add",{merchandiseId:"v",quantity:1},true))).status).toBe(503);
   expect(warn).toHaveBeenLastCalledWith("[ZOE-NATIVE-COMMERCE-FAILURE]",JSON.stringify({method:"cart.add",stage:"complete",code:"UNCLASSIFIED"}));
   expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE_CART_KEY");
   expect(executePreviewCommerce).toHaveBeenCalledTimes(2);
  }finally{warn.mockRestore();}
 });
 it("does not replay mutation when response fence fails",async()=>{complete.mockRejectedValueOnce(Error("revoked"));expect((await serve(request("cart.add",{merchandiseId:"v",quantity:1},true))).status).toBe(503);expect(executePreviewCommerce).toHaveBeenCalledTimes(1);});
 it("reserves detached navigation before checkout and seals only after the response fence",async()=>{
 const seal=vi.fn(()=>"sealed"),prepare=vi.fn(()=>seal);
 const call=(r:Request)=>serveNativePreviewCommerce({request:r,buildProjectId:"project",userId:"owner",applicationOrigin:origin,verify,complete,prepareCheckoutNavigation:prepare});
 const headers={"x-zoebuild-checkout-intent":"a".repeat(32)};
 expect((await call(request("products.list",{},false,headers))).status).toBe(400);
 expect((await call(request("checkout.begin",{cartId:"opaque"},true,{"x-zoebuild-checkout-intent":"bad"}))).status).toBe(400);
 expect((await call(request("checkout.begin",{cartId:"opaque"},true))).status).toBe(400);
 expect(executePreviewCommerce).not.toHaveBeenCalled();
 const result={kind:"hosted",provider:"shopify",url:"https://shop.myshopify.com/checkouts/private"};vi.mocked(executePreviewCommerce).mockResolvedValueOnce(result as never);
 const res=await call(request("checkout.begin",{cartId:"opaque"},true,headers));expect(res.status).toBe(200);expect(await res.json()).toEqual({ok:true,navigationTicket:"sealed"});
 expect(prepare).toHaveBeenCalledWith("a".repeat(32));expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(executePreviewCommerce).mock.invocationCallOrder[0]!);expect(complete.mock.invocationCallOrder[0]).toBeLessThan(seal.mock.invocationCallOrder[0]!);expect(seal).toHaveBeenCalledWith(result);
 complete.mockRejectedValueOnce(Error("revoked"));expect((await call(request("checkout.begin",{cartId:"opaque"},true,headers))).status).toBe(503);expect(seal).toHaveBeenCalledTimes(1);expect(executePreviewCommerce).toHaveBeenCalledTimes(2);
 });
});

it("never dispatches a commerce operation after its admission budget expires",async()=>{
 const stop=new AbortController(),budget=createZoeBuildRequestBudget(stop.signal,1000);
 verify.mockImplementationOnce(async()=>{stop.abort();});
 const response=await serveNativePreviewCommerce({request:request(),buildProjectId:"project",userId:"owner",applicationOrigin:origin,verify,complete,admissionBudget:budget});
 expect(response.status).toBe(503);expect(executePreviewCommerce).not.toHaveBeenCalled();
});
