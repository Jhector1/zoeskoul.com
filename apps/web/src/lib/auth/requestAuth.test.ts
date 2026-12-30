import {afterEach,describe,expect,it,vi} from "vitest";
import {withPaymentWebIdentity} from "@zoeskoul/platform-server/payment/webIdentity";
const local=vi.hoisted(()=>vi.fn(async()=>({user:{id:"local-user"}})));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/auth",()=>({auth:local}));
import {requestAuth} from "./requestAuth";
afterEach(()=>{vi.unstubAllEnvs();local.mockClear();});
describe("request-bound identity",()=>{
  it("uses the canonical local session outside Payment",async()=>{
    vi.stubEnv("PAYMENT_RUNTIME","");
    expect(await requestAuth()).toMatchObject({user:{id:"local-user"}});
  });
  it("never decodes local credentials in Payment, even without a scope",async()=>{
    vi.stubEnv("PAYMENT_RUNTIME","canonical");
    expect(await requestAuth()).toBeNull();
    expect(await withPaymentWebIdentity(null,requestAuth)).toBeNull();
    expect(await withPaymentWebIdentity("web-user",requestAuth)).toEqual({user:{id:"web-user",email:null}});
    expect(local).not.toHaveBeenCalled();
  });
});
