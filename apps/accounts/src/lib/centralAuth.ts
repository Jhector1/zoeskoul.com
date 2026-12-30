import {headers} from "next/headers";
import {getToken} from "next-auth/jwt";
import {accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {endBrowserLogin} from "@zoeskoul/platform-server/auth/browserAuthority";
import "server-only";
import type {createPlatformIdentityAuth} from "@zoeskoul/platform-server/auth/platformIdentityAuth";
import {currentAccountsFlow,rememberSignupCallback} from "@zoeskoul/platform-server/auth/signupContext";
import {ACCOUNTS_ISSUE_PATH,parseFlowUrl,flowUrl,type AccountsExchangeConfig} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {issueAccountsSessionAuthority,verifyAccountsSessionAuthority} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
let instance:Promise<ReturnType<typeof createPlatformIdentityAuth>>|undefined;
export function centralAuth(config:AccountsExchangeConfig) {
  return instance ??= import("@zoeskoul/platform-server/auth/platformIdentityAuth").then(({createPlatformIdentityAuth})=>createPlatformIdentityAuth({
    accountsOAuthFlow:currentAccountsFlow,
    accountsSessionAuthority:{audience:"accounts",async issue(userId) {
      // Read the prior encrypted Accounts cookie on this OAuth callback only.
      // The new provider identity has already been authenticated by Auth.js.
      const incoming = await headers();
      if (incoming.has("authorization")) return null;
      const token = await getToken({req:{headers:new Headers(incoming)},secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET,
        secureCookie:accountsTokenSecureCookie(config)});
      const prior = await readActiveAccountsIdentity(token,"accounts");
      if (prior && !await endBrowserLogin(prior.userId, prior.authority)) return null;
      return issueAccountsSessionAuthority(userId);
    },verify:verifyAccountsSessionAuthority},
    async resolveRedirect({url,baseUrl}) {
      const fallback=new URL("/authenticate",config.accounts).toString();
      if(new URL(baseUrl).origin!==config.accounts)return fallback;
      const id=parseFlowUrl(url,config,ACCOUNTS_ISSUE_PATH);
      if(!id)return fallback;
      const flow=await (await getAccountsExchangeStore(config)).read(id);
      if(!flow || flow.silent)return fallback;
      // Attribute account creation to the validated product, not this internal URL.
      rememberSignupCallback(flow.callbackUrl,id,flow.provider);
      return flowUrl(config,ACCOUNTS_ISSUE_PATH,id).toString();
    },
  }));
}
