import {it,expect,vi,afterEach} from "vitest";
import {createAccountsExchangeStore,exchangeReturnUrl} from "../auth/accountsExchangeProtocol";
import {accountsClaims} from "../auth/accountsSessionAuthority";
import {signupContextForCallback} from "@zoeskoul/app-config/signup-product";
vi.mock("server-only",()=>({}));
afterEach(()=>vi.unstubAllEnvs());
const config={website:"http://localhost:3000",accounts:"http://127.0.0.1:3005"};
const origin="http://mail.localhost:3006";
const authority={epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000};
it("binds a one-use SSO ticket to browser, approved product and exact return URL",async()=>{
  vi.stubEnv("ZOESKOUL_MAIL_ORIGIN",origin);
  vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS",origin);
  const db=new Map<string,string>();
  const store=createAccountsExchangeStore({async get(k){return db.get(k)??null;},
    async getdel(k){const v=db.get(k);db.delete(k);return v??null;},
    async set(k,v){db.set(k,v);return "OK";}},config);
  const request={provider:"google",locale:"en",audience:"zoemail",callbackUrl:origin+"/"} as const;
  expect(signupContextForCallback(request.callbackUrl).product).toBe("zoemail");
  await expect(store.begin({...request,callbackUrl:origin+"/external"})).rejects.toThrow();
  const issue=async()=>{
    const {flowId,browserState}=await store.begin(request);
    const ticket=await store.issue(flowId,{userId:"one",provider:"google",authority});
    expect(exchangeReturnUrl(config,flowId,ticket!,"zoemail").origin).toBe(origin);
    return [flowId,ticket!,browserState] as const;
  };
  const grant=await issue();
  expect((await store.redeem(...grant,"zoemail"))?.userId).toBe("one");
  expect(await store.redeem(...grant,"zoemail")).toBeNull();
  expect(await store.redeem(...await issue())).toBeNull();
  const [flow,ticket]=await issue();
  expect(await store.redeem(flow,ticket,grant[2],"zoemail")).toBeNull();
});
it("rejects wrong audiences and expired authority on account switch",()=>{
  const claims={provider:"google",accounts_authority:authority,uid:"a",accounts_audience:"zoemail"};
  expect(accountsClaims(claims,"website")).toBeNull();
  expect(accountsClaims({...claims,uid:"b"},"zoemail")?.userId).toBe("b");
  expect(accountsClaims({...claims,accounts_authority:{...authority,expiresAt:1}},"zoemail")).toBeNull();
});
