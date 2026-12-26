import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {signupContextForCallback,signupWelcomeUrl} from "./signupProduct";
import {currentSignupContext,currentAccountsFlow,rememberSignupCallback,withSignupCallback} from "./signupContext";
import {resolveAuthRedirect} from "./resolveAuthRedirect";
vi.mock("server-only",()=>({}));
beforeEach(()=>{
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("VERCEL_ENV","production");
  for(const key of ["NEXT_PUBLIC_WEBSITE_ORIGIN","NEXT_PUBLIC_ZOEBUILD_ORIGIN","ZOESKOUL_COMMERCE_ORIGIN","ZOESKOUL_MAIL_ORIGIN","ZOESKOUL_TRUSTED_BROWSER_ORIGINS"])vi.stubEnv(key,"");
});
afterEach(()=>vi.unstubAllEnvs());
const base="https://zoeskoul.com";
const builder=`${base}/api/auth/build-handoff/issue?state=${"a".repeat(64)}&returnTo=%2Ffr%2Fprojects%2Fproject-1`;
const validate=(url:string)=>resolveAuthRedirect({url,baseUrl:base,includeLocalApps:false});
describe("signup product attribution",()=>{
  it("recognizes the exact existing builder handoff issuer and localized deep link",()=>{
    expect(signupContextForCallback(validate(builder))).toEqual({product:"zoebuild",locale:"fr"});
    expect(signupContextForCallback(validate("https://build.zoeskoul.com/ht/projects"))).toEqual({product:"zoebuild",locale:"ht"});
  });
  it.each([builder.replace(base,"https://evil.example"),builder.replace("/issue?","/issue-fake?"),builder.replace("a".repeat(64),"bad"),"https://build.zoeskoul.com.evil.example/fr/projects",`${base}/en?product=zoebuild`])("does not attribute untrusted or malformed callback %s to builder",url=>{
    expect(signupContextForCallback(validate(url)).product).toBe("zoeskoul");
  });
  it("requires separate, approved and distinct future product origins",()=>{
    const origin="https://commerce.example.test";
    vi.stubEnv("ZOESKOUL_COMMERCE_ORIGIN",origin);
    expect(signupWelcomeUrl("zoecommerce","en")).toBeNull();
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS",origin);
    expect(signupContextForCallback(validate(origin+"/es")).product).toBe("zoecommerce");
    vi.stubEnv("ZOESKOUL_MAIL_ORIGIN",origin);
    expect(signupWelcomeUrl("zoecommerce","en")).toBeNull();
    expect(signupWelcomeUrl("zoemail","en")).toBeNull();
  });
  it("does not escape to production from an unconfigured preview",()=>{
    vi.stubEnv("VERCEL_ENV","preview");
    expect(signupWelcomeUrl("zoebuild","en")).toBeNull();
  });
  it("keeps concurrent OAuth request contexts isolated and ignores subsequent redirects",async()=>{
    const request=new Request(`${base}/api/auth/callback/google`);
    const results=await Promise.all([
      withSignupCallback(request,async()=>{rememberSignupCallback(validate(builder));await Promise.resolve();rememberSignupCallback(base+"/en");return currentSignupContext();}),
      withSignupCallback(request,async()=>{rememberSignupCallback(base+"/es");await Promise.resolve();return currentSignupContext();}),
    ]);
    expect(results).toEqual([{product:"zoebuild",locale:"fr"},{product:"zoeskoul",locale:"es"}]);
    expect(currentSignupContext()).toEqual({product:"zoeskoul",locale:"en"});
  });
  it("records the verified central flow separately from original product attribution",async()=>{
    const request=new Request("http://127.0.0.1:3005/api/auth/callback/google");
    const result=await withSignupCallback(request,async()=>{
      rememberSignupCallback(validate(builder),"flow-one");
      rememberSignupCallback(base+"/en","flow-two");
      await Promise.resolve();return [currentSignupContext(),currentAccountsFlow()];
    });
    expect(result).toEqual([{product:"zoebuild",locale:"fr"},"flow-one"]);
    expect(currentAccountsFlow()).toBeUndefined();
  });
});
