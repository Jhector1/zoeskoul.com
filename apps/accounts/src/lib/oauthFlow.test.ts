import {expect,it,vi} from "vitest";
import {createPlatformAuth} from "@zoeskoul/platform-auth";
import {currentAccountsFlow,rememberSignupCallback,withSignupCallback} from "@zoeskoul/platform-server/auth/signupContext";

const capture=vi.hoisted(()=>vi.fn());
vi.mock("server-only",()=>({}));
vi.mock("next-auth",()=>({default:capture,customFetch:Symbol("fetch")}));

it("central login requires the selected provider callback and keeps Auth.js email linking disabled",async()=>{
  createPlatformAuth({prisma:{} as never,accountsOAuthFlow:currentAccountsFlow});
  const config=capture.mock.calls[0][0];
  expect(config.providers.map((p:{id:string})=>p.id).sort()).toEqual(["google","keycloak"]);
  for(const provider of config.providers){
    expect(provider.allowDangerousEmailAccountLinking).not.toBe(true);
    expect(provider.options?.allowDangerousEmailAccountLinking).not.toBe(true);
    const request=new Request("https://accounts.zoeskoul.com/api/auth/callback/"+provider.id);
    for(const selected of ["keycloak","google"]){
      const allowed=await withSignupCallback(request,async()=>{
        rememberSignupCallback("https://mail.zoeskoul.com/","bound-flow",selected);
        return config.callbacks.signIn({account:{provider:provider.id}});
      });
      expect(allowed).toBe(selected===provider.id);
    }
    expect(await config.callbacks.signIn({account:{provider:provider.id}})).toBe(false);
  }
});
