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
    accountsSessionAuthority:{audience:"accounts",issue:issueAccountsSessionAuthority,verify:verifyAccountsSessionAuthority},
    async resolveRedirect({url,baseUrl}) {
      const fallback=new URL("/authenticate",config.accounts).toString();
      if(new URL(baseUrl).origin!==config.accounts)return fallback;
      const id=parseFlowUrl(url,config,ACCOUNTS_ISSUE_PATH);
      if(!id)return fallback;
      const flow=await (await getAccountsExchangeStore(config)).read(id);
      if(!flow)return fallback;
      // Attribute account creation to the validated product, not this internal URL.
      rememberSignupCallback(flow.callbackUrl,id);
      return flowUrl(config,ACCOUNTS_ISSUE_PATH,id).toString();
    },
  }));
}
