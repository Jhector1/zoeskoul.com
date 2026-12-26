import "server-only";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsExchangeEnvironment,type AccountsExchangeConfig} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";

// NextRequest normalizes literal loopback addresses to localhost. The actual
// HTTP Host must still exactly match the configured Accounts cookie host.
// Never admit a different host or trust X-Forwarded-Host in the local pilot.
export function accountsRequestUrl(request:Request,config:AccountsExchangeConfig):URL|null {
  try {
    const environment=accountsExchangeEnvironment(config);
    if(!environment)return null;
    const expected=new URL(config.accounts);
    const actual=new URL(request.url);
    if(request.headers.get("host")!==expected.host || actual.username || actual.password || actual.hash)return null;
    const normalized=new URL(expected);
    if(environment==="development")normalized.hostname="localhost";
    if(actual.origin!==expected.origin && actual.origin!==normalized.origin)return null;
    // Assign the host rather than resolving an untrusted pathname as a URL.
    actual.host=expected.host;
    return actual;
  }catch{return null;}
}
export function configuredAccountsRequest(request:Request):AccountsExchangeConfig|null {
  const config=accountsExchangeConfig();
  return config && accountsAuthHostConfigured(config,"accounts") && accountsRequestUrl(request,config) ? config : null;
}
