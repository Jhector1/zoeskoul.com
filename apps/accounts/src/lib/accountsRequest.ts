import "server-only";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsCanonicalRequestUrl,type AccountsExchangeConfig} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";

// NextRequest normalizes literal loopback addresses to localhost. The actual
// HTTP Host must still exactly match the configured Accounts cookie host.
// Never admit a different host or trust X-Forwarded-Host in the local pilot.
export function accountsRequestUrl(request:Request,config:AccountsExchangeConfig):URL|null {
  return accountsCanonicalRequestUrl(request,config,"accounts");
}
export function configuredAccountsRequest(request:Request):AccountsExchangeConfig|null {
  const config=accountsExchangeConfig();
  return config && accountsAuthHostConfigured(config,"accounts") && accountsRequestUrl(request,config) ? config : null;
}
