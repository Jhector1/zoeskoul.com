import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHmac} from "node:crypto";
import {paymentVersion} from "@zoeskoul/provider-contracts";
import {sendPayment,signature,signedHeaders} from "@zoeskoul/platform-server/payment";
import {paymentWebIdentity,withPaymentWebIdentity} from "@zoeskoul/platform-server/payment/webIdentity";
import {authentic} from "./security";

const key="ef".repeat(32);
beforeEach(()=>{
  vi.stubEnv("PAYMENT_PLATFORM_GENERATION","4");
  vi.stubEnv("PAYMENT_ENVIRONMENT","test");
  vi.stubEnv("PAYMENT_INTERNAL_ORIGIN","https://payment.internal");
  vi.stubEnv("PAYMENT_KEY_WEB",key);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const path="/internal/platform/web/admin/builder-plans";
const request=()=>new Request("https://zoeskoul.com/api/admin/builder-plans",{headers:{"x-payment-web-user":"forged",cookie:"opaque=session"}});
describe("Web identity delegation",()=>{
  it("binds the server-verified actor and ignores a browser supplied assertion",async()=>{
    vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
      const r=new Request(url,init);
      expect(r.headers.get("x-payment-web-user")).toBe("verified-user");
      expect(authentic("web",r,Buffer.alloc(0))).toBe(true);
      for(const tamper of ["forged",null]){
        const h=new Headers(r.headers);
        if(tamper===null)h.delete("x-payment-web-user");else h.set("x-payment-web-user",tamper);
        expect(authentic("web",new Request(url,{headers:h}),Buffer.alloc(0))).toBe(false);
      }
      return Response.json({ok:true});
    }));
    expect((await sendPayment("web",path,request(),"verified-user")).status).toBe(200);
  });
  it("preserves the existing unsigned-identity envelope for old workers and callers",async()=>{
    vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
      const h=new Headers(init.headers);
      expect(h.has("x-payment-web-user")).toBe(false);
      const meta=[paymentVersion,"test","GET",path,...["x-service","x-nonce","x-time","x-payment-generation",...signedHeaders].map(f=>h.get(f))];
      const legacy=createHmac("sha256",Buffer.from(key,"hex")).update(JSON.stringify(meta)).update(Buffer.alloc(0)).digest("hex");
      expect(signature(key,"test","GET",path,h,Buffer.alloc(0))).toBe(legacy);
      expect(h.get("x-payment-signature")).toBe(legacy);
      return Response.json({ok:true});
    }));
    await sendPayment("web",path,request());
  });
  it("rejects foreign service identity assertions",async()=>{
    await expect(sendPayment("zoebuild","/internal/platform/zoebuild/billing/plans",request(),"verified-user")).rejects.toThrow("PAYMENT_WEB_IDENTITY");
  });
  it("isolates concurrent requests and expires detached work",async()=>{
    let deferred!:()=>void;
    const wait=new Promise<void>(r=>{deferred=r;});
    let detached!:Promise<string|null|undefined>;
    const values=await Promise.all([
      withPaymentWebIdentity("user-one",async()=>{detached=wait.then(paymentWebIdentity);await Promise.resolve();return paymentWebIdentity();}),
      withPaymentWebIdentity("user-two",async()=>paymentWebIdentity()),
      withPaymentWebIdentity(null,async()=>paymentWebIdentity()),
    ]);
    expect(values).toEqual(["user-one","user-two",null]);
    expect(paymentWebIdentity()).toBeUndefined();
    deferred();expect(await detached).toBeNull();
  });
  it("denies nested scope and clears state on failure",async()=>{
    await expect(withPaymentWebIdentity("user-one",()=>withPaymentWebIdentity("user-two",async()=>null))).rejects.toThrow("PAYMENT_WEB_IDENTITY_NESTED");
    expect(paymentWebIdentity()).toBeUndefined();
  });
});
